import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipTimeToUtc, formatOffset, offsetFromMarker } from './sync.ts';

// Cross de Nuillé : rush 0002 enregistré à 02:43:23Z (horloge caméra fausse),
// départ à 0:50 dans le rush, activité .fit commencée à 08:45:12Z → décalage connu 21659 s.
const creation = Date.parse('2026-12-13T02:43:23Z');
const fitStart = Date.parse('2026-12-13T08:45:12Z');

test('décalage calculé depuis le repère du départ', () => {
  assert.equal(offsetFromMarker(creation, 50, fitStart), 21659);
});

test('heure réelle d’un instant du rush', () => {
  assert.equal(clipTimeToUtc(creation, 50, 21659), fitStart);
});

test('affichage du décalage', () => {
  assert.equal(formatOffset(21659), '+6 h 00 min 59 s');
  assert.equal(formatOffset(-90.5), '−0 h 01 min 30.5 s');
});
