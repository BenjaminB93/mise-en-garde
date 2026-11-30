// Clés de dépôt : gérées par l'organisateur dans son espace, elles permettent à un programme d'importer en son nom (POST /api/ingest).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { API_KEYS_MAX } from '../src/usecases/api-keys.ts';
import { NOW, fixture, setup } from './helpers/api.ts';
import { addUser, sessionCookie } from './helpers/auth.ts';

function prepare() {
  const a = setup();
  const createKey = async (label: string, cookie = a.admin) => a.request('POST', '/api/admin/keys', { cookie, json: { label } });
  const ingest = (name: string, auth: string | null, opts: { force?: boolean; cookie?: string } = {}) => a.request('POST', `/api/ingest${opts.force ? '?force=1' : ''}`, {
    cookie: opts.cookie, body: fixture(name),
    headers: { 'content-type': 'application/xml', 'x-file-name': encodeURIComponent(`${name}.xml`), ...(auth === null ? {} : { authorization: auth }) },
  });
  return { ...a, createKey, ingest };
}

test('clé créée dans l’espace organisateur : montrée une fois, stockée hachée, importe au nom de son organisateur', async () => {
  const a = prepare();
  const created = await a.createKey('  Script   FTP  ');
  assert.equal(created.status, 200, created.text);
  assert.equal(created.headers.get('cache-control'), 'no-store');
  const { key, token } = created.body;
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(key, { id: key.id, label: 'Script FTP', createdAt: NOW, lastUsedAt: null });
  const stored = a.db.prepare('SELECT token_hash AS h FROM api_keys').get() as { h: string };
  assert.notEqual(stored.h, token);
  assert.equal(JSON.stringify((await a.request('GET', '/api/admin/keys', { cookie: a.admin })).body).includes(token), false, 'jamais relue');

  a.advance(60_000);
  const r = await a.ingest('individuel-poules', `Bearer ${token}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.action, 'created');
  // Le fichier rejoint les compétitions de l'organisateur de la clé, comme un import depuis son espace.
  const meets = await a.meets();
  assert.deepEqual(meets.map((m) => m.id), [r.body.meet.id]);
  const keys = (await a.request('GET', '/api/admin/keys', { cookie: a.admin })).body.keys;
  assert.equal(keys[0].lastUsedAt, '2026-12-12T08:01:00.000Z');

  // Mêmes règles que l'import manuel : réimport identique sans effet, fichier plus ancien refusé sauf force=1.
  const again = await a.ingest('individuel-poules', `Bearer ${token}`);
  assert.deepEqual([again.status, again.body.action, again.body.summary.newEvents], [200, 'updated', 0]);
  const older = await a.ingest('base-individuel', `Bearer ${token}`);
  assert.equal(older.status, 409);
  assert.equal(older.body.error, 'older_file');
  assert.equal((await a.ingest('base-individuel', `Bearer ${token}`, { force: true })).status, 200);
});

test('ingest refusé : sans clé, clé inconnue, mal formée ou révoquée, session seule ; clés d’un autre organisateur', async () => {
  const a = prepare();
  const { key, token } = (await a.createKey('Script')).body;

  for (const auth of [null, 'Bearer ', `Bearer ${'A'.repeat(43)}`, `Basic ${token}`, `Bearer ${token}x`, token]) {
    const r = await a.ingest('individuel-poules', auth);
    assert.equal(r.status, 401, String(auth));
    assert.equal(r.body.error, 'unauthorized');
  }
  assert.equal((await a.ingest('individuel-poules', null, { cookie: a.admin })).status, 401, 'la session ne suffit pas');
  assert.equal((await a.ingest('individuel-poules', `Bearer ${token}`)).status, 200);

  // La clé ne donne accès à rien d'autre que l'import.
  assert.equal((await a.request('GET', '/api/admin/meets', { headers: { authorization: `Bearer ${token}` } })).status, 401);

  const other = sessionCookie(a.db, addUser(a.db, 'autre'), NOW);
  assert.deepEqual((await a.request('GET', '/api/admin/keys', { cookie: other })).body, { keys: [] });
  assert.equal((await a.request('DELETE', `/api/admin/keys/${key.id}`, { cookie: other })).status, 404);
  assert.equal((await a.ingest('individuel-poules', `Bearer ${token}`)).status, 200, 'toujours valide');

  const del = await a.request('DELETE', `/api/admin/keys/${key.id}`, { cookie: a.admin });
  assert.equal(del.status, 200, del.text);
  assert.equal((await a.ingest('individuel-poules', `Bearer ${token}`)).status, 401, 'révoquée');
  assert.equal((await a.request('DELETE', `/api/admin/keys/${key.id}`, { cookie: a.admin })).status, 404);
});

test('gestion des clés : session requise, libellé contrôlé, nombre limité', async () => {
  const a = prepare();
  assert.equal((await a.createKey('x', '')).status, 401);
  assert.equal((await a.request('GET', '/api/admin/keys')).status, 401);
  for (const label of ['', '   ', 'x'.repeat(61)]) assert.equal((await a.createKey(label)).status, 400, label);
  assert.equal((await a.request('POST', '/api/admin/keys', { cookie: a.admin, json: { label: 'x', autre: 1 } })).status, 400);
  for (let i = 0; i < API_KEYS_MAX; i++) assert.equal((await a.createKey(`clé ${i}`)).status, 200);
  const over = await a.createKey('de trop');
  assert.deepEqual([over.status, over.body.error], [409, 'too_many_keys']);
});
