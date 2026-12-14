import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atempoChain, rescaleStab, displaySize, finishFilters, normalizeAdjust, orientFilters, previewObjectPosition, previewStyle, tiltZoom } from './adjust.ts';
import { adjustToDuration, locateInMontage, segmentDuration, totalDuration, type Segment } from './segments.ts';
import { buildVideoGraph } from './export.ts';
import { buildMixGraph, DEFAULT_MIX } from './audio.ts';

test('retouches : valeurs bornées, rien gardé si tout est normal', () => {
  assert.equal(normalizeAdjust({ rotate: 0, contrast: 1, saturation: 1 }), undefined);
  assert.deepEqual(normalizeAdjust({ rotate: -90, flip: true, tilt: 40, brightness: 0.123, contrast: 5, stabilize: true }), {
    rotate: 270,
    flip: true,
    tilt: 15,
    brightness: 0.12,
    contrast: 2,
    stabilize: true,
  });
});

test('quart de tour : largeur et hauteur échangées', () => {
  assert.deepEqual(displaySize(1512, 2688, { rotate: 90 }), { width: 2688, height: 1512 });
  assert.deepEqual(displaySize(1512, 2688, { rotate: 180 }), { width: 1512, height: 2688 });
  assert.deepEqual(orientFilters({ rotate: 90, flip: true }), ['transpose=clock', 'hflip']);
});

test('horizon : agrandissement pour cacher les coins', () => {
  assert.equal(tiltZoom(0, 1920, 1080), 1);
  assert.ok(Math.abs(tiltZoom(5, 1920, 1080) - 1.1511) < 1e-3);
  assert.match(finishFilters({ tilt: 5, brightness: 0.1 }, 1920, 1080).join(','), /^rotate=0\.08727:fillcolor=black,scale=2212:1244:flags=bicubic,crop=1920:1080,eq=brightness=0\.1:contrast=1:saturation=1$/);
  assert.deepEqual(previewStyle({ rotate: 90, flip: true }, 1920, 1080), { transform: 'scaleX(-1) rotate(90deg)', filter: 'none' });
});

test("cadrage dans l'aperçu d'une vidéo tournée", () => {
  assert.deepEqual(previewObjectPosition(undefined, 0.2, 0.5), { x: 0.2, y: 0.5 });
  assert.deepEqual(previewObjectPosition({ rotate: 90 }, 0.2, 0.5), { x: 0.5, y: 0.8 });
  assert.deepEqual(previewObjectPosition({ rotate: 270 }, 0.2, 0.5), { x: 0.5, y: 0.2 });
  assert.deepEqual(previewObjectPosition({ flip: true }, 0.2, 0.5), { x: 0.8, y: 0.5 });
});

test('vitesse du son par étages atempo', () => {
  assert.deepEqual(atempoChain(1), []);
  assert.deepEqual(atempoChain(0.5), ['atempo=0.5']);
  assert.deepEqual(atempoChain(0.25), ['atempo=0.5', 'atempo=0.5']);
  assert.deepEqual(atempoChain(4), ['atempo=2', 'atempo=2']);
  assert.deepEqual(atempoChain(1.5), ['atempo=1.5']);
});

test('ralenti : durée dans le montage, position dans le rush, ajustement', () => {
  const s: Segment[] = [
    { id: '1', clip: 'a', start: 10, end: 14, speed: 0.5 },
    { id: '2', clip: 'a', start: 20, end: 30, filler: true, speed: 2 },
  ];
  assert.equal(segmentDuration(s[0]!), 8);
  assert.equal(totalDuration(s), 13);
  assert.deepEqual(locateInMontage(s, 4), { index: 0, clipTime: 12 });
  assert.deepEqual(locateInMontage(s, 10), { index: 1, clipTime: 24 });
  // 3 s de plus dans le montage = 6 s de plus dans le rush pour un morceau accéléré ×2.
  const r = adjustToDuration(s, 16, { a: 100 });
  assert.ok(r.ok && r.segments[1]!.end === 36);
});

test('export : morceau tourné, ralenti et stabilisé', () => {
  const g = buildVideoGraph({
    segments: [{ id: '1', clip: 'a', start: 10, end: 12, speed: 0.5 }],
    clips: { a: { path: 'a.mp4', width: 1512, height: 2688, adjust: { rotate: 90, tilt: 2 } } },
    stabFiles: { '1': '/tmp/x.trf' },
    width: 1920,
    height: 1080,
    fps: '60000/1001',
  })!;
  assert.deepEqual(g.inputs, ['-ss', '10', '-t', '2.5', '-i', 'a.mp4']);
  assert.match(g.filter, /trim=duration=2,setpts=PTS-STARTPTS,transpose=clock,scale=1920:1080:flags=lanczos,vidstabtransform=input='\/tmp\/x\.trf'.*,crop=1920:1080:0:0,rotate=.*,setpts=PTS\/0\.5,fps=60000\/1001,/);
  const plain = buildVideoGraph({ segments: [{ id: '1', clip: 'a', start: 10, end: 12, speed: 2 }], clips: { a: { path: 'a.mp4', width: 2688, height: 1512 } }, width: 1920, height: 1080, fps: '30' })!;
  assert.match(plain.filter, /setpts=PTS-STARTPTS,setpts=PTS\/2,fps=30,scale=1920:1080/);
  assert.equal(g.duration, 4);
  const a = buildMixGraph({ segments: [{ id: '1', clip: 'a', start: 10, end: 12, speed: 0.5 }], clips: { a: { path: 'a.mp4', hasAudio: true } }, musics: [], mix: DEFAULT_MIX })!;
  assert.match(a.filter, /atrim=0:2,asetpts=N\/SR\/TB,atempo=0\.5,apad,atrim=0:4/);
  assert.equal(a.duration, 4);
});

test('stabilisation : mouvements agrandis pour la taille de sortie', () => {
  const t = 'Frame 2 (List 2 [(LM 1 -2 1167 1212 151 0.634310 0.382966),(LM 0 3 819 12 151 0.6 0.3)])';
  assert.equal(rescaleStab(t, 2), 'Frame 2 (List 2 [(LM 2 -4 2334 2424 302 0.634310 0.382966),(LM 0 6 1638 24 302 0.6 0.3)])');
});
