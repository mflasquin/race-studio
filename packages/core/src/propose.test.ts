import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProposePrompt, buildRaceSummary, finalizeProposal, findClimbs, proposalSchema, raceMoment } from './propose.ts';
import { totalDuration } from './segments.ts';
import type { Track } from './metrics.ts';
import type { ClipInfo } from './project.ts';

function fakeTrack(alt: number[]): Track {
  const n = alt.length;
  const arr = (f: (i: number) => number) => Float64Array.from({ length: n }, (_, i) => f(i));
  return {
    startMs: Date.UTC(2026, 11, 13, 10, 0, 0),
    length: n,
    dist: arr((i) => i * 4),
    speed: arr(() => 4),
    hr: arr(() => 160),
    cadence: arr(() => 175),
    alt: Float64Array.from(alt),
    dPlus: arr(() => 0),
    lat: arr(() => NaN),
    lon: arr(() => NaN),
    hasGps: false,
    hasAlt: true,
    totalDistanceM: (n - 1) * 4,
    altMin: Math.min(...alt),
    altMax: Math.max(...alt),
  };
}

const clip = (id: string, duration: number, creationMs?: number): ClipInfo => ({
  id,
  file: `${id}.MP4`,
  duration,
  creationMs,
  fps: '30',
  width: 1920,
  height: 1080,
  codec: 'h264',
  hasAudio: true,
  portrait: false,
});

test('montées : une montée de 10 m repérée, les petites bosses ignorées', () => {
  const alt = [
    ...Array.from({ length: 50 }, () => 100),
    ...Array.from({ length: 50 }, (_, i) => 100 + i * 0.2), // +10 m
    ...Array.from({ length: 50 }, (_, i) => 110 - i * 0.2),
    ...Array.from({ length: 30 }, (_, i) => 100 + (i % 10) * 0.2), // bosses de 2 m
  ];
  const climbs = findClimbs(fakeTrack(alt));
  assert.equal(climbs.length, 1);
  assert.equal(climbs[0]!.from, 50);
  assert.equal(climbs[0]!.to, 100);
  assert.ok(Math.abs(climbs[0]!.gain - 10) < 1e-6);
});

test('moment de course et résumé : départ et arrivée placés dans les rushs', () => {
  const track = fakeTrack(Array.from({ length: 601 }, () => 100));
  assert.equal(raceMoment(track, -12), 'départ dans 0:12');
  assert.equal(raceMoment(track, 125), 'course 02:05 · km 0,50 · 160 bpm');
  assert.equal(raceMoment(track, 610), 'arrivée il y a 0:10');
  // Rush A : commence 10 s avant le départ ; rush B : finit 20 s après l'arrivée.
  const a = clip('A', 60, track.startMs - 10_000);
  const b = clip('B', 100, track.startMs + 520_000);
  const md = buildRaceSummary({ name: 'Cross', clips: [a, b], offsetSec: 0, track, sheets: { A: [{ file: 'planches/A_01.jpg', from: 0, to: 95 }] } });
  assert.match(md, /Départ de la course à 10\.0 s dans ce rush/);
  assert.match(md, /Arrivée \(fin de la montre\) à 80\.0 s dans ce rush/);
  assert.match(md, /`planches\/A_01\.jpg` \(0:00–1:35\)/);
  assert.match(md, /\| 1 \| 04:10 \|/);
});

test('consigne et schéma : durée visée, consigne, rushs permis', () => {
  const p = buildProposePrompt({ target: 183.4, chronoLock: true, instruction: 'plus de plans de l’arrivée' });
  assert.match(p, /183\.4 s/);
  assert.match(p, /Consigne de l'utilisateur : plus de plans/);
  const schema = proposalSchema(['A', 'B']) as { properties: { segments: { items: { properties: { clip: { enum: string[] } } } } } };
  assert.deepEqual(schema.properties.segments.items.properties.clip.enum, ['A', 'B']);
});

test('vérification : morceaux bornés, triés, un seul bouche-trou, durée ajustée', () => {
  const clips = [clip('A', 60), clip('B', 100)];
  const raw = {
    comment: ' Départ puis arrivée. ',
    segments: [
      { clip: 'B', start: 10, end: 22, label: 'arche', filler: true },
      { clip: 'A', start: 5, end: 15, label: 'départ', filler: true },
      { clip: 'A', start: 50, end: 80, label: 'trop long' }, // fin bornée à 60
      { clip: 'Z', start: 0, end: 5, label: 'rush inconnu' },
    ],
  };
  const p = finalizeProposal(raw, clips, { target: 40, chronoLock: true });
  assert.deepEqual(p.segments.map((s) => s.label), ['départ', 'trop long', 'arche']);
  assert.equal(p.segments.filter((s) => s.filler).length, 1);
  assert.equal(p.segments[0]!.filler, undefined);
  assert.equal(p.segments[2]!.filler, true); // le plus long des deux bouche-trous proposés
  assert.equal(p.segments[1]!.end, 60);
  assert.ok(Math.abs(totalDuration(p.segments) - 40) < 1e-6);
  assert.equal(p.comment, 'Départ puis arrivée.');
  assert.deepEqual(p.warnings, ['1 morceau(x) invalide(s) écarté(s).']);
});

test('vérification : sans bouche-trou, le plus long morceau le devient', () => {
  const clips = [clip('A', 60)];
  const p = finalizeProposal({ segments: [{ clip: 'A', start: 0, end: 4 }, { clip: 'A', start: 10, end: 30 }], comment: '' }, clips, {
    target: 30,
    chronoLock: true,
  });
  assert.equal(p.segments[1]!.filler, true);
  assert.ok(Math.abs(totalDuration(p.segments) - 30) < 1e-6);
  assert.deepEqual(p.warnings, []);
});
