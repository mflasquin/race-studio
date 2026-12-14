import { test } from 'node:test';
import assert from 'node:assert/strict';
import { musicPlan } from './music.ts';

test('musiques à la suite avec fondu enchaîné', () => {
  assert.deepEqual(musicPlan([]), { starts: [], total: 0 });
  assert.deepEqual(musicPlan([100]), { starts: [0], total: 100 });
  assert.deepEqual(musicPlan([100, 60, 30], 2), { starts: [0, 98, 156], total: 186 });
  // Fondu limité à la moitié d'une musique très courte.
  assert.deepEqual(musicPlan([100, 2], 2), { starts: [0, 99], total: 101 });
});
