// Clés de dépôt et dépôt automatique :
// - Sans en-tête Authorization sur POST /api/ingest : dépôt automatique anonyme (non rattaché à un organisateur tant qu'un Base* n'a pas été chargé).
// - Avec Authorization: Bearer <clé> : import directement rattaché à l'organisateur de la clé.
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
  const adminImport = (name: string, cookie = a.admin) => a.request('POST', '/api/admin/import', {
    cookie, body: fixture(name),
    headers: { 'content-type': 'application/xml', 'x-file-name': encodeURIComponent(`${name}.xml`) },
  });
  return { ...a, createKey, ingest, adminImport };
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

test('ingest : dépôt anonyme sans clé, mais clé invalide ou révoquée refusée ; session ignorée', async () => {
  const a = prepare();
  const { key, token } = (await a.createKey('Script')).body;

  // Une clé fournie mais inconnue, mal formée ou révoquée reste refusée (401).
  for (const auth of ['Bearer ', `Bearer ${'A'.repeat(43)}`, `Basic ${token}`, `Bearer ${token}x`, token]) {
    const r = await a.ingest('individuel-poules', auth);
    assert.equal(r.status, 401, String(auth));
    assert.equal(r.body.error, 'unauthorized');
  }

  // Sans clé mais avec un cookie de session : traité comme dépôt anonyme (la session n'est pas utilisée sur /api/ingest).
  const anonWithCookie = await a.ingest('engarde/resultats-dm15', null, { cookie: a.admin });
  assert.equal(anonWithCookie.status, 200);
  assert.deepEqual(await a.meets(), [], 'la session ne rattache pas un dépôt /api/ingest');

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

test('dépôt automatique sans clé puis prise en main par un organisateur via BaseCompetitionIndividuelle', async () => {
  const a = prepare();
  const other = sessionCookie(a.db, addUser(a.db, 'autre'), NOW);

  // 1. Dépôt automatique sans clé : compétition créée sans propriétaire.
  const auto1 = await a.ingest('engarde/resultats-hm15', null);
  assert.equal(auto1.status, 200, auto1.text);
  assert.equal(auto1.body.action, 'created');
  assert.deepEqual(await a.meets(), [], 'non rattachée tant que le Base* n’est pas chargé');

  // SUPPRIME 2. Un organisateur ne peut pas revendiquer la compétition avec un fichier déroulé.
  //const badClaim = await a.adminImport('engarde/resultats-hm15');
  //assert.equal(badClaim.status, 400);

  // 3. L'organisateur charge le BaseCompetitionIndividuelle correspondant (même ID) : rattachement et conservation des données.
  const claim = await a.adminImport('engarde/inscription-hm15');
  assert.equal(claim.status, 200, claim.text);
  assert.equal(claim.body.action, 'updated');
  assert.equal(claim.body.competition.id, auto1.body.competition.id);
  const meetsAfterClaim = await a.meets();
  assert.equal(meetsAfterClaim.length, 1);
  assert.ok(meetsAfterClaim[0].competitions[0].stats.finishedMatches > 0, 'les résultats déjà reçus sont conservés');

  // 4. Un autre organisateur ne peut pas s'approprier la compétition déjà prise en main.
  const stolen = await a.adminImport('engarde/inscription-hm15', other);
  assert.equal(stolen.status, 403);

  // 5. Les dépôts automatiques suivants sans clé mettent à jour l'épreuve dans l'espace de l'organisateur.
  const auto2 = await a.ingest('engarde/resultats-hm15', null);
  assert.equal(auto2.status, 200, auto2.text);
  assert.equal(auto2.body.action, 'updated');
  assert.equal(auto2.body.competition.id, auto1.body.competition.id);
});

test('BaseCompetitionIndividuelle chargé au préalable : les futurs dépôts automatiques sans clé sont liés à l’organisateur', async () => {
  const a = prepare();

  // 1. L'organisateur charge d'abord son fichier BaseCompetitionIndividuelle.
  const pre = await a.adminImport('engarde/inscription-hm15');
  assert.equal(pre.status, 200, pre.text);
  assert.equal(pre.body.action, 'created');
  assert.equal((await a.meets()).length, 1);

  // 2. Le dépôt automatique sans clé rejoint directement cette épreuve chez l'organisateur.
  const auto = await a.ingest('engarde/resultats-hm15', null);
  assert.equal(auto.status, 200, auto.text);
  assert.equal(auto.body.action, 'updated');
  assert.equal(auto.body.competition.id, pre.body.competition.id);
  const meets = await a.meets();
  assert.equal(meets.length, 1);
  assert.ok(meets[0].competitions[0].stats.finishedMatches > 0);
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
