// Organisateur : connexion, cookie de session, durée glissante, limitation des échecs, scrypt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { normalizeUsername, passwordLengthOk } from '../src/domain/accounts.ts';
import { createApp } from '../src/http/app.ts';
import { FailureLimiter } from '../src/http/rate-limit.ts';
import { HASH_MAX_ACTIVE, HASH_MAX_WAITING, hashPassword, verifyPassword } from '../src/infra/secrets.ts';
import { addUser, sessionCookie, testDb } from './helpers/auth.ts';

const NOW = '2026-11-13T12:00:00.000Z';
const SITE = 'http://paris.exemple.fr';   // en https, le cookie serait Secure (testé à part)
const PW = 'mot de passe solide';
const PW_HASH = await hashPassword(PW);
const DAY = 86_400_000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

type Opts = { production?: boolean; trustProxy?: boolean; siteUrl?: string };
type Req = { body?: unknown; cookie?: string; headers?: Record<string, string>; ip?: string };

function setup(opts: Opts = {}) {
  const db = testDb();
  let now = new Date(NOW);
  const app = createApp({ db, now: () => now, siteUrl: opts.siteUrl ?? SITE, production: opts.production, trustProxy: opts.trustProxy });
  const req = async (method: string, path: string, r: Req = {}) => {
    const headers: Record<string, string> = { ...(r.cookie ? { cookie: r.cookie } : {}), ...(r.body === undefined ? {} : { 'content-type': 'application/json' }), ...r.headers };
    const init: RequestInit = { method, headers };
    if (r.body !== undefined) init.body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    const env = r.ip ? { incoming: { socket: { remoteAddress: r.ip } } } : undefined;
    const res = await app.request(path, init, env);
    const text = await res.text();
    let body: any = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: res.status, body, headers: res.headers, cookies: res.headers.getSetCookie() };
  };
  const user = (name: string) => {
    const id = addUser(db, name, { pwHash: PW_HASH });
    return { id, cookie: sessionCookie(db, id, now.toISOString()) };
  };
  return {
    db, req, user,
    now: () => now,
    setNow: (iso: string) => { now = new Date(iso); },
    advance: (ms: number) => { now = new Date(now.getTime() + ms); },
  };
}

const sidOf = (cookies: string[]) => cookies.map((c) => /^mg_session=([^;]*)/.exec(c)?.[1]).find((v) => v !== undefined);
const cookieOf = (cookies: string[]) => `mg_session=${sidOf(cookies)}`;
const count = (db: ReturnType<typeof testDb>, sql: string, ...p: (string | number)[]) => (db.prepare(sql).get(...p) as { n: number }).n;
const login = (username: string, password: string) => ({ body: { username, password } });

// ---------- domaine ----------

test('noms : 3 à 24 caractères, accents permis, NFC ; mot de passe : 10 à 200 caractères', () => {
  assert.equal(normalizeUsername('Club-Exemple.1'), 'Club-Exemple.1');
  assert.equal(normalizeUsername('étienne'), 'étienne');
  for (const bad of ['ab', 'a b', 'x'.repeat(25), 'nom@exemple']) assert.equal(normalizeUsername(bad), null, bad);
  assert.equal(passwordLengthOk('x'.repeat(9)), false);
  assert.equal(passwordLengthOk('é'.repeat(10)), true);
  assert.equal(passwordLengthOk('x'.repeat(201)), false);
});

// ---------- connexion, cookie, session ----------

test('connexion : 200 { user }, cookie mg_session HttpOnly/Lax/Path=/ 180 j, jeton stocké haché ; GET /api/auth/me', async () => {
  const s = setup();
  s.user('Organisateur');
  const r = await s.req('POST', '/api/auth/login', login('organisateur', PW));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { user: { username: 'Organisateur' } });
  assert.equal(r.cookies.length, 1);
  assert.match(r.cookies[0] as string, /^mg_session=[A-Za-z0-9_-]{43}; Max-Age=15552000; Path=\/; HttpOnly; SameSite=Lax$/);
  const token = sidOf(r.cookies) as string;
  assert.equal(count(s.db, 'SELECT count(*) n FROM sessions WHERE token_hash = ?', sha256(token)), 1);
  assert.equal(count(s.db, 'SELECT count(*) n FROM sessions WHERE token_hash = ?', token), 0);
  assert.deepEqual((await s.req('GET', '/api/auth/me', { cookie: cookieOf(r.cookies) })).body, { user: { username: 'Organisateur' } });
  assert.deepEqual(await s.req('GET', '/api/auth/me').then((x) => [x.status, x.body]), [401, { error: 'unauthorized' }]);
});

test('cookie Secure en production, et si SITE_URL est en https (connexion, prolongation, effacement)', async () => {
  const prod = setup({ production: true });
  prod.user('orga');
  assert.match((await prod.req('POST', '/api/auth/login', login('orga', PW))).cookies[0] as string, /; Secure/);

  const s = setup({ siteUrl: 'https://paris.exemple.fr' });
  const u = s.user('orga');
  assert.match((await s.req('POST', '/api/auth/login', login('orga', PW))).cookies[0] as string, /; Secure/);
  s.advance(2 * DAY);
  assert.match((await s.req('GET', '/api/auth/me', { cookie: u.cookie })).cookies[0] as string, /^mg_session=[\w-]{43};.*; Secure/);
  assert.match((await s.req('POST', '/api/auth/logout', { cookie: u.cookie })).cookies[0] as string, /^mg_session=; Max-Age=0;.*; Secure/);
});

test('connexion refusée : même 401 si le compte n\'existe pas ; compte sans mot de passe (\'!\') ; entrées invalides', async () => {
  const s = setup();
  s.user('orga');
  addUser(s.db, 'sansmdp');
  for (const body of [
    { username: 'orga', password: 'mauvais mot de passe' },
    { username: 'personne', password: PW },
    { username: 'sansmdp', password: '!' },
    { username: 'sansmdp', password: '' },
    { username: '??', password: PW },
  ]) {
    const r = await s.req('POST', '/api/auth/login', { body, ip: `10.0.0.${body.username.length}` });
    assert.equal(r.status, 401, JSON.stringify(body));
    assert.deepEqual(r.body, { error: 'invalid_credentials' });
    assert.equal(r.cookies.length, 0);
    s.advance(5_000);   // verrou du compte après un échec
  }
  assert.deepEqual((await s.req('POST', '/api/auth/login', { body: { username: 'orga' } })).body, { error: 'invalid_input', field: 'password' });
  assert.deepEqual((await s.req('POST', '/api/auth/login', { body: { username: 1, password: PW } })).body, { error: 'invalid_input', field: 'username' });
  assert.equal((await s.req('POST', '/api/auth/login', { body: { username: 'orga', password: PW, x: 1 } })).status, 400);
  assert.equal((await s.req('POST', '/api/auth/login', { body: 'username=orga', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 400);
});

test('pas de fixation de session : nouveau jeton à chaque connexion, l\'ancien est fermé', async () => {
  const s = setup();
  s.user('orga');
  const a = await s.req('POST', '/api/auth/login', login('orga', PW));
  const b = await s.req('POST', '/api/auth/login', { ...login('orga', PW), cookie: cookieOf(a.cookies) });
  assert.notEqual(sidOf(a.cookies), sidOf(b.cookies));
  assert.equal((await s.req('GET', '/api/auth/me', { cookie: cookieOf(a.cookies) })).status, 401);
  assert.equal((await s.req('GET', '/api/auth/me', { cookie: cookieOf(b.cookies) })).status, 200);
  const forged = 'A'.repeat(43);
  const c = await s.req('POST', '/api/auth/login', { ...login('orga', PW), cookie: `mg_session=${forged}` });
  assert.notEqual(sidOf(c.cookies), forged);
});

test('déconnexion : 204, session supprimée, cookie effacé ; sans session aussi', async () => {
  const s = setup();
  const u = s.user('orga');
  const r = await s.req('POST', '/api/auth/logout', { cookie: u.cookie });
  assert.equal(r.status, 204);
  assert.match(r.cookies[0] as string, /^mg_session=; Max-Age=0; Path=\/; HttpOnly; SameSite=Lax/);
  assert.equal(count(s.db, 'SELECT count(*) n FROM sessions'), 0);
  assert.deepEqual((await s.req('GET', '/api/auth/me', { cookie: u.cookie })).body, { error: 'unauthorized' });
  assert.equal((await s.req('POST', '/api/auth/logout')).status, 204);
  assert.equal((await s.req('POST', '/api/auth/logout', { body: {} })).status, 204);
});

test('session : expiration à 180 j, durée glissante prolongée au plus une fois par jour', async () => {
  const s = setup();
  const u = s.user('orga');
  const expiresAt = () => (s.db.prepare('SELECT expires_at e FROM sessions').get() as { e: string }).e;
  assert.equal(expiresAt(), new Date(Date.parse(NOW) + 180 * DAY).toISOString());

  s.advance(DAY / 2);
  const early = await s.req('GET', '/api/auth/me', { cookie: u.cookie });
  assert.equal(early.status, 200);
  assert.equal(early.cookies.length, 0, 'pas de prolongation avant un jour');

  s.setNow(new Date(Date.parse(NOW) + 179 * DAY).toISOString());
  const slide = await s.req('GET', '/api/auth/me', { cookie: u.cookie });
  assert.equal(slide.status, 200);
  assert.match(slide.cookies[0] as string, /^mg_session=[\w-]{43}; Max-Age=15552000; Path=\/; HttpOnly; SameSite=Lax$/);
  assert.equal(cookieOf(slide.cookies), u.cookie, 'même jeton, cookie renouvelé');
  assert.equal(expiresAt(), new Date(s.now().getTime() + 180 * DAY).toISOString());

  s.advance(180 * DAY);
  const gone = await s.req('GET', '/api/auth/me', { cookie: u.cookie });
  assert.equal(gone.status, 401);
  assert.match(gone.cookies[0] as string, /^mg_session=; Max-Age=0/);
  assert.equal(count(s.db, 'SELECT count(*) n FROM sessions'), 0);
});

test('un seul Set-Cookie mg_session par réponse : celui de la route prime sur l\'effacement ou la prolongation', async () => {
  const s = setup();
  const sids = (cookies: string[]) => cookies.filter((c) => c.startsWith('mg_session='));
  s.user('orga');
  const stale = s.user('ancien');
  s.advance(181 * DAY);
  const r = await s.req('POST', '/api/auth/login', { ...login('orga', PW), cookie: stale.cookie });
  assert.equal(r.status, 200);
  assert.equal(sids(r.cookies).length, 1);
  assert.match(sids(r.cookies)[0] as string, /^mg_session=[\w-]{43}; Max-Age=15552000/);

  const b = s.user('autre');
  s.advance(2 * DAY);
  const logout = await s.req('POST', '/api/auth/logout', { cookie: b.cookie });
  assert.deepEqual(sids(logout.cookies).map((c) => c.split(';')[0]), ['mg_session=']);
});

test('cookie inconnu ou mal formé : effacé, 401 sur /api/auth/me ; /api/health reste ouvert', async () => {
  const s = setup();
  for (const cookie of ['mg_session=inconnu', `mg_session=${'x'.repeat(43)}`]) {
    const r = await s.req('GET', '/api/auth/me', { cookie });
    assert.deepEqual([r.status, r.body], [401, { error: 'unauthorized' }]);
    assert.match(r.cookies[0] ?? '', /^mg_session=; Max-Age=0/);
  }
  assert.equal((await s.req('GET', '/api/health')).status, 200);
});

// ---------- limitation des échecs ----------

test('verrou du compte : 5 s après un échec, même avec le bon mot de passe et depuis une autre adresse', async () => {
  const s = setup();
  s.user('orga');
  const attempt = (password: string, ip: string) => s.req('POST', '/api/auth/login', { body: { username: 'Orga', password }, ip });
  assert.equal((await attempt(PW, '10.0.0.1')).status, 200);
  assert.equal((await attempt('faux', '10.0.0.2')).status, 401);
  const blocked = await attempt(PW, '10.0.0.3');
  assert.deepEqual([blocked.status, blocked.body], [429, { error: 'too_many_attempts', retryAfter: 5 }]);
  assert.equal(blocked.headers.get('retry-after'), '5');
  s.advance(3_000);
  assert.equal((await attempt(PW, '10.0.0.3')).body.retryAfter, 2, 'une tentative refusée ne prolonge pas le verrou');
  s.advance(2_000);
  assert.equal((await attempt(PW, '10.0.0.3')).status, 200);
});

test('adresse bloquée : 10 échecs en 15 min tous comptes confondus ; ses tentatives ne verrouillent plus aucun compte', async () => {
  const s = setup();
  s.user('victime');
  const ip = '198.51.100.7';
  for (let i = 0; i < 10; i++) {
    assert.equal((await s.req('POST', '/api/auth/login', { body: { username: i % 2 ? 'victime' : 'nom' + i, password: 'faux' }, ip })).status, 401);
    s.advance(5_000);
  }
  const blocked = await s.req('POST', '/api/auth/login', { body: { username: 'victime', password: 'faux' }, ip });
  assert.equal(blocked.status, 429);
  assert.ok(blocked.body.retryAfter > 800, 'bloquée environ 15 min');
  assert.equal((await s.req('POST', '/api/auth/login', { ...login('victime', PW), ip: '203.0.113.1' })).status, 200);
  s.advance(15 * 60_000);
  assert.equal((await s.req('POST', '/api/auth/login', { body: { username: 'autre', password: 'faux' }, ip })).status, 401, 'débloquée après 15 min');
});

test('limitation par adresse : socket par défaut ; X-Forwarded-For (dernière valeur) seulement avec TRUST_PROXY', async () => {
  const direct = setup();
  for (let i = 0; i < 10; i++) {
    const r = await direct.req('POST', '/api/auth/login', { body: { username: 'nom' + i, password: 'x' }, ip: '192.0.2.1', headers: { 'x-forwarded-for': '198.51.100.' + i } });
    assert.equal(r.status, 401);
  }
  assert.equal((await direct.req('POST', '/api/auth/login', { body: { username: 'autre', password: 'x' }, ip: '192.0.2.1', headers: { 'x-forwarded-for': '203.0.113.9' } })).status, 429,
    'X-Forwarded-For ignoré sans TRUST_PROXY');
  assert.equal((await direct.req('POST', '/api/auth/login', { body: { username: 'autre', password: 'x' }, ip: '192.0.2.2' })).status, 401);

  const proxied = setup({ trustProxy: true });
  let n = 0;
  const fail = (xff: string) => proxied.req('POST', '/api/auth/login', { body: { username: 'n' + n++, password: 'x' }, ip: '172.18.0.2', headers: { 'x-forwarded-for': xff } });
  for (let i = 0; i < 10; i++) assert.equal((await fail('1.2.3.' + i + ', 203.0.113.7')).status, 401);
  assert.equal((await fail('9.9.9.9, 203.0.113.7')).status, 429, 'clé = dernière valeur');
  assert.equal((await fail('203.0.113.7, 203.0.113.8')).status, 401, 'autre client derrière le même proxy');
});

test('FailureLimiter : fenêtre glissante, purge des entrées expirées', () => {
  const l = new FailureLimiter(2, 1000);
  l.fail('a', 0);
  assert.equal(l.retryAfter('a', 0), 0);
  l.fail('a', 500);
  assert.equal(l.retryAfter('a', 500), 1);
  assert.equal(l.retryAfter('a', 1000), 0, 'le premier échec sort de la fenêtre à t = 1000');
  for (let i = 0; i < 100; i++) l.fail(`k${i}`, 2000);
  assert.equal(l.size, 101);
  l.retryAfter('z', 70_000);
  assert.equal(l.size, 0);
});

test('tentatives simultanées : une seule évaluée par compte, 10 par adresse (échec compté avant le scrypt)', async () => {
  const s = setup();
  s.user('victime');
  const statuses = async (rs: Promise<{ status: number }>[]) => (await Promise.all(rs)).map((r) => r.status);
  const tally = (xs: number[]) => xs.reduce<Record<number, number>>((acc, x) => ({ ...acc, [x]: (acc[x] ?? 0) + 1 }), {});
  const byName = await statuses(Array.from({ length: 20 }, (_, i) =>
    s.req('POST', '/api/auth/login', { body: { username: 'victime', password: i === 19 ? PW : 'faux ' + i }, ip: '10.1.0.' + i })));
  assert.deepEqual(tally(byName), { 401: 1, 429: 19 });
  const byIp = await statuses(Array.from({ length: 15 }, (_, i) =>
    s.req('POST', '/api/auth/login', { body: { username: 'nom' + i, password: 'faux' }, ip: '10.2.0.1' })));
  assert.deepEqual(tally(byIp), { 401: 10, 429: 5 });
});

test('scrypt : calculs simultanés bornés ; file pleine → 429 retryAfter 1 immédiat', async () => {
  const s = setup();
  const n = HASH_MAX_ACTIVE + HASH_MAX_WAITING + 5;
  const rs = await Promise.all(Array.from({ length: n }, (_, i) =>
    s.req('POST', '/api/auth/login', { body: { username: `nom${i}`, password: 'faux' }, ip: `10.4.0.${i}` })));
  const busy = rs.filter((r) => r.status === 429);
  assert.equal(rs.filter((r) => r.status === 401).length, HASH_MAX_ACTIVE + HASH_MAX_WAITING);
  assert.equal(busy.length, 5);
  for (const r of busy) {
    assert.deepEqual(r.body, { error: 'too_many_attempts', retryAfter: 1 });
    assert.equal(r.headers.get('retry-after'), '1');
  }
});

test('scrypt : paramètres dans la chaîne, sel aléatoire, \'!\' jamais valide', async () => {
  assert.match(PW_HASH, /^scrypt\$16384\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
  assert.notEqual(await hashPassword(PW), PW_HASH);
  assert.equal(await verifyPassword(PW, PW_HASH), true);
  assert.equal(await verifyPassword('autre', PW_HASH), false);
  assert.equal(await verifyPassword('!', '!'), false);
});

test('CSRF : connexion refusée (403) depuis une autre origine', async () => {
  const s = setup();
  s.user('orga');
  const r = await s.req('POST', '/api/auth/login', { ...login('orga', PW), headers: { origin: 'https://ailleurs.exemple' } });
  assert.deepEqual([r.status, r.body], [403, { error: 'bad_origin' }]);
  assert.equal((await s.req('POST', '/api/auth/login', { ...login('orga', PW), headers: { origin: SITE } })).status, 200);
});
