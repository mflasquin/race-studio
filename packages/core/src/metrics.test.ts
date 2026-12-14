import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import type { Activity, FitRecord } from './fit.ts';
import { buildTrack, formatElapsed, formatPace, metricsAt } from './metrics.ts';
import { parseFit } from './fit.ts';

const T0 = Date.parse('2026-12-13T08:45:12Z');

function activity(records: Omit<FitRecord, 't'>[]): Activity {
  const rs = records.map((r, i) => ({ t: T0 + i * 1000, ...r }));
  return { sport: 'running', startMs: T0, endMs: rs.at(-1)!.t, totalDistanceM: rs.at(-1)!.dist ?? 0, records: rs };
}

test('vitesse sur fenêtre centrée ±4 s : pas de retard au changement d’allure', () => {
  // 20 s à 2 m/s, puis 20 s à 4 m/s.
  const recs = [];
  let d = 0;
  for (let i = 0; i < 40; i++) {
    recs.push({ dist: d });
    d += i < 20 ? 2 : 4;
  }
  const track = buildTrack(activity(recs));
  assert.equal(metricsAt(track, T0 + 10_000)!.speedKmh, 7.2);
  assert.equal(metricsAt(track, T0 + 30_000)!.speedKmh, 14.4);
  // Juste au changement (20 s) : la moyenne centrée est déjà à mi-chemin.
  assert.ok(Math.abs(metricsAt(track, T0 + 20_000)!.speedKmh! - 10.8) < 0.01);
});

test('allure masquée quand on marche trop lentement', () => {
  const track = buildTrack(activity(Array.from({ length: 20 }, (_, i) => ({ dist: i * 0.5 }))));
  assert.equal(metricsAt(track, T0 + 10_000)!.paceSecPerKm, undefined);
  assert.equal(formatPace(undefined), `--'--"`);
  assert.equal(formatPace(299.6), `5'00"`);
});

test('D+ avec hystérésis de 1 m : le bruit ne compte pas', () => {
  // Altitude qui oscille de ±0,4 m autour de 50 m, puis monte de 10 m.
  const recs = Array.from({ length: 60 }, (_, i) => ({ dist: i * 3, alt: i < 30 ? 50 + (i % 2 ? 0.4 : -0.4) : 50 + (i - 30) / 3 }));
  const track = buildTrack(activity(recs));
  assert.equal(metricsAt(track, T0 + 25_000)!.dPlus, 0);
  const end = metricsAt(track, T0 + 59_000)!.dPlus;
  assert.ok(end > 5 && end < 10, `D+ ${end}`);
});

test('hors de l’activité : rien, sauf si on force', () => {
  const track = buildTrack(activity([{ dist: 0 }, { dist: 3 }, { dist: 6 }]));
  assert.equal(metricsAt(track, T0 - 1000), undefined);
  assert.equal(metricsAt(track, T0 - 1000, true)!.elapsed, 0);
});

test('affichage du temps de course', () => {
  assert.equal(formatElapsed(65), '01:05');
  assert.equal(formatElapsed(3725), '1:02:05');
});

const fitPath = new URL('../../../example/25380041588_ACTIVITY.fit', import.meta.url);
test('cross de Nuillé : valeurs cohérentes avec la note de session', { skip: !existsSync(fitPath) && 'example/ absent' }, () => {
  const track = buildTrack(parseFit(new Uint8Array(readFileSync(fitPath))));
  const end = metricsAt(track, track.startMs + (track.length - 1) * 1000)!;
  assert.ok(Math.abs(end.dist - 8842.36) < 1);
  // Note : altitude 47–93 m, D+ ≈ 140 m.
  assert.ok(track.altMin > 44 && track.altMax < 96, `${track.altMin}–${track.altMax}`);
  assert.ok(end.dPlus > 110 && end.dPlus < 170, `D+ ${end.dPlus}`);
  assert.ok(track.hasGps);
});
