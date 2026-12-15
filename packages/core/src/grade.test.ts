import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzePixels, gradeFilterId, gradeFilters, gradeRecipe, gradeRecipes, gradeTarget, normalizeGrade, saturationMatrix } from './grade.ts';
import { effectiveAdjusts, finishFilters, previewStyle } from './adjust.ts';

function pixels(list: [number, number, number][], repeat = 1): Uint8Array {
  const out = new Uint8Array(list.length * repeat * 3);
  for (let k = 0; k < repeat; k++) list.forEach((p, i) => out.set(p, (k * list.length + i) * 3));
  return out;
}

test('analyse : niveaux, moyenne et zones neutres (l\'herbe verte ignorée)', () => {
  // Moitié herbe très verte, moitié nuages gris un peu bleutés.
  const s = analyzePixels(pixels([[40, 140, 30], [180, 185, 200]], 100))!;
  assert.ok(Math.abs(s.mean - (0.2126 * 110 + 0.7152 * 162.5 + 0.0722 * 115) / 255) < 0.01);
  assert.deepEqual(s.neutral, [0.7059, 0.7255, 0.7843]);
  assert.ok(s.lo < 0.45 && s.hi > 0.65);
  // Rien de neutre : pas de correction des blancs possible.
  assert.equal(analyzePixels(pixels([[40, 140, 30]], 10))!.neutral, undefined);
});

test('lumière visée : médiane des rushs, bornée', () => {
  const st = (mean: number) => ({ lo: 0, hi: 1, mean });
  assert.equal(gradeTarget([st(0.3), st(0.44), st(0.6)]), 0.44);
  assert.equal(gradeTarget([st(0.2), st(0.3)]), 0.4);
  assert.equal(gradeTarget([]), 0.45);
});

test('correction : rush sombre et bleuté éclairci et réchauffé, bornes respectées', () => {
  const stats = { lo: 0.05, hi: 0.8, mean: 0.3, neutral: [0.5, 0.55, 0.65] as [number, number, number] };
  const r = gradeRecipe(stats, { auto: true, strength: 1 }, 0.45)!;
  assert.ok(r.gamma < 1, 'éclairci');
  assert.ok(r.slope[0]! > r.slope[2]!, 'moins bleu');
  assert.ok(r.slope.every((v) => v <= 1.4 * 1.18 + 1e-9));
  // Point neutre : redevient (presque) gris.
  const out = [0, 1, 2].map((i) => stats.neutral[i]! * r.slope[i]! + r.offset[i]!);
  assert.ok(Math.max(...out) - Math.min(...out) < 0.06);
  // Force 0 : seulement le style.
  assert.equal(gradeRecipe(stats, { auto: true, strength: 0 }, 0.45), undefined);
  assert.equal(gradeRecipe(stats, { auto: false }, 0.45), undefined);
  assert.equal(gradeRecipe(undefined, { look: 'vif' }, 0.45)!.saturation, 1.22);
});

test('filtres ffmpeg et SVG : même recette, matrice de saturation identique au SVG', () => {
  const r = { slope: [1.2, 1, 1] as [number, number, number], offset: [-0.05, 0, 0] as [number, number, number], gamma: 0.9, saturation: 1 };
  const f = gradeFilters(r);
  assert.equal(f.length, 3);
  assert.match(f[1]!, /^lutrgb=r=clip\(pow\(clip\(val\/255\*1\.2000\+-0\.0500\\,0\\,1\)\\,0\.9000\)\*255\\,0\\,255\)/);
  assert.equal(gradeFilters(undefined).length, 0);
  // Saturation 1 : matrice identité.
  assert.deepEqual(saturationMatrix(1).map((v) => Math.round(v * 1000) / 1000), [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.equal(gradeFilterId(r), gradeFilterId({ ...r }));
  assert.notEqual(gradeFilterId(r), gradeFilterId({ ...r, gamma: 0.91 }));
});

test('retouches effectives : l\'étalonnage passe avant les couleurs manuelles', () => {
  const grade = normalizeGrade({ auto: true, look: 'chaud', stats: { A: { lo: 0.1, hi: 0.9, mean: 0.3 }, X: { lo: 2 } } })!;
  assert.deepEqual(Object.keys(grade.stats!), ['A']);
  const adj = effectiveAdjusts([{ id: 'A', adjust: { contrast: 1.2 } }, { id: 'B' }], grade);
  assert.ok(adj.A?.grade && adj.B?.grade, 'le style vaut aussi pour un rush pas encore analysé');
  const f = finishFilters(adj.A, 1920, 1080);
  assert.match(f[0]!, /^scale=in_color_matrix/);
  assert.match(f.at(-1)!, /^eq=/);
  assert.match(previewStyle(adj.A, 1920, 1080).filter, /^url\(#grade-\w+\) contrast\(1\.2\)$/);
  assert.equal(Object.values(gradeRecipes(undefined, ['A'])).filter(Boolean).length, 0);
});
