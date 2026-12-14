import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adjustToDuration,
  duplicateSegment,
  isChronological,
  locateInMontage,
  moveSegment,
  normalizeSegments,
  overlappingIds,
  sortChronological,
  splitSegment,
  totalDuration,
  type Segment,
} from './segments.ts';

const seg = (id: string, clip: string, start: number, end: number, extra: Partial<Segment> = {}): Segment => ({ id, clip, start, end, ...extra });
const order = ['c2', 'c3', 'c4'];

test('ordre chronologique : rush puis début', () => {
  const list = [seg('a', 'c3', 10, 20), seg('b', 'c2', 50, 60), seg('c', 'c2', 5, 8)];
  assert.deepEqual(sortChronological(list, order).map((s) => s.id), ['c', 'b', 'a']);
  assert.equal(isChronological(list, order), false);
});

test('même moment utilisé deux fois : signalé', () => {
  const ids = overlappingIds([seg('a', 'c2', 10, 20), seg('b', 'c2', 15, 25), seg('c', 'c3', 15, 25)]);
  assert.deepEqual([...ids].sort(), ['a', 'b']);
});

test('ciseaux : coupe en deux, le bouche-trou reste sur la première partie', () => {
  const out = splitSegment([seg('a', 'c2', 10, 20, { filler: true, label: 'bois' })], 'a', 14)!;
  assert.equal(out.length, 2);
  assert.deepEqual([out[0]!.start, out[0]!.end, out[1]!.start, out[1]!.end], [10, 14, 14, 20]);
  assert.equal(out[1]!.filler, false);
  assert.equal(out[1]!.label, 'bois (suite)');
  assert.equal(splitSegment(out, 'a', 10.2), undefined);
});

test('ajuster : le bouche-trou absorbe l’écart avec la musique', () => {
  const list = [seg('a', 'c2', 47, 60), seg('b', 'c3', 0, 30, { filler: true }), seg('c', 'c4', 100, 110)];
  const r = adjustToDuration(list, 184.79, { c2: 800, c3: 236, c4: 277 });
  assert.ok(r.ok);
  assert.ok(Math.abs(totalDuration(r.segments) - 184.79) < 1e-6);
  assert.equal(r.segments[1]!.start, 0);
});

test('ajuster : rush trop court ou pas de bouche-trou', () => {
  assert.equal(adjustToDuration([seg('a', 'c2', 0, 10)], 30, { c2: 100 }).ok, false);
  const r = adjustToDuration([seg('a', 'c2', 0, 10, { filler: true })], 300, { c2: 100 });
  assert.equal(r.ok, false);
});

test('ajuster : si la fin du rush est atteinte, le début recule', () => {
  const r = adjustToDuration([seg('a', 'c2', 90, 95, { filler: true })], 20, { c2: 100 });
  assert.ok(r.ok);
  assert.deepEqual([r.segments[0]!.start, r.segments[0]!.end], [80, 100]);
});

test('position dans le montage', () => {
  const list = [seg('a', 'c2', 10, 20), seg('b', 'c3', 5, 10)];
  assert.deepEqual(locateInMontage(list, 12), { index: 1, clipTime: 7 });
  assert.deepEqual(locateInMontage(list, 3), { index: 0, clipTime: 13 });
});

test('liste lue sur disque : rushs inconnus écartés, bornes corrigées', () => {
  const out = normalizeSegments(
    [
      { id: 'a', clip: 'c2', start: -3, end: 5000, label: ' départ ' },
      { id: 'b', clip: 'inconnu', start: 0, end: 5 },
      { clip: 'c3', start: 'x', end: 5 },
    ],
    { c2: 800, c3: 200 },
  );
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], { id: 'a', clip: 'c2', start: 0, end: 800, label: 'départ' });
});

test('déplacer un extrait dans la liste', () => {
  const list = [seg('a', 'c2', 0, 5), seg('b', 'c2', 10, 15), seg('c', 'c3', 0, 5)];
  assert.deepEqual(moveSegment(list, 0, 2).map((s) => s.id), ['b', 'c', 'a']);
  assert.deepEqual(moveSegment(list, 2, 0).map((s) => s.id), ['c', 'a', 'b']);
});

test('dupliquer un extrait : copie juste après, sans bouche-trou', () => {
  const list = [seg('a', 'c2', 0, 5, { filler: true, label: 'Départ' }), seg('b', 'c2', 10, 15)];
  const r = duplicateSegment(list, 'a')!;
  assert.equal(r.segments.length, 3);
  assert.equal(r.segments[1]!.id, r.id);
  assert.notEqual(r.id, 'a');
  assert.deepEqual({ ...r.segments[1]!, id: 'x' }, { id: 'x', clip: 'c2', start: 0, end: 5, label: 'Départ' });
  assert.equal(duplicateSegment(list, 'zz'), undefined);
});
