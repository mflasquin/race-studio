import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rejectReason } from './guard.ts';

test('requêtes de l’interface et des scripts locaux acceptées', () => {
  // Interface servie par Vite (le proxy garde l'hôte et l'origine du navigateur).
  assert.equal(rejectReason({ host: 'localhost:5173', origin: 'http://localhost:5173', secFetchSite: 'same-origin' }), undefined);
  assert.equal(rejectReason({ host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173' }), undefined);
  // Script ou curl : ni Origin ni Sec-Fetch-Site.
  assert.equal(rejectReason({ host: '127.0.0.1:4300' }), undefined);
  assert.equal(rejectReason({ host: '[::1]:4300', origin: 'http://[::1]:5173' }), undefined);
  assert.equal(rejectReason({ host: 'LOCALHOST:4300' }), undefined);
});

test('requêtes venant d’un autre site refusées', () => {
  // Page web quelconque qui appelle 127.0.0.1.
  assert.ok(rejectReason({ host: '127.0.0.1:4300', origin: 'https://exemple.com' }));
  assert.ok(rejectReason({ host: '127.0.0.1:4300', secFetchSite: 'cross-site' }));
  // DNS rebinding : le nom de l'attaquant pointe vers 127.0.0.1.
  assert.ok(rejectReason({ host: 'piege.exemple.com:4300' }));
  assert.ok(rejectReason({ host: 'localhost.exemple.com' }));
  // Page sans origine (iframe isolée, fichier local).
  assert.ok(rejectReason({ host: '127.0.0.1:4300', origin: 'null' }));
  assert.ok(rejectReason({}));
});
