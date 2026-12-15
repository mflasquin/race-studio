import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipMotion, estimateOffset, findStartInClip, parseDjiAttitude } from './autosync.ts';
import { buildTrack } from './metrics.ts';
import type { Activity } from './fit.ts';

const FPS = 60;

/** Orientation d'une caméra portée : immobile `still` s, puis oscillations à `spm(t)` pas/min. */
function fakeQuaternions(durationS: number, still: number, spm: (t: number) => number): Float32Array {
  const n = Math.round(durationS * FPS);
  const q = new Float32Array(n * 4);
  let phase = 0;
  for (let k = 0; k < n; k++) {
    const t = k / FPS;
    const moving = t >= still;
    if (moving) phase += (2 * Math.PI * spm(t)) / 60 / FPS;
    // Tangage qui oscille à chaque pas + petit tremblement constant.
    const pitch = (moving ? 0.06 * Math.sin(phase) : 0) + 0.0005 * Math.sin(k * 1.7);
    const yaw = moving ? 0.03 * Math.sin(phase / 2) : 0;
    const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
    q.set([cy * cp, 0, cy * sp, sy * cp], k * 4);
  }
  return q;
}

/** Piste « djmd » minimale : pour chaque image, un champ 9 avec le quaternion, et un champ fixe à côté. */
function fakeDjmd(q: Float32Array): Uint8Array {
  const out: number[] = [];
  const f32 = (v: number) => Array.from(new Uint8Array(new Float32Array([v]).buffer));
  for (let k = 0; k < q.length / 4; k++) {
    out.push(0x2a, 0x05, 0x0d, ...f32(1)); // champ 5 : toujours 1, 0, 0, 0 (doit être ignoré)
    out.push(0x4a, 20);
    for (let f = 0; f < 4; f++) out.push(((f + 1) << 3) | 5, ...f32(q[k * 4 + f]!));
  }
  return Uint8Array.from(out);
}

/** Cadence qui varie (montées, descentes) pour que la forme soit reconnaissable. */
const cadence = (raceSec: number) => 172 + 10 * Math.sin(raceSec / 23) + 6 * Math.sin((raceSec * raceSec) / 4000);

function fakeActivity(startMs: number, durationS: number): Activity {
  const records = Array.from({ length: durationS }, (_, i) => ({ t: startMs + i * 1000, dist: i * 3.5, cad: cadence(i) }));
  return { sport: 'running', startMs, endMs: startMs + (durationS - 1) * 1000, totalDistanceM: durationS * 3.5, records };
}

const raceStart = Date.parse('2026-12-13T08:45:12Z');
const OFFSET = 21659;
const creation = raceStart - (OFFSET + 50) * 1000; // départ à 0:50 dans le premier rush

test("lecture de l'orientation DJI : le champ figé est ignoré", () => {
  const q = fakeQuaternions(3, 1, () => 170);
  const read = parseDjiAttitude(fakeDjmd(q));
  assert.equal(read.length, q.length);
  assert.ok(Math.abs(read[4 * 100 + 2]! - q[4 * 100 + 2]!) < 1e-6);
});

test('agitation, cadence et départ repérés dans un rush', () => {
  const m = clipMotion(fakeQuaternions(120, 50, () => 176), FPS);
  assert.ok(m.energy.length >= 119);
  assert.ok(m.energy[20]! < 0.1, 'immobile avant le départ');
  assert.ok(m.energy[80]! > 0.55, 'agité en courant');
  assert.ok(Math.abs(m.cadence[80]! - 176) <= 1, `cadence ${m.cadence[80]}`);
  const at = findStartInClip(m);
  assert.ok(at !== undefined && Math.abs(at - 50) < 0.5, `départ à ${at}`);
});

test('décalage retrouvé grâce au départ', () => {
  const track = buildTrack(fakeActivity(raceStart, 900));
  const clip = { id: 'a', creationMs: creation, motion: clipMotion(fakeQuaternions(400, 50, (t) => cadence(t - 50)), FPS) };
  const r = estimateOffset([clip], track)!;
  assert.ok(Math.abs(r.offsetSec - OFFSET) < 0.5, `trouvé ${r.offsetSec}`);
  assert.equal(r.start?.clipId, 'a');
  assert.equal(r.confidence, 'high');
});

test('décalage retrouvé par la cadence seule (rush pris en pleine course)', () => {
  const track = buildTrack(fakeActivity(raceStart, 900));
  // Rush qui démarre 300 s après le départ, la caméra tourne déjà en courant.
  const creationMid = raceStart + 300 * 1000 - OFFSET * 1000;
  const clip = { id: 'b', creationMs: creationMid, motion: clipMotion(fakeQuaternions(240, 0, (t) => cadence(t + 300)), FPS) };
  const r = estimateOffset([clip], track)!;
  assert.ok(Math.abs(r.offsetSec - OFFSET) <= 2, `trouvé ${r.offsetSec}`);
  assert.equal(r.start, undefined);
});

test('rien à proposer sans mouvement de course', () => {
  const track = buildTrack(fakeActivity(raceStart, 600));
  const clip = { id: 'c', creationMs: creation, motion: clipMotion(fakeQuaternions(60, 60, () => 170), FPS) };
  assert.equal(estimateOffset([clip], track), undefined);
});
