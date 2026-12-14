import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bitrateForSize, buildVideoGraph, coverCrop, cropAxis, estimateSizeMB, montageUtc, outputFps, outputSize, PRESETS } from './export.ts';
import { titleAlpha } from './draw.ts';
import type { ClipInfo } from './project.ts';

test('taille de sortie par format', () => {
  assert.deepEqual(outputSize('landscape', 1080), { width: 1920, height: 1080 });
  assert.deepEqual(outputSize('vertical', 1080), { width: 1080, height: 1920 });
  assert.deepEqual(outputSize('portrait45', 1080), { width: 1080, height: 1350 });
  assert.deepEqual(outputSize('landscape', 1512), { width: 2688, height: 1512 });
});

test('cadence : 59,94 si les rushs sont en 59,94', () => {
  assert.equal(outputFps(60, '60000/1001'), '60000/1001');
  assert.equal(outputFps(30, '60000/1001'), '30000/1001');
  assert.equal(outputFps(60, '50/1'), '60');
});

test('taille estimée et débit pour une taille visée', () => {
  assert.equal(Math.round(estimateSizeMB(PRESETS.share.settings, 208)), 421);
  assert.equal(bitrateForSize(100, 200), 3.8);
});

test('recadrage : rush paysage en vertical, rogné à gauche/droite selon le cadrage', () => {
  assert.equal(cropAxis(2688, 1512, 1080, 1920), 'x');
  assert.equal(cropAxis(1512, 2688, 1920, 1080), 'y');
  assert.equal(cropAxis(2688, 1512, 1920, 1080), undefined);
  const c = coverCrop(2688, 1512, 1080, 1920, 0, 0.5);
  assert.equal(c.sh, 1920);
  assert.equal(c.x, 0);
  assert.equal(coverCrop(2688, 1512, 1080, 1920, 1, 0.5).x, c.sw - 1080);
});

test('image du montage : un passage par morceau, recadré, à la cadence de sortie', () => {
  const g = buildVideoGraph({
    segments: [
      { id: '1', clip: 'a', start: 10, end: 15, frame: { x: 0.2 } },
      { id: '2', clip: 'b', start: 0, end: 3 },
    ],
    clips: { a: { path: 'a.mp4', width: 2688, height: 1512 }, b: { path: 'b.mp4', width: 1512, height: 2688 } },
    width: 1080,
    height: 1920,
    fps: '60000/1001',
    firstInput: 1,
    decodeArgs: ['-hwaccel', 'videotoolbox'],
  })!;
  assert.deepEqual(g.inputs.slice(0, 8), ['-hwaccel', 'videotoolbox', '-ss', '10', '-t', '5.5', '-i', 'a.mp4']);
  assert.match(g.filter, /^\[1:v:0\]trim=duration=5,setpts=PTS-STARTPTS,fps=60000\/1001,scale=3414:1920:flags=lanczos,crop=1080:1920:467:0/);
  assert.match(g.filter, /\[2:v:0\]/);
  assert.match(g.filter, /concat=n=2:v=1:a=0\[base\]$/);
  assert.equal(g.duration, 8);
});

test("heure réelle d'un instant du montage", () => {
  const clips = [{ id: 'a', creationMs: 1000_000 } as ClipInfo];
  const segs = [{ id: '1', clip: 'a', start: 10, end: 20 }, { id: '2', clip: 'a', start: 100, end: 110 }];
  assert.equal(montageUtc(segs, clips, 60, 12), 1000_000 + (100 + 2 + 60) * 1000);
});

test("titre d'ouverture : fondu d'entrée et de sortie", () => {
  const t = { text: 'Cross de Nuillé', duration: 4 };
  assert.equal(titleAlpha(t, 0), 0);
  assert.equal(titleAlpha(t, 2), 1);
  assert.equal(titleAlpha(t, 4.1), 0);
  assert.equal(titleAlpha({ text: ' ' }, 1), 0);
});
