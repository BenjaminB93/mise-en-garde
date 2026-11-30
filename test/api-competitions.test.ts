// Espace organisateur : import sans création préalable, regroupement automatique des épreuves, déplacement, suppression.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveEvents } from '../src/domain/events.ts';
import { parseFieXml } from '../src/domain/fie-xml.ts';
import { decodeXmlBytes } from '../src/domain/text-decoding.ts';
import { addUser, sessionCookie } from './helpers/auth.ts';
import { FCM, NOW, SITE, fixture, setup } from './helpers/api.ts';

const keysOf = (name: string) => new Set(deriveEvents(parseFieXml(decodeXmlBytes(fixture(name)))).map((e) => e.key));
const newKeys = (before: string[], after: string) => {
  const seen = new Set(before.flatMap((n) => [...keysOf(n)]));
  return [...keysOf(after)].filter((k) => !seen.has(k)).length;
};

// Variante d'une fixture UTF-8 : premières occurrences remplacées (attributs de la racine).
const variant = (name: string, replacements: [string, string][]) => {
  let text = new TextDecoder().decode(fixture(name));
  for (const [from, to] of replacements) {
    assert.ok(text.includes(from), from);
    text = text.replace(from, to);
  }
  return new TextEncoder().encode(text);
};

type App = ReturnType<typeof setup>;
const postBytes = (a: App, body: BodyInit, opts: { type?: string; force?: boolean; cookie?: string; headers?: Record<string, string> } = {}) =>
  a.request('POST', `/api/admin/import${opts.force ? '?force=1' : ''}`, {
    cookie: opts.cookie ?? a.admin, body, headers: { 'content-type': opts.type ?? 'application/xml', ...opts.headers },
  });
const count = (a: App, sql: string, ...params: (string | number)[]) => (a.db.prepare(sql).get(...params) as { n: number }).n;

test('cycle d\'import : création, mises à jour, nouveaux événements seulement, réimport sans effet', async () => {
  const a = setup();
  const poules = await a.imported('individuel-poules', { fileName: 'épée hommes.xml' });
  assert.equal(poules.action, 'created');
  assert.equal(poules.competition.title, 'Épée hommes seniors');
  assert.equal(poules.meet.title, 'Circuit exemple');
  assert.match(poules.meet.slug, /^[A-Za-z0-9_-]{22}$/);
  assert.match(poules.competition.slug, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(poules.meet.slug, poules.competition.slug);
  assert.deepEqual(poules.summary, {
    kind: 'individuel', title: 'Circuit exemple - Épée hommes seniors', participants: 12, pools: 2, brackets: 0,
    finishedMatches: 0, newEvents: 14, notifiedDevices: 0,  // 12 poule + 2 arbitre
  });
  const imp = a.db.prepare('SELECT file_name AS f, new_events AS n FROM imports').get() as { f: string; n: number };
  assert.deepEqual({ ...imp }, { f: 'épée hommes.xml', n: 14 });

  const again = await a.imported('individuel-poules');
  assert.deepEqual([again.action, again.summary.newEvents, again.competition.id, again.meet.id], ['updated', 0, poules.competition.id, poules.meet.id]);

  const tableau = await a.imported('individuel-tableau');
  assert.equal(tableau.summary.finishedMatches, 38);
  assert.equal(tableau.summary.newEvents, newKeys(['individuel-poules'], 'individuel-tableau'));
  const fini = await a.imported('individuel-fini');
  assert.equal(fini.summary.newEvents, newKeys(['individuel-poules', 'individuel-tableau'], 'individuel-fini'));
  assert.equal((await a.imported('individuel-fini')).summary.newEvents, 0);

  const meets = await a.meets();
  assert.equal(meets.length, 1);
  const total = count(a, 'SELECT count(*) AS n FROM events');
  assert.deepEqual(meets[0], {
    id: poules.meet.id, slug: poules.meet.slug, title: 'Circuit exemple', organizer: null, place: null, startDate: '2026-12-06',
    createdAt: NOW, followers: 0,
    competitions: [{
      id: poules.competition.id, slug: poules.competition.slug, title: 'Épée hommes seniors', fileTitle: 'Circuit exemple - Épée hommes seniors', kind: 'individuel',
      date: '2026-12-06', importedAt: NOW, closedAt: null, placedManually: false,
      stats: { participants: 12, finishedMatches: 46, events: total },
    }],
    announcements: [],
  });
});

test('Engarde : inscription puis résultats = même épreuve ; autre épreuve du même organisateur = même compétition', async () => {
  const a = setup();
  const inscription = await a.imported('engarde/inscription-hm15');
  assert.equal(inscription.action, 'created');
  let [meet] = await a.meets();
  assert.deepEqual([meet.title, meet.organizer, meet.place, meet.startDate], ['Circuit exemple', null, null, '2026-01-18']);

  const hommes = await a.imported('engarde/resultats-hm15');
  assert.deepEqual([hommes.action, hommes.competition.id, hommes.meet.id], ['updated', inscription.competition.id, inscription.meet.id]);
  [meet] = await a.meets();
  assert.deepEqual([meet.organizer, meet.place], ['Club Organisateur Epee', 'Gymnase Exemple'], 'organisateur et lieu repris du fichier');

  const dames = await a.imported('engarde/resultats-dm15');
  assert.equal(dames.action, 'created');
  assert.equal(dames.meet.id, inscription.meet.id);
  const meets = await a.meets();
  assert.equal(meets.length, 1);
  assert.deepEqual(meets[0].competitions.map((c: { title: string; fileTitle: string }) => [c.title, c.fileTitle]),
    [['Épée dames M15', 'Circuit exemple M15 Dames'], ['Épée hommes M15', 'Circuit exemple M15 Hommes']]);
});

test('Engarde dans l\'autre ordre : l\'inscription isolée rejoint la compétition au résultat, son lien reste valide', async () => {
  const a = setup();
  const dames = await a.imported('engarde/resultats-dm15');
  const inscription = await a.imported('engarde/inscription-hm15');
  assert.notEqual(inscription.meet.id, dames.meet.id, 'sans organisateur, pas de regroupement avec une compétition qui en a un');

  // Un appareil suit un arbitre depuis le lien de la compétition de l'inscription.
  const view = (await a.request('GET', `/api/c/${inscription.meet.slug}`)).body;
  const referee = view.competitions[0].view.referees[0].key;
  const put = await a.request('PUT', `/api/c/${inscription.meet.slug}/follows`, { json: { referees: [referee] } });
  const cookie = put.headers.getSetCookie()[0]?.split(';')[0] as string;
  assert.deepEqual(put.body.followed.referees, [referee]);

  const hommes = await a.imported('engarde/resultats-hm15');
  assert.deepEqual([hommes.action, hommes.competition.id, hommes.meet.id], ['updated', inscription.competition.id, dames.meet.id]);
  assert.equal((await a.meets()).length, 1, 'compétition de l\'inscription absorbée');
  const old = await a.request('GET', `/api/c/${inscription.meet.slug}`, { cookie });
  assert.equal(old.status, 200, 'ancien lien = alias');
  assert.equal(old.body.meet.slug, dames.meet.slug);
  assert.equal(old.body.competitions.length, 2);
  // Clés publiques au niveau de la compétition d'accueil : l'arbitre suivi a une nouvelle clé publique, le suivi est conservé.
  assert.equal(old.body.followed.referees.length, 1);
});

test('épreuve qui quitte une compétition gardant d\'autres épreuves : ses suivis la suivent (import, déplacement manuel)', async () => {
  const a = setup();
  // Deux inscriptions sans organisateur, même titre et même date : même compétition.
  const latin1 = (name: string, from: string, to: string) => new Uint8Array(Buffer.from(Buffer.from(fixture(name)).toString('latin1').replace(from, to), 'latin1'));
  const m13 = await postBytes(a, latin1('engarde/inscription-hm15', 'Categorie="M15"', 'Categorie="M13"'));
  assert.equal(m13.status, 200, m13.text);
  const m15 = await a.imported('engarde/inscription-hm15');
  assert.equal(m15.meet.id, m13.body.meet.id);

  // Un appareil abonné suit, depuis le lien de l'épreuve M15, un tireur présent dans les poules des résultats.
  const results = parseFieXml(decodeXmlBytes(fixture('engarde/resultats-hm15')));
  const inPools = new Set(results.pools.flatMap((pool) => pool.participants));
  const pooled = new Set(results.fencers.filter((f) => inPools.has(f.key)).map((f) => `${f.lastName} ${f.firstName}`));
  const view = (await a.request('GET', `/api/e/${m15.competition.slug}`)).body.competitions[0].view;
  const fencer = view.fencers.find((f: { lastName: string; firstName: string }) => pooled.has(`${f.lastName} ${f.firstName}`));
  assert.ok(fencer);
  const cookie = await a.newDevice(FCM('suiveur'));
  const put = await a.request('PUT', `/api/e/${m15.competition.slug}/follows`, { cookie, json: { participants: [fencer.key] } });
  assert.equal(put.body.followed.participants.length, 1);

  // Résultats avec organisateur : l'épreuve part dans une nouvelle compétition, la M13 reste.
  const hommes = await a.imported('engarde/resultats-hm15');
  assert.notEqual(hommes.meet.id, m13.body.meet.id);
  assert.equal(hommes.summary.notifiedDevices, 1, 'suiveur notifié dans la compétition d\'accueil');
  await a.settle();
  assert.ok(a.push.sent.some((x) => x.endpoint === FCM('suiveur')));
  const after = (await a.request('GET', `/api/e/${m15.competition.slug}`, { cookie })).body;
  assert.equal(after.followed.participants.length, 1, 'suivi visible après le déplacement');
  assert.equal(count(a, 'SELECT count(*) AS n FROM follows WHERE meet_id = ?', m13.body.meet.id), 1, 'resté aussi dans l\'ancienne compétition');

  // Déplacement manuel de la M15 vers une nouvelle compétition alors que la D M15 reste : le suivi suit encore.
  const dames = await a.imported('engarde/resultats-dm15');
  assert.equal(dames.meet.id, hommes.meet.id);
  const moved = await a.request('PATCH', `/api/admin/competitions/${hommes.competition.id}`, { cookie: a.admin, json: { meetId: 'new' } });
  assert.equal(moved.status, 200, moved.text);
  const alone = (await a.request('GET', `/api/e/${m15.competition.slug}`, { cookie })).body;
  assert.notEqual(alone.meet.slug, after.meet.slug);
  assert.equal(alone.followed.participants.length, 1);
});

test('renommer une compétition sans organisateur ne l\'empêche pas d\'accueillir les inscriptions suivantes', async () => {
  const a = setup();
  const m15 = await a.imported('engarde/inscription-hm15');
  const renamed = await a.request('PATCH', `/api/admin/meets/${m15.meet.id}`, { cookie: a.admin, json: { title: 'Nom choisi' } });
  assert.equal(renamed.status, 200, renamed.text);
  const m13 = await postBytes(a, new Uint8Array(Buffer.from(Buffer.from(fixture('engarde/inscription-hm15')).toString('latin1')
    .replace('Categorie="M15"', 'Categorie="M13"'), 'latin1')));
  assert.equal(m13.body.meet.id, m15.meet.id);
});

test('fenêtre de 5 jours, organisateur normalisé', async () => {
  const a = setup();
  const first = await a.imported('plusieurs-tours');
  const sameOrg = (id: string, date: string, org = 'CLUB  organisateur  fleuret.') =>
    variant('plusieurs-tours', [['ID="900004"', `ID="${id}"`], ['Date="12.12.2026"', `Date="${date}"`], ['Organisateur="Club Organisateur Fleuret"', `Organisateur="${org}"`]]);
  const minus5 = await postBytes(a, sameOrg('1', '07.12.2026'));
  assert.equal(minus5.body.meet.id, first.meet.id, '-5 jours, organisateur écrit autrement');
  const plus5 = await postBytes(a, sameOrg('2', '17.12.2026'));
  assert.notEqual(plus5.body.meet.id, first.meet.id, '+5 jours du 12 mais 10 jours du 7 : nouvelle compétition');
  const plus6 = await postBytes(a, sameOrg('3', '23.12.2026'));
  assert.notEqual(plus6.body.meet.id, plus5.body.meet.id, '+6 jours : nouvelle compétition');
  const other = await postBytes(a, sameOrg('4', '12.12.2026', 'Autre organisateur'));
  assert.notEqual(other.body.meet.id, first.meet.id, 'autre organisateur');
  const meets = await a.meets();
  assert.equal(meets.find((m: { id: number }) => m.id === first.meet.id).startDate, '2026-12-07', 'date de début = plus ancienne épreuve');
  assert.deepEqual(meets.map((m: { startDate: string }) => m.startDate), ['2026-12-23', '2026-12-17', '2026-12-12', '2026-12-07'], 'plus récentes d\'abord');
  // Réimport de chaque épreuve : aucune ne change de compétition (toutes ses dates tiennent dans la fenêtre).
  for (const [id, date] of [['1', '07.12.2026'], ['2', '17.12.2026']] as const) {
    const again = await postBytes(a, sameOrg(id, date));
    assert.equal(again.body.meet.id, id === '1' ? first.meet.id : plus5.body.meet.id, 'réimport ' + id);
  }
  assert.equal((await a.imported('plusieurs-tours')).meet.id, first.meet.id);
});

test('déplacement manuel : placedManually, plus jamais déplacée ; regroupement vidé absorbé (alias, suivis)', async () => {
  const a = setup();
  const hommes = await a.imported('engarde/resultats-hm15');
  const dames = await a.imported('engarde/resultats-dm15');
  assert.equal(hommes.meet.id, dames.meet.id);

  const moved = await a.request('PATCH', `/api/admin/competitions/${dames.competition.id}`, { cookie: a.admin, json: { meetId: 'new' } });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.body.competition.placedManually, true);
  let meets = await a.meets();
  assert.equal(meets.length, 2);
  const alone = meets.find((m: { id: number }) => m.id !== hommes.meet.id);
  assert.deepEqual([alone.title, alone.organizer, alone.startDate], ['Circuit exemple', 'Club Organisateur Epee', '2026-01-18']);

  const again = await a.imported('engarde/resultats-dm15', { force: true });
  assert.equal(again.meet.id, alone.id, 'réimport : reste où l\'organisateur l\'a mise');

  // Un appareil suit une tireuse depuis le lien de l'épreuve seule, puis l'épreuve revient : son regroupement est absorbé.
  const view = (await a.request('GET', `/api/e/${dames.competition.slug}`)).body;
  const fencer = view.competitions[0].view.fencers[0].key;
  const put = await a.request('PUT', `/api/c/${alone.slug}/follows`, { json: { participants: [fencer] } });
  const cookie = put.headers.getSetCookie()[0]?.split(';')[0] as string;
  const back = await a.request('PATCH', `/api/admin/competitions/${dames.competition.id}`, { cookie: a.admin, json: { meetId: hommes.meet.id } });
  assert.equal(back.status, 200);
  meets = await a.meets();
  assert.equal(meets.length, 1);
  const alias = await a.request('GET', `/api/c/${alone.slug}`, { cookie });
  assert.equal(alias.body.meet.slug, hommes.meet.slug);
  assert.equal(alias.body.followed.participants.length, 1, 'suivi repris par la compétition d\'accueil');
  assert.equal(count(a, 'SELECT count(*) AS n FROM meet_aliases WHERE meet_id = ?', hommes.meet.id), 1);

  for (const json of [{ meetId: 0 }, { meetId: 'autre' }, { meetId: 1.5 }, { closed: 'oui' }, { title: 'x' }]) {
    assert.equal((await a.request('PATCH', `/api/admin/competitions/${dames.competition.id}`, { cookie: a.admin, json })).status, 400, JSON.stringify(json));
  }
  assert.equal((await a.request('PATCH', `/api/admin/competitions/${dames.competition.id}`, { cookie: a.admin, json: { meetId: 9999 } })).status, 404);
});

test('renommer, clôturer, rouvrir, supprimer une épreuve (compétition vidée supprimée) ou une compétition entière', async () => {
  const a = setup();
  const hommes = await a.imported('engarde/resultats-hm15');
  const dames = await a.imported('engarde/resultats-dm15');
  const meetId = hommes.meet.id;

  const renamed = await a.request('PATCH', `/api/admin/meets/${meetId}`, { cookie: a.admin, json: { title: '  Circuit   régional ' } });
  assert.equal(renamed.body.meet.title, 'Circuit régional');
  assert.equal(renamed.body.meet.competitions.length, 2);
  for (const json of [{ title: '' }, { title: '   ' }, { title: 'x'.repeat(121) }, { title: 3 }, { autre: 1 }]) {
    assert.equal((await a.request('PATCH', `/api/admin/meets/${meetId}`, { cookie: a.admin, json })).status, 400, JSON.stringify(json));
  }

  a.advance(1000);
  const closed = await a.request('PATCH', `/api/admin/competitions/${dames.competition.id}`, { cookie: a.admin, json: { closed: true } });
  assert.equal(closed.body.competition.closedAt, new Date(Date.parse(NOW) + 1000).toISOString());
  const refused = await a.importXml('engarde/resultats-dm15');
  assert.deepEqual([refused.status, refused.body], [409, { error: 'closed', competitionId: dames.competition.id }]);
  const reopened = await a.request('PATCH', `/api/admin/competitions/${dames.competition.id}`, { cookie: a.admin, json: { closed: false } });
  assert.equal(reopened.body.competition.closedAt, null);

  assert.deepEqual((await a.request('DELETE', `/api/admin/competitions/${dames.competition.id}`, { cookie: a.admin })).body, { ok: true });
  assert.equal((await a.request('DELETE', `/api/admin/competitions/${dames.competition.id}`, { cookie: a.admin })).status, 404);
  assert.equal((await a.meets())[0].competitions.length, 1);
  assert.deepEqual((await a.request('DELETE', `/api/admin/competitions/${hommes.competition.id}`, { cookie: a.admin })).body, { ok: true });
  assert.deepEqual(await a.meets(), [], 'compétition vidée par suppression : supprimée');
  assert.equal((await a.request('GET', `/api/c/${hommes.meet.slug}`)).status, 404);

  const again = await a.imported('engarde/resultats-hm15');
  await a.imported('engarde/resultats-dm15');
  assert.deepEqual((await a.request('DELETE', `/api/admin/meets/${again.meet.id}`, { cookie: a.admin })).body, { ok: true });
  assert.equal(count(a, 'SELECT count(*) AS n FROM competitions'), 0);
  assert.equal(count(a, 'SELECT count(*) AS n FROM events'), 0);
  assert.equal((await a.request('DELETE', `/api/admin/meets/${again.meet.id}`, { cookie: a.admin })).status, 404);
});

test('BellePoule, capture par capture : nombre exact de nouveaux événements par type', async () => {
  const a = setup();
  const expected: Record<string, Record<string, number>> = {
    '01-appel': {},
    '02-presents': {},
    '03-poules-arbitre-piste-heure': { poule: 7, arbitre: 1 },
    '04-poules-en-cours': { 'poule-terminee': 3 },
    '05-poules-finies-avant-classement': { 'poule-terminee': 4 },
    '06-poules-finies-avec-classement': { 'classement-poules': 7 },
    '07-tableau': {},
    '08-tableau-pistes-arbitres-heure': { match: 3, arbitre: 1 },
    '09-tableau-tour-suivant': { resultat: 3, match: 2, arbitre: 1 },
    '10-tableau-fini-avant-classement': { resultat: 3 },
    '11-tableau-fini-avec-classement': {},
    '12-competition-finie': { classement: 7 },
  };
  let competitionId: number | null = null;
  for (const [name, types] of Object.entries(expected)) {
    const before = a.db.prepare('SELECT key FROM events').all().map((r) => (r as { key: string }).key);
    const r = await a.imported(`bellepoule/${name}.cotcot`);
    competitionId ??= r.competition.id;
    assert.equal(r.competition.id, competitionId, name);
    const fresh: Record<string, number> = {};
    for (const e of a.db.prepare('SELECT key, type FROM events').all() as { key: string; type: string }[]) {
      if (!before.includes(e.key)) fresh[e.type] = (fresh[e.type] ?? 0) + 1;
    }
    assert.deepEqual(fresh, types, name);
    assert.equal(r.summary.newEvents, Object.values(types).reduce((x, y) => x + y, 0), name);
  }
  const [meet] = await a.meets();
  assert.deepEqual([meet.title, meet.organizer, meet.competitions.length], ['Championnat départemental exemple', 'Club Organisateur Épée', 1]);
  const texts = (a.db.prepare('SELECT body FROM events').all() as { body: string }[]).map((e) => e.body).join('\n');
  assert.ok(!/qualifi|élimin/i.test(texts), 'ni qualifié ni éliminé');
});

test('fichier plus ancien : 409 avec les deux comptes et l\'épreuve, accepté avec force=1', async () => {
  const a = setup();
  const first = await a.imported('individuel-tableau');
  const old = await a.importXml('individuel-poules');
  assert.deepEqual([old.status, old.body], [409, { error: 'older_file', current: 38, incoming: 0, competitionId: first.competition.id }]);
  const forced = await a.imported('individuel-poules', { force: true });
  assert.equal(forced.summary.finishedMatches, 0);
  const base = await a.importXml('base-individuel');
  assert.deepEqual([base.status, base.body.error], [409, 'older_file'], 'inscriptions après publication des poules');
  assert.equal((await a.importXml('base-individuel', { force: true })).status, 200);
});

test('import refusé : XML invalide, racine inconnue, type de contenu, trop gros ; .cotcot et types acceptés', async () => {
  const a = setup();
  const bad = await postBytes(a, '<a><b></a>');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_xml');
  assert.equal(typeof bad.body.message, 'string');
  const root = await postBytes(a, '<?xml version="1.0"?><Autre/>');
  assert.deepEqual([root.status, root.body.error], [400, 'unsupported_format']);
  assert.equal((await postBytes(a, fixture('individuel-poules'), { type: 'text/plain' })).status, 415);
  assert.equal((await postBytes(a, fixture('individuel-poules'), { type: 'text/xml; charset=utf-8' })).status, 200);
  assert.equal((await postBytes(a, fixture('bellepoule/03-poules-arbitre-piste-heure.cotcot'), { type: 'application/octet-stream' })).status, 200);

  const big = await postBytes(a, new Uint8Array(8 * 1024 * 1024 + 1));
  assert.deepEqual([big.status, big.body], [413, { error: 'payload_too_large' }]);
  const padded = new Uint8Array(Buffer.concat([fixture('individuel-poules'), Buffer.from(`<!--${'x'.repeat(100_000)}-->`)]));
  assert.equal((await postBytes(a, padded)).status, 200, 'au-delà de la limite des corps JSON');
  const json = await a.request('PATCH', '/api/admin/meets/1', { cookie: a.admin, body: JSON.stringify({ title: 'x'.repeat(70_000) }), headers: { 'content-type': 'application/json' } });
  assert.equal(json.status, 413);
  assert.equal((await a.request('POST', '/api/admin/competitions', { cookie: a.admin, json: { title: 'x' } })).status, 404, 'création manuelle supprimée');
});

test('sans session : 401 ; données d\'un autre organisateur : 404 et épreuves distinctes', async () => {
  const a = setup();
  const r = await a.imported('engarde/resultats-hm15');
  for (const [method, path] of [['GET', '/api/admin/meets'], ['PATCH', `/api/admin/meets/${r.meet.id}`], ['DELETE', `/api/admin/meets/${r.meet.id}`],
    ['PATCH', `/api/admin/competitions/${r.competition.id}`], ['DELETE', `/api/admin/competitions/${r.competition.id}`], ['POST', '/api/admin/import']] as const) {
    const res = await a.request(method, path, { json: method === 'GET' || method === 'DELETE' ? undefined : { title: 'x' } });
    assert.deepEqual([res.status, res.body], [401, { error: 'unauthorized' }], `${method} ${path}`);
  }
  const other = sessionCookie(a.db, addUser(a.db, 'autre'), NOW);
  assert.deepEqual((await a.request('GET', '/api/admin/meets', { cookie: other })).body, { meets: [] });
  assert.equal((await a.request('PATCH', `/api/admin/meets/${r.meet.id}`, { cookie: other, json: { title: 'x' } })).status, 404);
  assert.equal((await a.request('DELETE', `/api/admin/meets/${r.meet.id}`, { cookie: other })).status, 404);
  assert.equal((await a.request('PATCH', `/api/admin/competitions/${r.competition.id}`, { cookie: other, json: { closed: true } })).status, 404);
  assert.equal((await a.request('DELETE', `/api/admin/competitions/${r.competition.id}`, { cookie: other })).status, 404);
  const mine = await a.imported('engarde/resultats-dm15');
  assert.equal((await a.request('PATCH', `/api/admin/competitions/${r.competition.id}`, { cookie: other, json: { meetId: mine.meet.id } })).status, 404);
  const theirs = await a.importXml('engarde/resultats-hm15', { cookie: other });
  assert.equal(theirs.body.action, 'created', 'même fichier, autre organisateur : son épreuve à lui');
  assert.notEqual(theirs.body.meet.id, r.meet.id);
  assert.equal((await a.request('PATCH', '/api/admin/competitions/abc', { cookie: a.admin, json: { closed: true } })).status, 404);
});

test('CSRF : écriture depuis une autre origine refusée, import compris', async () => {
  const a = setup();
  const r = await a.imported('individuel-poules');
  const evil = { origin: 'https://ailleurs.exemple' };
  const patch = await a.request('PATCH', `/api/admin/meets/${r.meet.id}`, { cookie: a.admin, json: { title: 'x' }, headers: evil });
  assert.equal(patch.status, 403);
  const imp = await postBytes(a, fixture('individuel-poules'), { headers: evil });
  assert.deepEqual([imp.status, imp.body], [403, { error: 'bad_origin' }]);
  assert.equal((await postBytes(a, fixture('individuel-poules'), { headers: { origin: SITE } })).status, 200);
});
