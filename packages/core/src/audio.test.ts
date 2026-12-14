import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMixGraph, DEFAULT_MIX, resolveMix } from './audio.ts';
import type { Segment } from './segments.ts';

const seg = (id: string, clip: string, start: number, end: number, extra: Partial<Segment> = {}): Segment => ({ id, clip, start, end, ...extra });
const clips = { a: { path: 'a.mp4', hasAudio: true }, b: { path: 'b.mp4', hasAudio: false } };

test('réglages du mélange : défaut 70/30 et bornes', () => {
  assert.deepEqual(resolveMix(undefined), DEFAULT_MIX);
  assert.deepEqual(resolveMix({ music: 3, original: -1, normalize: false }), { music: 1, original: 0, normalize: false });
});

test('rien à mélanger sans morceau', () => {
  assert.equal(buildMixGraph({ segments: [], clips, musics: [], mix: DEFAULT_MIX }), undefined);
});

test('son original seul : morceaux lus à leur place, rush muet remplacé par du silence', () => {
  const g = buildMixGraph({ segments: [seg('1', 'a', 10, 15), seg('2', 'b', 0, 3)], clips, musics: [], mix: DEFAULT_MIX })!;
  assert.deepEqual(g.inputs, ['-ss', '10', '-t', '5.5', '-i', 'a.mp4']);
  assert.equal(g.duration, 8);
  assert.match(g.filter, /anullsrc/);
  assert.match(g.filter, /concat=n=2:v=0:a=1,loudnorm=I=-24:TP=-4:LRA=11/);
  assert.match(g.filter, /alimiter=limit=0\.95/);
});

test('deux musiques en fondu enchaîné, musique baissée pendant un morceau, morceau coupé', () => {
  const g = buildMixGraph({
    segments: [seg('1', 'a', 0, 10, { duck: true }), seg('2', 'a', 20, 30, { volume: 0 })],
    clips,
    musics: [
      { path: 'm1.mp3', duration: 100, volume: 1 },
      { path: 'm2.mp3', duration: 50, volume: 0.5 },
    ],
    mix: DEFAULT_MIX,
  })!;
  // Morceau coupé : pas lu, remplacé par du silence ; donc une seule entrée vidéo + deux musiques.
  assert.deepEqual(g.inputs, ['-ss', '0', '-t', '10.5', '-i', 'a.mp4', '-i', 'm1.mp3', '-i', 'm2.mp3']);
  assert.match(g.filter, /acrossfade=d=2/);
  assert.match(g.filter, /volume=0\.5\[m1\]/);
  assert.match(g.filter, /clip\(\(t-\(-0\.4\)\)\/0\.4,0,1\)\*clip\(\(\(10\.4\)-t\)\/0\.4,0,1\)/);
  assert.match(g.filter, /afade=t=out:st=17:d=3/);
  assert.match(g.filter, /amix=inputs=2:normalize=0/);
});
