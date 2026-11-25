// Pages publiques d'une compétition (/c) et d'une épreuve (/e) : vue sans licence, clés opaques communes, suivis restreints à la page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, fixture, setup } from './helpers/api.ts';

// Licences, identifiants d'origine et dates de naissance des fixtures (latin1 : valeurs ASCII, quel que soit l'encodage).
const SECRETS = (name: string) => [...Buffer.from(fixture(name)).toString('latin1')
  .matchAll(/(?:Licence|LicenceNat|IdOrigine|DateNaissance)="([^"]+)"/g)].map((m) => m[1] as string);
const leaks = (text: string, secrets: string[]) => secrets.filter((s) => new RegExp(`(?<![0-9A-Za-z])${s.replace(/\./g, '\\.')}(?![0-9A-Za-z])`).test(text));
const HEX = /^[0-9a-f]{16}$/;

type Ref = { key: string; lastName: string; firstName: string };

async function engarde() {
  const a = setup();
  const hommes = await a.imported('engarde/resultats-hm15');
  a.advance(60_000);
  const dames = await a.imported('engarde/resultats-dm15');
  return { ...a, hommes, dames };
}

test('GET /api/c/:slug : compétition, épreuves, événements ; aucune licence ni date de naissance', async () => {
  const a = await engarde();
  const r = await a.request('GET', `/api/c/${a.hommes.meet.slug}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const secrets = [...SECRETS('engarde/resultats-hm15'), ...SECRETS('engarde/resultats-dm15')];
  assert.ok(secrets.length > 20);
  assert.deepEqual(leaks(r.text, secrets), []);
  assert.ok(!/(?:lic|arb|arbid|id):/.test(r.text), 'clé interne visible');

  const body = r.body;
  assert.equal(body.scope, 'meet');
  assert.deepEqual(body.meet, { slug: a.hommes.meet.slug, title: 'Circuit exemple', organizer: 'Club Organisateur Epee', place: 'Gymnase Exemple', startDate: '2026-01-18' });
  assert.deepEqual(body.competitions.map((c: { slug: string; title: string; label: string; closed: boolean; importedAt: string }) => [c.slug, c.title, c.label, c.closed, c.importedAt]),
    [[a.dames.competition.slug, 'Épée dames M15', 'Épée dames M15', false, '2026-12-12T08:01:00.000Z'], [a.hommes.competition.slug, 'Épée hommes M15', 'Épée hommes M15', false, NOW]]);
  assert.deepEqual(body.followed, { participants: [], clubs: [], referees: [] });
  assert.deepEqual(body.push, { publicKey: 'cle-publique' });
  const titles = body.events.map((e: { competition: { title: string } }) => e.competition.title);
  const countOf = (id: number) => (a.db.prepare('SELECT count(*) AS n FROM events WHERE competition_id = ?').get(id) as { n: number }).n;
  const [damesEvents, hommesEvents] = [countOf(a.dames.competition.id), countOf(a.hommes.competition.id)];
  assert.ok(damesEvents < 50 && hommesEvents > 50);
  // Les 50 plus récents de chaque épreuve : le filtre par épreuve de la page reste complet.
  assert.deepEqual(titles, [...Array(damesEvents).fill('Épée dames M15'), ...Array(50).fill('Épée hommes M15')], 'dernier import en tête du fil');
  for (const e of body.events) {
    assert.deepEqual(Object.keys(e).sort(), ['body', 'competition', 'createdAt', 'participants', 'title', 'type']);
    for (const p of e.participants) assert.match(p, HEX);
  }

  // Vue enrichie : arbitres, affectations, classements de tour ; clés publiques communes à toute la compétition.
  const [dames, hommes] = body.competitions.map((c: { view: any }) => c.view);
  for (const v of [dames, hommes]) {
    for (const ref of v.referees) assert.deepEqual(Object.keys(ref).sort(), ['club', 'firstName', 'key', 'lastName', 'nation']);
    for (const p of v.pools) for (const x of p.referees) assert.deepEqual(Object.keys(x).sort(), ['referee', 'role', 'roleText']);
    assert.ok(v.roundRankings.length >= 1 && v.roundRankings[0].rows.length > 0);
    for (const row of v.roundRankings[0].rows) assert.match(row.participant, HEX);
  }
  const keyOf = (v: { referees: Ref[] }) => new Map(v.referees.map((x) => [`${x.lastName} ${x.firstName}`, x.key]));
  const [kd, kh] = [keyOf(dames), keyOf(hommes)];
  const shared = [...kd.keys()].filter((n) => kh.has(n));
  assert.ok(shared.length > 0, 'au moins un arbitre dans les deux épreuves');
  for (const n of shared) assert.equal(kd.get(n), kh.get(n), n);
  const assigned = hommes.pools.flatMap((p: { referees: { referee: string; role: string | null; roleText: string | null }[] }) => p.referees);
  assert.ok(assigned.length > 0);
  for (const x of assigned) assert.ok(hommes.referees.some((r: Ref) => r.key === x.referee));
  assert.ok(assigned.some((x: { role: string; roleText: string }) => x.role === 'A' && x.roleText === 'deuxième arbitre'));
});

test('GET /api/e/:slug : une seule épreuve, ses événements, même compétition', async () => {
  const a = await engarde();
  const r = await a.request('GET', `/api/e/${a.hommes.competition.slug}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.body.scope, 'competition');
  assert.equal(r.body.meet.slug, a.hommes.meet.slug);
  assert.deepEqual(r.body.competitions.map((c: { slug: string }) => c.slug), [a.hommes.competition.slug]);
  assert.ok(r.body.events.length > 0);
  for (const e of r.body.events) assert.deepEqual(e.competition, { slug: a.hommes.competition.slug, title: 'Épée hommes M15' });
  assert.deepEqual(leaks(r.text, SECRETS('engarde/resultats-hm15')), []);
  const meetView = (await a.request('GET', `/api/c/${a.hommes.meet.slug}`)).body;
  assert.deepEqual(r.body.competitions[0].view.fencers, meetView.competitions[1].view.fencers, 'mêmes clés publiques sur /c et /e');
});

test('plusieurs tours : classement par tour, affectations P/A/V avec leur libellé', async () => {
  const a = setup();
  const r = await a.imported('plusieurs-tours');
  const view = (await a.request('GET', `/api/e/${r.competition.slug}`)).body.competitions[0].view;
  assert.deepEqual(view.roundRankings.map((x: { round: number }) => x.round), [1, 2]);
  const roles = [...view.pools, ...view.brackets.flatMap((b: { matches: unknown[] }) => b.matches)]
    .flatMap((x: { referees: { role: string | null; roleText: string | null }[] }) => x.referees).map((x) => [x.role, x.roleText]);
  assert.deepEqual(new Set(roles.map((x) => JSON.stringify(x))), new Set([['P', null], ['A', 'deuxième arbitre'], ['V', 'arbitre vidéo']].map((x) => JSON.stringify(x))));
  // Libellés et règles du domaine exposés : titre de poule, poule terminée, tour terminé ; ni résultat de tour ni statut.
  assert.deepEqual(view.pools.map((p: { title: string }) => p.title).slice(0, 1), ['Tour 1, poule 1']);
  assert.ok(view.pools.every((p: { done: unknown }) => typeof p.done === 'boolean'));
  assert.deepEqual(view.roundRankings.map((x: { title: string }) => x.title), ['Classement après le tour 1 de poules', 'Classement après le tour 2 de poules']);
  assert.equal(view.roundResults, undefined);
  assert.ok(!/qualifi|élimin|"status":"[QN]"/.test(JSON.stringify(view)));
});

test('rang de tour provisoire non exposé ; poule incomplète non terminée', async () => {
  const a = setup();
  // Capture BellePoule « poule 1 finie » : poules en cours.
  const r = await a.imported('bellepoule/04-poules-en-cours.cotcot');
  const view = (await a.request('GET', `/api/e/${r.competition.slug}`)).body.competitions[0].view;
  assert.ok(view.pools.some((p: { done: boolean }) => p.done) && view.pools.some((p: { done: boolean }) => !p.done));
  for (const rk of view.roundRankings) {
    assert.equal(rk.complete, false);
    assert.ok(rk.rows.every((row: { rank: number | null }) => row.rank === null));
  }
});

test('PUT follows : remplace les suivis de la page, ignore l\'inconnu et le hors-page, crée l\'appareil', async () => {
  const a = await engarde();
  const meet = (await a.request('GET', `/api/c/${a.hommes.meet.slug}`)).body;
  const [dames, hommes] = meet.competitions.map((c: { view: any }) => c.view);
  const h1 = hommes.fencers[0].key;
  const d1 = dames.fencers[0].key;
  const refH = (hommes.referees as Ref[]).find((r) => !dames.referees.some((x: Ref) => x.key === r.key))?.key as string;
  const clubH = hommes.fencers[0].club as string;

  const put = await a.request('PUT', `/api/c/${a.hommes.meet.slug}/follows`, { json: { participants: [h1, d1, h1, 'inconnue'], clubs: [clubH, 'CLUB FANTÔME'], referees: [refH, h1] } });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.headers.get('cache-control'), 'no-store');
  const cookie = put.headers.getSetCookie().map((x) => /^(mg_device=[^;]*)/.exec(x)?.[1]).find(Boolean) as string;
  assert.ok(cookie, 'appareil créé');
  assert.deepEqual(new Set(put.body.followed.participants), new Set([h1, d1]));
  assert.deepEqual(put.body.followed.clubs, [clubH]);
  assert.deepEqual(put.body.followed.referees, [refH]);
  const stored = a.db.prepare('SELECT kind, value FROM follows ORDER BY kind').all() as { kind: string; value: string }[];
  assert.ok(stored.filter((f) => f.kind !== 'club').every((f) => /^(lic|id|arb|arbid):/.test(f.value)), 'clés internes en base');

  // Page de l'épreuve dames : ne voit et ne remplace que son univers ; les suivis des hommes restent.
  const e = await a.request('GET', `/api/e/${a.dames.competition.slug}`, { cookie });
  assert.deepEqual(e.body.followed.participants, [d1]);
  assert.deepEqual(e.body.followed.referees, [], 'arbitre des hommes seulement : hors page');
  const cleared = await a.request('PUT', `/api/e/${a.dames.competition.slug}/follows`, { cookie, json: { participants: [h1] } });
  assert.deepEqual(cleared.body.followed, { participants: [], clubs: [], referees: [] }, 'tireur des hommes ignoré sur la page des dames');
  assert.deepEqual(cleared.headers.getSetCookie(), [], 'même appareil');
  const after = (await a.request('GET', `/api/c/${a.hommes.meet.slug}`, { cookie })).body.followed;
  assert.deepEqual(after.participants, [h1]);
  assert.deepEqual(after.referees, [refH]);
  assert.equal(after.clubs.includes(clubH), !dames.fencers.some((f: { club: string }) => f.club === clubH), 'club commun aux deux épreuves : retiré par la page des dames');
  assert.deepEqual((await a.request('GET', `/api/c/${a.hommes.meet.slug}`)).body.followed, { participants: [], clubs: [], referees: [] }, 'autre appareil');
  assert.equal((await a.meets())[0].followers, 1);

  for (const json of [{ participants: 'x' }, { participants: [1] }, { referees: [null] }, { clubs: Array(301).fill('a') },
    { participants: Array(150).fill('a'), clubs: Array(100).fill('b'), referees: Array(51).fill('c') }, { autre: [] }]) {
    assert.equal((await a.request('PUT', `/api/c/${a.hommes.meet.slug}/follows`, { cookie, json })).status, 400, JSON.stringify(json).slice(0, 60));
  }
});

test('slug inconnu : 404 (API et suivis, sans créer d\'appareil) ; pages /c et /e servies sans Referer', async () => {
  const a = setup();
  const unknown = 'A'.repeat(22);
  for (const scope of ['c', 'e']) {
    assert.equal((await a.request('GET', `/api/${scope}/${unknown}`)).status, 404);
    assert.equal((await a.request('GET', `/api/${scope}/court`)).status, 404);
    const put = await a.request('PUT', `/api/${scope}/${unknown}/follows`, { json: { participants: [] } });
    assert.equal(put.status, 404);
    assert.deepEqual(put.headers.getSetCookie(), []);
  }
  assert.equal((a.db.prepare('SELECT count(*) AS n FROM devices').get() as { n: number }).n, 0);

  const r = await a.imported('individuel-poules');
  assert.equal((await a.request('GET', `/api/e/${r.meet.slug}`)).status, 404, 'slug de compétition sur /e');
  assert.equal((await a.request('GET', `/api/c/${r.competition.slug}`)).status, 404, 'slug d\'épreuve sur /c');
  for (const path of [`/c/${r.meet.slug}`, `/c/${r.meet.slug}/`, `/e/${r.competition.slug}`, `/e/${r.competition.slug}/`]) {
    const page = await a.request('GET', path);
    assert.equal(page.status, 200, path);
    assert.match(page.text, /<!doctype html>/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  }
  assert.equal((await a.request('GET', '/')).headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

test('épreuve clôturée : closed:true dans la vue publique', async () => {
  const a = setup();
  const r = await a.imported('individuel-poules');
  await a.request('PATCH', `/api/admin/competitions/${r.competition.id}`, { cookie: a.admin, json: { closed: true } });
  assert.equal((await a.request('GET', `/api/e/${r.competition.slug}`)).body.competitions[0].closed, true);
  assert.equal((await a.request('GET', `/api/c/${r.meet.slug}`)).body.competitions[0].closed, true);
});
