// Espace organisateur : compétitions et import des fichiers XML FIE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveEvents } from '../src/domain/events.ts';
import { parseFieXml } from '../src/domain/fie-xml.ts';
import { decodeXmlBytes } from '../src/domain/text-decoding.ts';
import { addUser, sessionCookie } from './helpers/auth.ts';
import { NOW, SITE, fixture, setup } from './helpers/api.ts';

const keysOf = (name: string) => new Set(deriveEvents(parseFieXml(decodeXmlBytes(fixture(name)))).map((e) => e.key));
const newKeys = (before: string[], after: string) => {
  const seen = new Set(before.flatMap((n) => [...keysOf(n)]));
  return [...keysOf(after)].filter((k) => !seen.has(k)).length;
};

test('créer, lister, renommer, clôturer, rouvrir, supprimer', async () => {
  const a = setup();
  const created = await a.request('POST', '/api/admin/competitions', { cookie: a.admin, json: { title: '  Circuit   régional ' } });
  assert.equal(created.status, 201);
  const c = created.body.competition;
  assert.match(c.slug, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual({ ...c, slug: undefined, id: undefined }, {
    slug: undefined, id: undefined, title: 'Circuit régional', kind: null, importedAt: null, closedAt: null, createdAt: NOW,
    stats: { participants: 0, finishedMatches: 0, events: 0, followers: 0 },
  });
  const salt = a.db.prepare('SELECT salt FROM competitions WHERE id = ?').get(c.id) as { salt: string };
  assert.match(salt.salt, /^[0-9a-f]{64}$/);

  a.advance(1000);
  const second = await a.create('Seconde');
  const list = await a.request('GET', '/api/admin/competitions', { cookie: a.admin });
  assert.deepEqual(list.body.competitions.map((x: { id: number }) => x.id), [second.id, c.id], 'plus récentes d\'abord');

  const renamed = await a.request('PATCH', `/api/admin/competitions/${c.id}`, { cookie: a.admin, json: { title: 'Nouveau titre' } });
  assert.equal(renamed.body.competition.title, 'Nouveau titre');
  const closed = await a.request('PATCH', `/api/admin/competitions/${c.id}`, { cookie: a.admin, json: { closed: true } });
  assert.equal(closed.body.competition.closedAt, new Date(Date.parse(NOW) + 1000).toISOString());
  const reopened = await a.request('PATCH', `/api/admin/competitions/${c.id}`, { cookie: a.admin, json: { closed: false } });
  assert.equal(reopened.body.competition.closedAt, null);

  for (const json of [{ title: '' }, { title: '   ' }, { title: 'x'.repeat(121) }, { title: 3 }, { closed: 'oui' }, { autre: 1 }]) {
    const r = await a.request('PATCH', `/api/admin/competitions/${c.id}`, { cookie: a.admin, json });
    assert.equal(r.status, 400, JSON.stringify(json));
  }
  assert.equal((await a.request('POST', '/api/admin/competitions', { cookie: a.admin, json: {} })).status, 400);

  assert.deepEqual((await a.request('DELETE', `/api/admin/competitions/${c.id}`, { cookie: a.admin })).body, { ok: true });
  assert.equal((await a.request('DELETE', `/api/admin/competitions/${c.id}`, { cookie: a.admin })).status, 404);
  assert.equal((await a.request('GET', '/api/admin/competitions', { cookie: a.admin })).body.competitions.length, 1);
});

test('cycle d\'import : poules → tableau → fini, nouveaux événements seulement, réimport sans effet', async () => {
  const a = setup();
  const c = await a.create();

  const poules = await a.importXml(c.id, 'individuel-poules', { fileName: 'épée hommes.xml' });
  assert.equal(poules.status, 200, poules.text);
  assert.deepEqual(poules.body.summary, {
    kind: 'individuel', title: 'Circuit exemple - Épée hommes seniors', participants: 12, pools: 2, brackets: 0,
    finishedMatches: 0, newEvents: 12, notifiedDevices: 0,
  });
  const imp = a.db.prepare('SELECT file_name AS f, new_events AS n FROM imports').get() as { f: string; n: number };
  assert.deepEqual({ ...imp }, { f: 'épée hommes.xml', n: 12 });

  const again = await a.importXml(c.id, 'individuel-poules');
  assert.equal(again.body.summary.newEvents, 0, 'réimport identique');

  const tableau = await a.importXml(c.id, 'individuel-tableau');
  assert.equal(tableau.status, 200, tableau.text);
  assert.equal(tableau.body.summary.finishedMatches, 38);
  assert.equal(tableau.body.summary.brackets, 4);
  const expectedTableau = newKeys(['individuel-poules'], 'individuel-tableau');
  assert.ok(expectedTableau > 0);
  assert.equal(tableau.body.summary.newEvents, expectedTableau);

  const fini = await a.importXml(c.id, 'individuel-fini');
  assert.equal(fini.body.summary.newEvents, newKeys(['individuel-poules', 'individuel-tableau'], 'individuel-fini'));
  assert.equal((await a.importXml(c.id, 'individuel-fini')).body.summary.newEvents, 0);

  const list = (await a.request('GET', '/api/admin/competitions', { cookie: a.admin })).body.competitions[0];
  assert.equal(list.title, 'Circuit du club', 'titre de l\'organisateur conservé');
  assert.equal(list.kind, 'individuel');
  assert.equal(list.importedAt, NOW);
  const total = (a.db.prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n;
  assert.deepEqual(list.stats, { participants: 12, finishedMatches: 46, events: total, followers: 0 });
});

test('fichier plus ancien : 409 avec les deux comptes, accepté avec force=1', async () => {
  const a = setup();
  const c = await a.create();
  await a.importXml(c.id, 'individuel-tableau');
  const old = await a.importXml(c.id, 'individuel-poules');
  assert.equal(old.status, 409);
  assert.deepEqual(old.body, { error: 'older_file', current: 38, incoming: 0 });
  const forced = await a.importXml(c.id, 'individuel-poules', { force: true });
  assert.equal(forced.status, 200);
  assert.equal(forced.body.summary.finishedMatches, 0);
});

test('fichier sans poule ni tableau (inscriptions) après publication des poules : 409, accepté avec force=1', async () => {
  const a = setup();
  const c = await a.create();
  await a.importXml(c.id, 'individuel-poules');
  const base = await a.importXml(c.id, 'base-individuel');
  assert.equal(base.status, 409);
  assert.deepEqual(base.body, { error: 'older_file', current: 0, incoming: 0 });
  assert.equal((await a.importXml(c.id, 'base-individuel', { force: true })).status, 200);
  assert.equal((await a.importXml(c.id, 'base-individuel')).status, 200, 'inscriptions sur inscriptions');
});

test('import refusé : XML invalide, racine inconnue, type de contenu, compétition clôturée, trop gros', async () => {
  const a = setup();
  const c = await a.create();
  const post = (body: BodyInit, type = 'application/xml', id = c.id) =>
    a.request('POST', `/api/admin/competitions/${id}/import`, { cookie: a.admin, body, headers: { 'content-type': type } });

  const bad = await post('<a><b></a>');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_xml');
  assert.equal(typeof bad.body.message, 'string');
  const root = await post('<?xml version="1.0"?><Autre/>');
  assert.deepEqual([root.status, root.body.error], [400, 'unsupported_format']);
  assert.equal((await post(fixture('individuel-poules'), 'text/plain')).status, 415);
  assert.equal((await post(fixture('individuel-poules'), 'text/xml; charset=utf-8')).status, 200);
  assert.equal((await post(fixture('individuel-poules'), 'application/octet-stream')).status, 200);

  const big = await post(new Uint8Array(8 * 1024 * 1024 + 1));
  assert.deepEqual([big.status, big.body], [413, { error: 'payload_too_large' }]);
  // Un fichier de plus de 64 Ko (limite des corps JSON) passe.
  const padded = new Uint8Array(Buffer.concat([fixture('individuel-poules'), Buffer.from(`<!--${'x'.repeat(100_000)}-->`)]));
  assert.equal((await post(padded)).status, 200);
  // La limite de 64 Ko vaut toujours ailleurs.
  const json = await a.request('POST', '/api/admin/competitions', { cookie: a.admin, body: JSON.stringify({ title: 'x'.repeat(70_000) }), headers: { 'content-type': 'application/json' } });
  assert.equal(json.status, 413);

  await a.request('PATCH', `/api/admin/competitions/${c.id}`, { cookie: a.admin, json: { closed: true } });
  const closed = await post(fixture('individuel-tableau'));
  assert.deepEqual([closed.status, closed.body.error], [409, 'closed']);
  assert.equal((await post(fixture('individuel-poules'), 'application/xml', 9999)).status, 404);
});

test('sans session : 401 ; compétition d\'un autre organisateur : 404', async () => {
  const a = setup();
  const c = await a.create();
  for (const [method, path] of [['GET', '/api/admin/competitions'], ['POST', '/api/admin/competitions'], ['PATCH', `/api/admin/competitions/${c.id}`],
    ['DELETE', `/api/admin/competitions/${c.id}`], ['POST', `/api/admin/competitions/${c.id}/import`]] as const) {
    const r = await a.request(method, path, { json: method === 'GET' || method === 'DELETE' ? undefined : { title: 'x' } });
    assert.deepEqual([r.status, r.body], [401, { error: 'unauthorized' }], `${method} ${path}`);
  }
  const other = sessionCookie(a.db, addUser(a.db, 'autre'), NOW);
  assert.deepEqual((await a.request('GET', '/api/admin/competitions', { cookie: other })).body, { competitions: [] });
  assert.equal((await a.request('PATCH', `/api/admin/competitions/${c.id}`, { cookie: other, json: { title: 'x' } })).status, 404);
  assert.equal((await a.request('DELETE', `/api/admin/competitions/${c.id}`, { cookie: other })).status, 404);
  const imp = await a.request('POST', `/api/admin/competitions/${c.id}/import`, { cookie: other, body: fixture('individuel-poules'), headers: { 'content-type': 'application/xml' } });
  assert.equal(imp.status, 404);
  assert.equal((await a.request('PATCH', '/api/admin/competitions/abc', { cookie: a.admin, json: { title: 'x' } })).status, 404);
});

test('CSRF : écriture depuis une autre origine refusée, import compris', async () => {
  const a = setup();
  const c = await a.create();
  const evil = { origin: 'https://ailleurs.exemple' };
  const create = await a.request('POST', '/api/admin/competitions', { cookie: a.admin, json: { title: 'x' }, headers: evil });
  assert.equal(create.status, 403);
  const imp = await a.request('POST', `/api/admin/competitions/${c.id}/import`, {
    cookie: a.admin, body: fixture('individuel-poules'), headers: { ...evil, 'content-type': 'application/xml' },
  });
  assert.deepEqual([imp.status, imp.body], [403, { error: 'bad_origin' }]);
  const ok = await a.request('POST', `/api/admin/competitions/${c.id}/import`, {
    cookie: a.admin, body: fixture('individuel-poules'), headers: { origin: SITE, 'content-type': 'application/xml' },
  });
  assert.equal(ok.status, 200);
});
