import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { createApp, MAX_BODY_BYTES, SECURITY_HEADERS } from '../src/http/app.ts';

test('GET /api/health répond ok', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const res = await createApp({ db }).request('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test('route API inconnue → 404 JSON', async () => {
  const res = await createApp({ db: openDb(':memory:') }).request('/api/nope');
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: 'not_found' });
});

test('en-têtes de sécurité sur les pages, les fichiers, l\'API et les erreurs', async () => {
  const app = createApp({ db: openDb(':memory:') });
  for (const path of ['/', '/app/main.js', '/api/health', '/api/nope']) {
    const res = await app.request(path);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(res.headers.get(name), value, `${name} sur ${path}`);
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin', path);
  }
});

test('la page d\'accueil est servie', async () => {
  const res = await createApp({ db: openDb(':memory:') }).request('/');
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<!doctype html>/);
});

test('écriture depuis une autre origine refusée ; en production, seule SITE_URL passe', async () => {
  const post = (origin: string) => ({ method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' });
  const dev = createApp({ db: openDb(':memory:') });
  assert.equal((await dev.request('http://localhost/api/x', post('https://ailleurs.exemple'))).status, 403);
  assert.equal((await dev.request('http://localhost/api/x', post('http://localhost'))).status, 404);

  const prod = createApp({ db: openDb(':memory:'), siteUrl: 'https://paris.exemple.fr', production: true });
  assert.equal((await prod.request('https://paris.exemple.fr/api/x', post('https://paris.exemple.fr'))).status, 404);
  assert.equal((await prod.request('http://interne:3000/api/x', post('http://interne:3000'))).status, 403);
});

test('corps trop gros → 413', async () => {
  const res = await createApp({ db: openDb(':memory:') }).request('/api/x', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(MAX_BODY_BYTES + 1),
  });
  assert.equal(res.status, 413);
});
