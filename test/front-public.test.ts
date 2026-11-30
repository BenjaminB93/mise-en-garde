// Page publique (public/app/public.js) sans navigateur : composant instancié sans rendu, API remplacée par des doubles.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { publicSnapshot } from '../src/domain/audience.ts';
import { parseFieXml } from '../src/domain/fie-xml.ts';
import { decodeXmlBytes } from '../src/domain/text-decoding.ts';

const load = (p: string): Promise<any> => import(new URL(p, import.meta.url).href);
const { PublicPage, routeFromPath, tabFromHash, SAVE_DELAY, MAX_FOLLOWS } = await load('../public/app/public.js');
const { api, ApiError } = await load('../public/app/api.js');
const { AdminApp } = await load('../public/app/admin.js');

(globalThis as any).document ??= { title: '' };

function makePage(scope = 'c') {
  const page = new PublicPage({ scope, slug: 'abc' });
  page.setState = (u: any) => {
    const p = typeof u === 'function' ? u(page.state) : u;
    if (p) page.state = { ...page.state, ...p };
  };
  return page;
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const none = { participants: [], clubs: [], referees: [] };
const meet = { slug: 'm', title: 'Circuit exemple', organizer: 'Club exemple', place: 'Gymnase exemple', startDate: '2026-11-21' };
const comp = (slug: string, view: unknown, extra: Record<string, unknown> = {}) => ({
  slug, title: 'Épreuve ' + slug, kind: (view as any)?.kind ?? null, weapon: 'E', gender: 'M', category: 'M15', label: 'Épée hommes M15',
  date: '2026-11-21', closed: false, importedAt: '2026-11-21T10:00:00Z', view, ...extra,
});
const response = (followed: unknown) => ({
  scope: 'meet', meet, competitions: [comp('e1', null)], followed, events: [], push: { publicKey: null },
});
const view = (name: string) => publicSnapshot(parseFieXml(decodeXmlBytes(readFileSync(new URL('./fixtures/fie/' + name, import.meta.url)))), (k: string) => k);

test('adresses : /c/<slug> et /e/<slug>, onglet du fragment', () => {
  assert.deepEqual(routeFromPath('/c/abc'), { scope: 'c', slug: 'abc' });
  assert.deepEqual(routeFromPath('/e/abc/'), { scope: 'e', slug: 'abc' });
  assert.equal(routeFromPath('/'), null);
  assert.equal(routeFromPath('/c/abc/x'), null);
  assert.equal(routeFromPath('/x/abc'), null);
  assert.equal(tabFromHash('#poules'), 'poules');
  assert.equal(tabFromHash('#arbitres'), 'arbitres');
  assert.equal(tabFromHash('#rien'), null);
});

test('plusieurs cases cochées d’affilée partent en une seule requête, sur la portée de la page', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = makePage('e');
  const put = t.mock.method(api, 'putFollows', async (_scope: string, _slug: string, f: unknown) => ({ followed: f }));
  page.setFollowed({ participants: ['a'], clubs: [], referees: [] });
  page.setFollowed({ participants: ['a'], clubs: [], referees: ['r'] });
  t.mock.timers.tick(SAVE_DELAY);
  t.mock.timers.reset();
  await tick();
  assert.equal(put.mock.callCount(), 1);
  assert.deepEqual(put.mock.calls[0]?.arguments, ['e', 'abc', { participants: ['a'], clubs: [], referees: ['r'] }]);
  assert.deepEqual(page.state.saved, { participants: ['a'], clubs: [], referees: ['r'] });
});

test('un changement pendant l’envoi repart après, sans être écrasé par la réponse', async (t: TestContext) => {
  const page = makePage();
  const first = deferred<any>();
  const put = t.mock.method(api, 'putFollows', (_scope: string, _slug: string, f: unknown) => (put.mock.callCount() === 0 ? first.promise : Promise.resolve({ followed: f })));
  page.state.followed = { participants: ['a'], clubs: [], referees: [] };
  const p1 = page.save();
  page.state.followed = { participants: ['a', 'b'], clubs: [], referees: [] };
  page.save();
  first.resolve({ followed: { participants: ['a'], clubs: [], referees: [] } });
  await p1;
  await tick();
  assert.equal(put.mock.callCount(), 2);
  assert.deepEqual(page.state.followed, { participants: ['a', 'b'], clubs: [], referees: [] });
  assert.deepEqual(page.state.saved, { participants: ['a', 'b'], clubs: [], referees: [] });
});

test('échec d’enregistrement : erreur visible, choix local conservé', async (t: TestContext) => {
  const page = makePage();
  t.mock.method(api, 'putFollows', async () => { throw new ApiError(0, 'network'); });
  page.state.followed = { participants: ['a'], clubs: [], referees: [] };
  await page.save();
  assert.match(page.state.saveError, /non enregistrés/);
  assert.deepEqual(page.state.followed, { participants: ['a'], clubs: [], referees: [] });
});

test('rechargement : suivis du serveur adoptés, sauf modification locale non enregistrée ; épreuve choisie disparue oubliée', async (t: TestContext) => {
  const page = makePage();
  const get = t.mock.method(api, 'page', async () => response({ participants: ['s'], clubs: [], referees: ['r'] }));
  await page.load();
  assert.deepEqual(get.mock.calls[0]?.arguments, ['c', 'abc']);
  assert.deepEqual(page.state.followed, { participants: ['s'], clubs: [], referees: ['r'] });
  assert.equal(page.state.scope, 'meet');
  page.state.followed = { participants: ['s', 'local'], clubs: [], referees: ['r'] };
  page.state.sel = 'disparue';
  await page.load();
  assert.deepEqual(page.state.followed, { participants: ['s', 'local'], clubs: [], referees: ['r'] });
  assert.equal(page.state.sel, null);
});

test('premier chargement en échec : les notifications sont initialisées au chargement réussi suivant, une seule fois', async (t: TestContext) => {
  const page = makePage();
  let fail = true;
  t.mock.method(api, 'page', async () => {
    if (fail) throw new ApiError(0, 'network');
    return { ...response(none), push: { publicKey: 'cle' } };
  });
  const init = t.mock.method(page, 'initPush');
  await page.load();
  assert.equal(page.state.status, 'error');
  assert.equal(page.state.push, null);
  fail = false;
  await page.load();
  assert.equal(page.state.status, 'ready');
  assert.notEqual(page.state.push, null);
  await page.load();
  assert.equal(init.mock.callCount(), 1);
});

test('limite des suivis (participants, clubs et arbitres ensemble)', () => {
  const page = makePage();
  const many = { participants: Array.from({ length: MAX_FOLLOWS }, (_, i) => 'k' + i), clubs: [], referees: ['r'] };
  page.setFollowed(many);
  assert.deepEqual(page.state.followed, none);
  assert.match(page.state.saveError, /Limite/);
});

test('page inconnue : « introuvable »', async (t: TestContext) => {
  const page = makePage();
  t.mock.method(api, 'page', async () => { throw new ApiError(404, 'not_found'); });
  await page.load();
  assert.equal(page.state.status, 'notfound');
});

test('épreuve affichée : « Toutes » seulement pour Mes suivis et Actualité', () => {
  const page = makePage();
  page.state = { ...page.state, status: 'ready', meet, competitions: [comp('e1', null), comp('e2', null)] };
  assert.equal(page.focused('suivis'), null);
  assert.equal(page.focused('poules').slug, 'e1');
  page.state.sel = 'e2';
  assert.equal(page.focused('actu').slug, 'e2');
  const one = makePage('e');
  one.state = { ...one.state, status: 'ready', scope: 'competition', meet, competitions: [comp('e9', null)] };
  assert.equal(one.focused('suivis').slug, 'e9');
});

test('rendu de chaque onglet sans erreur (compétition entière, une épreuve, arbitres, plusieurs tours)', () => {
  const files = ['individuel-poules.xml', 'individuel-tableau.xml', 'individuel-fini.xml', 'equipes-tableau.xml', 'base-individuel.xml',
    'plusieurs-tours.xml', 'bellepoule/08-tableau-pistes-arbitres-heure.cotcot'];
  const other = view(files[0]!);
  for (const name of files) {
    const v = view(name);
    const first = v.kind === 'equipes' ? v.teams[0]!.key : v.fencers[0]!.key;
    const ref = v.referees[0]?.key ?? 'r';
    const events = [{ type: 'resultat', title: 'Tableau de 16', body: 'A bat B 15-12', participants: [first], competition: { slug: 'e1', title: 'Épreuve e1' }, createdAt: '2026-11-21T10:00:00Z' }];
    for (const scope of ['meet', 'competition'] as const) {
      for (const sel of scope === 'meet' ? [null, 'e1'] : [null]) {
        const page = makePage(scope === 'meet' ? 'c' : 'e');
        page.state = {
          ...page.state, status: 'ready', scope, meet, sel, pushKey: 'k', push: 'off', club: v.fencers[0]?.club ?? null,
          competitions: scope === 'meet' ? [comp('e1', v, { closed: true }), comp('e2', other)] : [comp('e1', v)],
          followed: { participants: [first], clubs: ['CLUB EXEMPLE'], referees: [ref] }, events,
          announcements: [{ id: 2, title: 'Info', body: 'Pistes 1 à 4.', createdAt: '2026-11-21T09:00:00Z' },
            { id: 1, title: 'Accueil', body: 'Ouverture à 8 h.', createdAt: '2026-11-21T07:00:00Z' }],
        };
        for (const tab of ['suivis', 'poules', 'tableau', 'participants', 'arbitres', 'actu']) {
          page.state.tab = tab;
          assert.ok(page.render(), `${name} ${scope} ${sel} ${tab}`);
        }
      }
    }
  }
  const page = makePage();
  page.state = { ...page.state, status: 'ready', meet, competitions: [] };
  assert.ok(page.render());
});

test('espace organisateur : rendu des compétitions, épreuves et lignes d’import', () => {
  const admin = new AdminApp({});
  const c = { id: 2, slug: 'e', title: 'Épée hommes M15', fileTitle: 'Circuit exemple Épée M15', kind: 'individuel', date: '2026-11-21', importedAt: null,
    closedAt: null, placedManually: true, stats: { participants: 4, finishedMatches: 0, events: 0 } };
  const file = { name: 'a.xml', size: 10 };
  admin.state = { ...admin.state, screen: 'ready', user: 'org',
    meets: [{ id: 1, slug: 'm', title: 'Circuit exemple', organizer: 'Club', place: null, startDate: '2026-11-21', createdAt: '', followers: 3, competitions: [c],
      announcements: [{ id: 7, title: 'Retard', body: 'Début à 10 h. Merci.', createdAt: '2026-11-21T08:00:00.000Z' }] },
      { id: 3, slug: 'n', title: 'Autre', organizer: null, place: null, startDate: null, createdAt: '', followers: 0, competitions: [], announcements: [] }],
    imports: [{ id: 1, file, status: 'ok', text: 'ok', older: null }, { id: 2, file, status: 'older', text: '', older: { current: 30, incoming: 12 } },
      { id: 3, file, status: 'error', text: 'Fichier XML illisible.', older: null }, { id: 4, file, status: 'waiting', text: '', older: null }],
    cards: { m1: { editing: true, draft: 'X', link: 'http://x/c/m' }, c2: { confirmDelete: true, link: 'http://x/e/e' }, m3: { confirmDelete: true } },
    announce: { 1: { confirmDelete: 7, sent: 'Annonce envoyée.' }, 3: { open: true, title: 'T', body: 'B', error: 'Introuvable.' } },
    keys: { list: [{ id: 1, label: 'Script FTP', createdAt: '2026-11-21T08:00:00.000Z', lastUsedAt: null },
      { id: 2, label: 'Ancien', createdAt: '2026-11-20T08:00:00.000Z', lastUsedAt: '2026-11-21T09:00:00.000Z' }],
    label: 'x', busy: false, error: null, created: { label: 'Script FTP', token: 'k'.repeat(43) }, copied: false, confirmDelete: 2 } };
  assert.ok(admin.render());
  admin.state.screen = 'login';
  assert.ok(admin.render());
});

test('import : fichiers envoyés un par un, fichier plus ancien en attente de confirmation puis forcé', async (t: TestContext) => {
  const admin = new AdminApp({});
  admin.setState = (u: any) => {
    const p = typeof u === 'function' ? u(admin.state, admin.props) : u;
    if (p) admin.state = { ...admin.state, ...p };
  };
  let running = 0, overlap = false;
  const result = { action: 'created', meet: { id: 1, slug: 'm', title: 'C' }, competition: { id: 2, slug: 'e', title: 'E' },
    summary: { kind: 'individuel', title: 'x', participants: 1, pools: 0, brackets: 0, finishedMatches: 0, newEvents: 0, notifiedDevices: 0 } };
  const imp = t.mock.method(api, 'importFile', async (f: { name: string }, force: boolean) => {
    running++;
    if (running > 1) overlap = true;
    await tick();
    running--;
    if (f.name === 'vieux.xml' && !force) throw new ApiError(409, 'older_file', { current: 5, incoming: 2, competitionId: 2 });
    return result;
  });
  t.mock.method(api, 'meets', async () => ({ meets: [] }));
  admin.importFiles([{ name: 'a.xml', size: 1 }, { name: 'vieux.xml', size: 1 }, { name: 'b.cotcot', size: 1 }]);
  await admin.queue;
  assert.equal(overlap, false);
  assert.deepEqual(admin.state.imports.map((l: any) => l.status), ['ok', 'older', 'ok']);
  admin.enqueue(admin.state.imports[1].id, admin.state.imports[1].file, true);
  await admin.queue;
  assert.equal(admin.state.imports[1].status, 'ok');
  assert.deepEqual(imp.mock.calls.map((c: any) => [c.arguments[0].name, c.arguments[1]]),
    [['a.xml', false], ['vieux.xml', false], ['b.cotcot', false], ['vieux.xml', true]]);
});
