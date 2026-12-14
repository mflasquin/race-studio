import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { parseFit, recordAt } from './fit.ts';

// Utilise le .fit du dossier example/ s'il est présent (non versionné).
const path = new URL('../../../example/25380041588_ACTIVITY.fit', import.meta.url);

test('lecture du .fit du cross', { skip: !existsSync(path) && 'example/ absent' }, () => {
  const a = parseFit(new Uint8Array(readFileSync(path)));
  assert.equal(new Date(a.startMs).toISOString(), '2026-12-13T08:45:12.000Z');
  assert.equal(a.records.length, 2380);
  assert.ok(Math.abs(a.totalDistanceM - 8842.36) < 0.01);
  const r = recordAt(a, Date.parse('2026-12-13T08:45:13.500Z'))!;
  assert.equal(new Date(r.t).toISOString(), '2026-12-13T08:45:13.000Z');
  assert.ok(r.lat! > 47 && r.lat! < 49 && r.lon! < 0 && r.lon! > -1);
  assert.equal(recordAt(a, a.startMs - 1000), undefined);
});
