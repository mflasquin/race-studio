import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BEATS_SAMPLE_RATE, detectBeats, montageBeats, snapCutsToBeats, type MusicBeats } from './beats.ts';
import { montageStarts, totalDuration, type Segment } from './segments.ts';

const SR = BEATS_SAMPLE_RATE;

/** Musique de synthèse : grosse caisse sur le 1er temps de chaque mesure, charleston à chaque temps, un peu de bruit. */
function fakeMusic(bpm: number, seconds: number, first = 0.3): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < out.length; i++) out[i] = 0.02 * rnd();
  const beat = 60 / bpm;
  for (let k = 0; first + k * beat < seconds - 0.3; k++) {
    const at = Math.round((first + k * beat) * SR);
    const kick = k % 4 === 0;
    for (let i = 0; i < 0.12 * SR && at + i < out.length; i++) {
      const env = Math.exp(-i / (0.03 * SR));
      out[at + i]! += kick ? 0.8 * env * Math.sin((2 * Math.PI * 60 * i) / SR) : 0.3 * env * rnd();
    }
  }
  return out;
}

test('tempo, temps et débuts de mesure trouvés', () => {
  const r = detectBeats(fakeMusic(128, 30));
  assert.ok(Math.abs(r.bpm - 128) < 1.5, `tempo ${r.bpm}`);
  const beat = 60 / 128;
  // Chaque temps trouvé tombe sur un vrai temps (à 30 ms près).
  for (const t of r.beats.slice(1, -1)) {
    const k = Math.round((t - 0.3) / beat);
    assert.ok(Math.abs(t - (0.3 + k * beat)) < 0.03, `temps à ${t}`);
  }
  // Les mesures tombent sur la grosse caisse (un temps sur quatre depuis 0,3 s).
  for (const t of r.downbeats.slice(0, -1)) {
    const k = Math.round((t - 0.3) / beat);
    assert.equal(k % 4, 0, `mesure à ${t}`);
  }
});

test('temps des musiques placés dans le montage (fondu enchaîné)', () => {
  const a: MusicBeats = { bpm: 120, beats: [0.5, 1, 1.5, 2, 2.5, 3, 3.5], downbeats: [0.5, 2.5] };
  const b: MusicBeats = { bpm: 120, beats: [0.25, 0.75, 1.25, 1.75], downbeats: [0.25] };
  // Deuxième musique à 2,8 s, la première dure 3,8 s : fondu de 1 s, bascule à 3,3 s.
  const g = montageBeats([
    { start: 0, duration: 3.8, beats: a },
    { start: 2.8, duration: 2, beats: b },
  ]);
  assert.deepEqual(g.beats, [0.5, 1, 1.5, 2, 2.5, 3, 3.55, 4.05, 4.55]);
  assert.deepEqual(g.downbeats, [0.5, 2.5]);
});

const seg = (clip: string, start: number, end: number, extra: Partial<Segment> = {}): Segment => ({ id: `${clip}${start}`, clip, start, end, ...extra });
// Temps toutes les 0,5 s, mesure toutes les 2 s, sur 60 s.
const grid = {
  beats: Array.from({ length: 121 }, (_, i) => i * 0.5),
  downbeats: Array.from({ length: 31 }, (_, i) => i * 2),
};
const lens = { a: 100, b: 100, c: 100, d: 100, e: 100 };

test('coupes calées sur les temps, la fin reste pile sur la musique', () => {
  const segs = [seg('a', 10, 13.3), seg('b', 20, 26.1), seg('c', 0, 20, { filler: true }), seg('d', 40, 44.2), seg('e', 50, 55.9)];
  const target = 60;
  const r = snapCutsToBeats(segs, grid, lens, { mode: 'beat', target });
  assert.ok(Math.abs(totalDuration(r.segments) - target) < 1e-6, `durée ${totalDuration(r.segments)}`);
  for (const c of montageStarts(r.segments).slice(1)) assert.ok(Math.abs(c / 0.5 - Math.round(c / 0.5)) < 1e-6, `coupe à ${c}`);
  assert.equal(r.skipped, 0);
  assert.ok(r.maxShift <= 0.25 + 1e-9);
  // Avant le bouche-trou, le début des morceaux ne bouge pas ; après, c'est la fin.
  assert.equal(r.segments[0]!.start, 10);
  assert.equal(r.segments[1]!.start, 20);
  assert.equal(r.segments[3]!.end, 44.2);
  assert.equal(r.segments[4]!.end, 55.9);
});

test('mode mesure : la coupe va sur le début de mesure proche', () => {
  const r = snapCutsToBeats([seg('a', 0, 2.6), seg('b', 0, 5)], grid, lens, { mode: 'bar' });
  assert.equal(montageStarts(r.segments)[1], 2);
  const r2 = snapCutsToBeats([seg('a', 0, 2.6), seg('b', 0, 5)], grid, lens, { mode: 'beat' });
  assert.equal(montageStarts(r2.segments)[1], 2.5);
});

test('vitesse du morceau respectée, et rush trop court : coupe laissée', () => {
  // Ralenti ×0,5 : 1,3 s de rush = 2,6 s dans le montage ; caler à 2,5 retire 0,05 s de rush.
  const slow = snapCutsToBeats([seg('a', 0, 1.3, { speed: 0.5 }), seg('b', 0, 5)], grid, lens, { mode: 'beat' });
  assert.equal(slow.segments[0]!.end, 1.25);
  // Rush qui s'arrête à 2,6 s : impossible d'allonger jusqu'à 3 s.
  const short = snapCutsToBeats([seg('a', 0, 2.8), seg('b', 0, 5)], grid, { a: 2.8, b: 100 }, { mode: 'beat' });
  assert.equal(short.segments[0]!.end, 2.8);
  assert.equal(short.skipped, 1);
});
