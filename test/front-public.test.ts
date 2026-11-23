// Page publique (public/app/public.js) sans navigateur : composant instancié sans rendu, API remplacée par des doubles.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';

const load = (p: string): Promise<any> => import(new URL(p, import.meta.url).href);
const { PublicPage, slugFromPath, tabFromHash, SAVE_DELAY } = await load('../public/app/public.js');
const { api, ApiError } = await load('../public/app/api.js');

(globalThis as any).document ??= { title: '' };

function makePage() {
  const page = new PublicPage({ slug: 'abc' });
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
const none = { participants: [], clubs: [] };
const response = (followed: unknown) => ({
  competition: { title: 'T', kind: null, weapon: null, gender: null, category: null, date: null, closed: false, importedAt: null, label: '' },
  view: null, followed, events: [], push: { publicKey: null },
});

test('adresses : slug de /c/<slug>, onglet du fragment', () => {
  assert.equal(slugFromPath('/c/abc'), 'abc');
  assert.equal(slugFromPath('/c/abc/'), 'abc');
  assert.equal(slugFromPath('/'), null);
  assert.equal(slugFromPath('/c/abc/x'), null);
  assert.equal(tabFromHash('#poules'), 'poules');
  assert.equal(tabFromHash('#rien'), null);
});

test('plusieurs cases cochées d’affilée partent en une seule requête', async (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = makePage();
  const put = t.mock.method(api, 'putFollows', async (_slug: string, f: unknown) => ({ followed: f }));
  page.setFollowed({ participants: ['a'], clubs: [] });
  page.setFollowed({ participants: ['a', 'b'], clubs: [] });
  t.mock.timers.tick(SAVE_DELAY);
  t.mock.timers.reset();
  await tick();
  assert.equal(put.mock.callCount(), 1);
  assert.deepEqual(put.mock.calls[0]?.arguments, ['abc', { participants: ['a', 'b'], clubs: [] }]);
  assert.deepEqual(page.state.saved, { participants: ['a', 'b'], clubs: [] });
});

test('un changement pendant l’envoi repart après, sans être écrasé par la réponse', async (t: TestContext) => {
  const page = makePage();
  const first = deferred<any>();
  const put = t.mock.method(api, 'putFollows', (_slug: string, f: unknown) => (put.mock.callCount() === 0 ? first.promise : Promise.resolve({ followed: f })));
  page.state.followed = { participants: ['a'], clubs: [] };
  const p1 = page.save();
  page.state.followed = { participants: ['a', 'b'], clubs: [] };
  page.save();
  first.resolve({ followed: { participants: ['a'], clubs: [] } });
  await p1;
  await tick();
  assert.equal(put.mock.callCount(), 2);
  assert.deepEqual(page.state.followed, { participants: ['a', 'b'], clubs: [] });
  assert.deepEqual(page.state.saved, { participants: ['a', 'b'], clubs: [] });
});

test('échec d’enregistrement : erreur visible, choix local conservé', async (t: TestContext) => {
  const page = makePage();
  t.mock.method(api, 'putFollows', async () => { throw new ApiError(0, 'network'); });
  page.state.followed = { participants: ['a'], clubs: [] };
  await page.save();
  assert.match(page.state.saveError, /non enregistrés/);
  assert.deepEqual(page.state.followed, { participants: ['a'], clubs: [] });
});

test('rechargement : suivis du serveur adoptés, sauf modification locale non enregistrée', async (t: TestContext) => {
  const page = makePage();
  t.mock.method(api, 'competition', async () => response({ participants: ['s'], clubs: [] }));
  await page.load();
  assert.deepEqual(page.state.followed, { participants: ['s'], clubs: [] });
  page.state.followed = { participants: ['s', 'local'], clubs: [] };
  await page.load();
  assert.deepEqual(page.state.followed, { participants: ['s', 'local'], clubs: [] });
});

test('premier chargement en échec : les notifications sont initialisées au chargement réussi suivant, une seule fois', async (t: TestContext) => {
  const page = makePage();
  let fail = true;
  t.mock.method(api, 'competition', async () => {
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

test('limite de 200 suivis', () => {
  const page = makePage();
  const many = { participants: Array.from({ length: 201 }, (_, i) => 'k' + i), clubs: [] };
  page.setFollowed(many);
  assert.deepEqual(page.state.followed, none);
  assert.match(page.state.saveError, /Limite/);
});

test('compétition inconnue : page « introuvable »', async (t: TestContext) => {
  const page = makePage();
  t.mock.method(api, 'competition', async () => { throw new ApiError(404, 'not_found'); });
  await page.load();
  assert.equal(page.state.status, 'notfound');
});

test('rendu de chaque onglet sans erreur (individuel, équipes, fini, non publié)', async () => {
  const { readFileSync } = await import('node:fs');
  const { parseFieXml } = await import('../src/domain/fie-xml.ts');
  const { decodeXmlBytes } = await import('../src/domain/text-decoding.ts');
  const { publicSnapshot } = await import('../src/domain/audience.ts');
  const { AdminApp } = await load('../public/app/admin.js');
  const files = ['individuel-poules.xml', 'individuel-tableau.xml', 'individuel-fini.xml', 'equipes-tableau.xml', 'base-individuel.xml'];
  for (const name of [...files, null]) {
    const view = name ? publicSnapshot(parseFieXml(decodeXmlBytes(readFileSync(new URL('./fixtures/fie/' + name, import.meta.url)))), (k: string) => k) : null;
    const page = makePage();
    const first = view ? (view.kind === 'equipes' ? view.teams[0]!.key : view.fencers[0]!.key) : 'x';
    page.state = {
      ...page.state, status: 'ready', view, pushKey: 'k', push: 'off', club: view?.fencers[0]?.club ?? null,
      competition: { title: 'T', kind: view?.kind ?? null, weapon: 'E', gender: 'M', category: 'S', date: '2026-11-21', closed: true, importedAt: '2026-11-21T10:00:00Z', label: 'Épée hommes seniors' },
      followed: { participants: [first], clubs: ['CLUB EXEMPLE'] },
      events: [{ type: 'resultat', title: 'Tableau de 16', body: 'A bat B 15-12', participants: [first], createdAt: '2026-11-21T10:00:00Z' }],
    };
    for (const tab of ['suivis', 'participants', 'poules', 'tableau', 'actu']) {
      page.state.tab = tab;
      assert.ok(page.render(), `${name} ${tab}`);
    }
  }
  const admin = new AdminApp({});
  admin.state = { ...admin.state, screen: 'ready', user: 'org', comps: [{ id: 1, slug: 's', title: 'T', kind: 'equipes', importedAt: null, closedAt: null, createdAt: '', stats: { participants: 4, finishedMatches: 0, events: 0, followers: 1 } }],
    cards: { 1: { confirmDelete: true, older: { file: null, current: 30, incoming: 12 }, link: 'http://x/c/s', summary: { kind: 'equipes', title: 'x', participants: 4, pools: 0, brackets: 2, finishedMatches: 2, newEvents: 3, notifiedDevices: 1 } } } };
  assert.ok(admin.render());
  admin.state.screen = 'login';
  assert.ok(admin.render());
});
