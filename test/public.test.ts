// Page publique d'une compétition : vue sans licence, clés opaques, suivis de l'appareil anonyme.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, fixture, setup } from './helpers/api.ts';

// Licences et identifiants des fixtures, tels qu'ils apparaissent dans les clés internes.
const SECRETS = (name: string) => [...new TextDecoder().decode(fixture(name)).matchAll(/(?:Licence|LicenceNat|IdOrigine)="([^"]+)"/g)].map((m) => m[1] as string);

test('GET /api/c/:slug : compétition, vue, événements ; aucune licence dans la réponse', async () => {
  const a = setup();
  const c = await a.create('Circuit du club');
  const empty = await a.request('GET', `/api/c/${c.slug}`);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('cache-control'), 'no-store');
  assert.deepEqual(empty.body, {
    competition: { title: 'Circuit du club', kind: null, weapon: null, gender: null, category: null, date: null, closed: false, importedAt: null, label: '' },
    view: null, followed: { participants: [], clubs: [] }, events: [], push: { publicKey: 'cle-publique' },
  });

  for (const name of ['individuel-poules', 'individuel-tableau', 'individuel-fini']) {
    await a.importXml(c.id, name);
    const r = await a.request('GET', `/api/c/${c.slug}`);
    const secrets = SECRETS(name);
    assert.ok(secrets.length >= 9, name);
    for (const s of secrets) assert.ok(!r.text.includes(s), `${s} visible après ${name}`);
    assert.ok(!/lic:|id:\d/.test(r.text), `clé interne visible après ${name}`);
    assert.equal(r.body.competition.kind, 'individuel');
    assert.equal(r.body.competition.weapon, 'E');
    assert.equal(r.body.competition.importedAt, NOW);
    assert.ok(r.body.events.length > 0 && r.body.events.length <= 50);
    for (const e of r.body.events) {
      assert.deepEqual(Object.keys(e).sort(), ['body', 'createdAt', 'participants', 'title', 'type']);
      for (const p of e.participants) assert.match(p, /^[0-9a-f]{16}$/);
    }
    for (const f of r.body.view.fencers) assert.match(f.key, /^[0-9a-f]{16}$/);
    assert.equal(r.body.competition.label, 'Épée hommes seniors');
  }

  // Libellés calculés par le serveur ; fil d'actualité dans l'ordre de dérivation, plus récents d'abord.
  const fini = (await a.request('GET', `/api/c/${c.slug}`)).body;
  assert.deepEqual(fini.view.brackets.map((b: { key: string; title: string }) => [b.key, b.title]).filter((x: string[]) => /A2|B2/.test(x[0] ?? '')),
    [['A-A2', 'Finale'], ['B-B2', 'Places 3-4 – Finale']]);
  assert.equal(fini.events[0].type, 'classement');
  assert.equal(fini.events[0].body, 'Classement final : 1er');

  const equipes = await a.create('Équipes');
  await a.importXml(equipes.id, 'equipes-tableau');
  const r = await a.request('GET', `/api/c/${equipes.slug}`);
  for (const s of SECRETS('equipes-tableau')) assert.ok(!r.text.includes(s), s);
  const teamKeys = new Set(r.body.view.teams.map((t: { key: string }) => t.key));
  for (const f of r.body.view.fencers) assert.ok(teamKeys.has(f.teamKey), 'teamKey opaque, cohérente avec teams');
});

test('clés opaques stables d\'un import à l\'autre, propres à chaque compétition', async () => {
  const a = setup();
  const c = await a.create();
  await a.importXml(c.id, 'individuel-poules');
  const before = (await a.request('GET', `/api/c/${c.slug}`)).body.view;
  await a.importXml(c.id, 'individuel-fini');
  const after = (await a.request('GET', `/api/c/${c.slug}`)).body.view;
  const byName = (v: { fencers: { key: string; lastName: string; firstName: string }[] }) =>
    Object.fromEntries(v.fencers.map((f) => [`${f.lastName} ${f.firstName}`, f.key]));
  assert.deepEqual(byName(after), byName(before));
  assert.deepEqual(after.pools[0].participants, before.pools[0].participants);
  assert.ok(after.finalRanking.length > 0);
  const known = new Set(after.fencers.map((f: { key: string }) => f.key));
  for (const r of after.finalRanking) assert.ok(known.has(r.participant));
  for (const b of after.brackets) for (const m of b.matches) {
    assert.match(m.key, /^[0-9a-f]{16}$/);
    for (const s of m.sides) assert.ok(s.participant === null || known.has(s.participant));
  }

  const other = await a.create('Autre');
  await a.importXml(other.id, 'individuel-poules');
  const otherKeys = (await a.request('GET', `/api/c/${other.slug}`)).body.view.fencers.map((f: { key: string }) => f.key);
  assert.ok(otherKeys.every((k: string) => !known.has(k)), 'sel propre à la compétition');
});

test('PUT /api/c/:slug/follows : remplace les suivis, ignore l\'inconnu, crée l\'appareil', async () => {
  const a = setup();
  const c = await a.create();
  // Avant tout import, rien n'est connu : rien n'est suivi.
  const early = await a.request('PUT', `/api/c/${c.slug}/follows`, { json: { participants: ['0123456789abcdef'], clubs: ['CLUB EXEMPLE'] } });
  assert.deepEqual(early.body, { followed: { participants: [], clubs: [] } });

  await a.importXml(c.id, 'individuel-poules');
  const view = (await a.request('GET', `/api/c/${c.slug}`)).body.view;
  const [k1, k2] = view.fencers.map((f: { key: string }) => f.key);
  const put = await a.request('PUT', `/api/c/${c.slug}/follows`, { json: { participants: [k1, k2, k1, 'inconnue'], clubs: ['CLUB EXEMPLE', 'CLUB FANTÔME'] } });
  assert.equal(put.status, 200);
  const cookie = put.headers.getSetCookie().map((x) => /^(mg_device=[^;]*)/.exec(x)?.[1]).find(Boolean) as string;
  assert.ok(cookie, 'appareil créé');
  assert.deepEqual(new Set(put.body.followed.participants), new Set([k1, k2]));
  assert.deepEqual(put.body.followed.clubs, ['CLUB EXEMPLE']);
  const stored = a.db.prepare('SELECT value FROM follows WHERE kind = \'participant\' ORDER BY value').all().map((r) => (r as { value: string }).value);
  assert.ok(stored.every((v) => v.startsWith('lic:') || v.startsWith('id:')), 'clés internes en base');

  const got = await a.request('GET', `/api/c/${c.slug}`, { cookie });
  assert.deepEqual(new Set(got.body.followed.participants), new Set([k1, k2]));
  assert.deepEqual((await a.request('GET', `/api/c/${c.slug}`)).body.followed, { participants: [], clubs: [] }, 'autre appareil');

  const replaced = await a.request('PUT', `/api/c/${c.slug}/follows`, { cookie, json: { participants: [k2], clubs: [] } });
  assert.deepEqual(replaced.body.followed, { participants: [k2], clubs: [] });
  assert.deepEqual(replaced.headers.getSetCookie(), [], 'même appareil, pas de nouveau cookie');

  const stats = (await a.request('GET', '/api/admin/competitions', { cookie: a.admin })).body.competitions[0].stats;
  assert.equal(stats.followers, 1, 'l\'appareil de la première demande ne suit rien');

  for (const json of [{ participants: 'x' }, { participants: [1] }, { clubs: Array(201).fill('a') }, { participants: Array(150).fill('a'), clubs: Array(51).fill('b') }, { autre: [] }]) {
    assert.equal((await a.request('PUT', `/api/c/${c.slug}/follows`, { cookie, json })).status, 400, JSON.stringify(json));
  }
});

test('slug inconnu : 404 (API et suivis, sans créer d\'appareil) ; page /c/:slug servie sans Referer', async () => {
  const a = setup();
  const unknown = 'A'.repeat(22);
  assert.equal((await a.request('GET', `/api/c/${unknown}`)).status, 404);
  assert.equal((await a.request('GET', '/api/c/court')).status, 404);
  const put = await a.request('PUT', `/api/c/${unknown}/follows`, { json: { participants: [], clubs: [] } });
  assert.equal(put.status, 404);
  assert.deepEqual(put.headers.getSetCookie(), []);
  assert.equal((a.db.prepare('SELECT count(*) AS n FROM devices').get() as { n: number }).n, 0);

  const c = await a.create();
  for (const path of [`/c/${c.slug}`, `/c/${c.slug}/`]) {
    const page = await a.request('GET', path);
    assert.equal(page.status, 200, path);
    assert.match(page.text, /<!doctype html>/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  }
  assert.equal((await a.request('GET', '/')).headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

test('compétition clôturée : closed:true dans la vue publique', async () => {
  const a = setup();
  const c = await a.create();
  await a.request('PATCH', `/api/admin/competitions/${c.id}`, { cookie: a.admin, json: { closed: true } });
  assert.equal((await a.request('GET', `/api/c/${c.slug}`)).body.competition.closed, true);
});
