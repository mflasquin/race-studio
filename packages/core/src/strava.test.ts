import { test } from 'node:test';
import assert from 'node:assert/strict';
import { raceSummary, stravaHighlight, STRAVA_VIDEO_MAX_S, STRAVA_VIDEO_S } from './strava.ts';
import { totalDuration, type Segment } from './segments.ts';
import { buildTrack } from './metrics.ts';

const seg = (clip: string, start: number, end: number, extra: Partial<Segment> = {}): Segment => ({ id: `${clip}-${start}`, clip, start, end, ...extra });

// Montage de 16 morceaux (≈ 3 min 30), comme le cross de Nuillé.
const montage: Segment[] = [
  seg('a', 47.5, 60, { label: 'départ' }),
  ...Array.from({ length: 13 }, (_, i) => seg('b', i * 20, i * 20 + 10 + (i % 3) * 2)),
  seg('c', 0, 31, { filler: true }),
  seg('d', 262, 274.3, { label: 'arche' }),
];

test('vidéo Strava : moins de 30 s, départ au début, arche à la fin', () => {
  const short = stravaHighlight(montage);
  const d = totalDuration(short);
  assert.ok(Math.abs(d - STRAVA_VIDEO_S) < 0.01, `durée ${d}`);
  assert.ok(d < STRAVA_VIDEO_MAX_S);
  assert.equal(short[0]!.clip, 'a');
  assert.equal(short[0]!.start, 47.5, 'le départ commence comme dans le montage (2-3 s avant le coup de feu)');
  assert.equal(short.at(-1)!.clip, 'd');
  assert.equal(short.at(-1)!.end, 274.3, "on garde la fin : le passage sous l'arche");
  assert.ok(short.length >= 5, `${short.length} morceaux`);
  assert.ok(!short.some((s) => s.filler), 'pas de bouche-trou dans la version courte');
  assert.equal(new Set(short.map((s) => s.id)).size, short.length);
  assert.ok(short.every((s) => !montage.some((m) => m.id === s.id)), 'nouveaux identifiants');
});

test('vidéo Strava : la vitesse des morceaux est respectée', () => {
  const slow = montage.map((s, i) => (i === montage.length - 1 ? { ...s, speed: 0.5 } : s));
  const short = stravaHighlight(slow);
  assert.ok(Math.abs(totalDuration(short) - STRAVA_VIDEO_S) < 0.01);
  const last = short.at(-1)!;
  assert.equal(last.speed, 0.5);
  assert.ok(last.end - last.start <= 6 * 0.5 + 1e-9 || totalDuration([last]) <= 12.3);
});

test('vidéo Strava : un montage déjà court reste entier', () => {
  const short = stravaHighlight([seg('a', 0, 10), seg('b', 5, 15)]);
  assert.equal(totalDuration(short), 20);
  assert.equal(short.length, 2);
});

test('chiffres du récapitulatif', () => {
  const startMs = Date.UTC(2026, 11, 13, 8, 45, 12);
  const records = Array.from({ length: 601 }, (_, i) => ({ t: startMs + i * 1000, dist: i * 4, alt: 100 + (i < 300 ? i / 10 : 30), hr: 150 + (i % 20) }));
  const track = buildTrack({ sport: 'running', startMs, endMs: startMs + 600_000, totalDistanceM: 2400, records });
  const s = raceSummary(track);
  assert.equal(s.elapsedSec, 600);
  assert.equal(s.distanceM, 2400);
  assert.equal(s.paceSecPerKm, 250);
  assert.equal(s.hrMax, 169);
  assert.ok(s.hrAvg! >= 159 && s.hrAvg! <= 160);
  assert.ok(Math.abs(s.dPlusM! - 30) <= 2, `D+ ${s.dPlusM}`);
});
