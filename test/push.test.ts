// Web Push : configuration VAPID, validation des abonnements, appareil anonyme (cookie mg_device), routes /api/push.
import { test, type TestContext } from 'node:test';
import webpush from 'web-push';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { type NotifPayload, eventPayload, isPushEndpoint, isPushKeys } from '../src/domain/notifications.ts';
import { createApp } from '../src/http/app.ts';
import { NEW_DEVICES_PER_HOUR } from '../src/http/rate-limit.ts';
import { tokenHash } from '../src/infra/secrets.ts';
import { createPush } from '../src/infra/webpush.ts';
import type { Push, PushResult } from '../src/ports.ts';
import { testDb } from './helpers/auth.ts';

const NOW = '2026-11-13T12:00:00.000Z';
const DAY = 86_400_000;
// Clés de navigateur de forme valide (point P-256 non compressé, secret de 16 octets).
const P256DH = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url');
const AUTH = Buffer.alloc(16, 9).toString('base64url');
const FCM = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;
const VAPID_PUB = 'B'.repeat(87);
const VAPID_PRIV = 'p'.repeat(43);

// ---------- configuration ----------

test('config VAPID : null sans clés ; les deux clés ensemble ; sujet par défaut ; sujet invalide refusé', () => {
  assert.equal(loadConfig({}).vapid, null);
  assert.equal(loadConfig({ VAPID_SUBJECT: 'mailto:contact@paris.exemple.fr' }).vapid, null, 'sujet seul ignoré');
  assert.throws(() => loadConfig({ VAPID_PUBLIC_KEY: VAPID_PUB }), /vont ensemble/);
  assert.throws(() => loadConfig({ VAPID_PRIVATE_KEY: VAPID_PRIV }), /vont ensemble/);
  assert.throws(() => loadConfig({ VAPID_PUBLIC_KEY: 'court', VAPID_PRIVATE_KEY: VAPID_PRIV }), /VAPID_PUBLIC_KEY invalide/);
  assert.throws(() => loadConfig({ VAPID_PUBLIC_KEY: VAPID_PUB, VAPID_PRIVATE_KEY: 'court' }), /VAPID_PRIVATE_KEY invalide/);
  const keys = { VAPID_PUBLIC_KEY: VAPID_PUB, VAPID_PRIVATE_KEY: VAPID_PRIV };
  assert.deepEqual(loadConfig({ ...keys, VAPID_SUBJECT: 'mailto:contact@paris.exemple.fr' }).vapid,
    { publicKey: VAPID_PUB, privateKey: VAPID_PRIV, subject: 'mailto:contact@paris.exemple.fr' });
  assert.equal(loadConfig({ ...keys, SITE_URL: 'https://paris.exemple.fr' }).vapid?.subject, 'https://paris.exemple.fr');
  assert.equal(loadConfig(keys).vapid?.subject, 'mailto:notifications@localhost.invalid');
  assert.throws(() => loadConfig({ ...keys, VAPID_SUBJECT: 'contact@paris.exemple.fr' }), /VAPID_SUBJECT/);
});

// ---------- domaine ----------

test('isPushEndpoint : services push des navigateurs seulement, en https', () => {
  for (const ok of [FCM('a'), 'https://web.push.apple.com/QAbc', 'https://updates.push.services.mozilla.com/wpush/v2/x',
    'https://wns2-par02p.notify.windows.com/w/?token=x']) assert.equal(isPushEndpoint(ok), true, ok);
  for (const bad of ['http://fcm.googleapis.com/fcm/send/a', 'https://192.168.1.1/x', 'https://localhost/x', 'https://evilgoogleapis.com/x',
    'https://googleapis.com.evil.fr/x', 'https://fcm.googleapis.com:8443/x', 'https://u:p@fcm.googleapis.com/x', 'pas une url', ''])
    assert.equal(isPushEndpoint(bad), false, bad);
});

test('isPushKeys : p256dh = 65 octets commençant par 4, auth = 16 octets, base64url', () => {
  assert.equal(isPushKeys(P256DH, AUTH), true);
  assert.equal(isPushKeys(Buffer.alloc(65, 7).toString('base64url'), AUTH), false);
  assert.equal(isPushKeys(P256DH, Buffer.alloc(12).toString('base64url')), false);
  assert.equal(isPushKeys(`${P256DH}=`, AUTH), false);
  assert.equal(isPushKeys('', ''), false);
});

test('eventPayload : titre et texte de l\'événement, page de la compétition', () => {
  assert.deepEqual(eventPayload('abc', { key: 'poule:t1-p4:lic:1', title: 'DUPONT Jean', body: 'Poule 4, piste 3, 9 h 30' }),
    { title: 'DUPONT Jean', body: 'Poule 4, piste 3, 9 h 30', tag: 'abc:poule:t1-p4:lic:1', open: '/c/abc' });
});

// ---------- API ----------

class FakePush implements Push {
  publicKey = 'cle-publique';
  sent: { endpoint: string; payload: NotifPayload }[] = [];
  results = new Map<string, PushResult>();
  async send(sub: { endpoint: string }, payload: NotifPayload): Promise<PushResult> {
    const r = this.results.get(sub.endpoint) ?? 'sent';
    if (r === 'sent') this.sent.push({ endpoint: sub.endpoint, payload });
    return r;
  }
}

function api(withPush = true, opts: { production?: boolean } = {}) {
  const db = testDb();
  const push = new FakePush();
  let now = new Date(NOW);
  const app = createApp({ db, push: withPush ? push : undefined, now: () => now, siteUrl: 'http://paris.exemple.fr', production: opts.production });
  const req = async (method: string, path: string, cookie?: string, body?: unknown) => {
    const headers: Record<string, string> = { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) };
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, cookies: res.headers.getSetCookie() };
  };
  const subscription = (endpoint: string) => ({ endpoint, expirationTime: null, keys: { p256dh: P256DH, auth: AUTH } });
  const rows = () => db.prepare('SELECT endpoint, device_hash AS deviceHash FROM push_subscriptions ORDER BY endpoint').all().map((r) => ({ ...r }));
  const devices = () => db.prepare('SELECT token_hash AS hash, last_seen_at AS lastSeenAt FROM devices').all().map((r) => ({ ...r }));
  // Abonne un nouvel appareil et renvoie son en-tête Cookie.
  const newDevice = async (endpoint: string) => {
    const r = await req('POST', '/api/push/subscribe', undefined, subscription(endpoint));
    assert.equal(r.status, 204);
    return deviceCookie(r.cookies) as string;
  };
  return { db, push, req, subscription, rows, devices, newDevice, advance: (ms: number) => { now = new Date(now.getTime() + ms); } };
}

const deviceCookie = (cookies: string[]) => cookies.map((c) => /^(mg_device=[^;]*)/.exec(c)?.[1]).find((v) => v !== undefined);

test("créations d'appareils limitées par heure et par adresse ; un appareil connu passe toujours", async () => {
  const a = api();
  const first = await a.newDevice(FCM('0'));
  for (let i = 1; i < NEW_DEVICES_PER_HOUR; i++) await a.newDevice(FCM(String(i)));
  const refused = await a.req('POST', '/api/push/subscribe', undefined, a.subscription(FCM('refus')));
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, 'too_many_attempts');
  assert.equal(a.devices().length, NEW_DEVICES_PER_HOUR);
  assert.equal((await a.req('POST', '/api/push/subscribe', first, a.subscription(FCM('autre')))).status, 204);
  a.advance(3_600_001);
  assert.equal((await a.req('POST', '/api/push/subscribe', undefined, a.subscription(FCM('plus-tard')))).status, 204);
});

test('createPush : 404, 410 → gone ; 400, 403, 429, 500 → failed ; urgence transmise', async (t: TestContext) => {
  const calls: unknown[] = [];
  let status = 0;
  t.mock.method(webpush, 'sendNotification', async (_sub: unknown, _body: unknown, opts: { urgency: string }) => {
    calls.push(opts.urgency);
    if (status) throw Object.assign(new Error('refus'), { statusCode: status, body: '' });
    return {};
  });
  const push = createPush({ publicKey: VAPID_PUB, privateKey: VAPID_PRIV, subject: 'mailto:contact@paris.exemple.fr' }, () => {});
  const sub = { endpoint: FCM('x'), p256dh: P256DH, auth: AUTH };
  const payload = { title: 't', body: 'b', tag: 'x', open: null };
  assert.equal(await push.send(sub, payload, 'high'), 'sent');
  assert.equal(await push.send(sub, payload), 'sent');
  assert.deepEqual(calls, ['high', 'normal']);
  for (const [code, expected] of [[400, 'failed'], [403, 'failed'], [404, 'gone'], [410, 'gone'], [429, 'failed'], [500, 'failed']] as const) {
    status = code;
    assert.equal(await push.send(sub, payload), expected, String(code));
  }
});

test('GET /api/push/key : clé publique, ou null sans clés VAPID ; sans cookie, aucun appareil créé', async () => {
  const a = api();
  assert.deepEqual(await a.req('GET', '/api/push/key'), { status: 200, body: { publicKey: 'cle-publique' }, cookies: [] });
  assert.deepEqual((await api(false).req('GET', '/api/push/key')).body, { publicKey: null });
  assert.deepEqual(a.devices(), []);
});

test('POST /api/push/subscribe : crée l\'appareil et pose mg_device (HttpOnly, Lax, 400 j), jeton stocké haché', async () => {
  const a = api();
  const r = await a.req('POST', '/api/push/subscribe', undefined, a.subscription(FCM('tel')));
  assert.equal(r.status, 204);
  assert.equal(r.cookies.length, 1);
  assert.match(r.cookies[0] as string, /^mg_device=[A-Za-z0-9_-]{43}; Max-Age=34560000; Path=\/; HttpOnly; SameSite=Lax$/);
  const token = (deviceCookie(r.cookies) as string).slice('mg_device='.length);
  assert.deepEqual(a.devices(), [{ hash: tokenHash(token), lastSeenAt: NOW }]);
  assert.deepEqual(a.rows(), [{ endpoint: FCM('tel'), deviceHash: tokenHash(token) }]);

  // Même appareil : idempotent, pas de nouveau cookie ; second endpoint rattaché au même appareil.
  const cookie = `mg_device=${token}`;
  const again = await a.req('POST', '/api/push/subscribe', cookie, a.subscription(FCM('tel')));
  assert.deepEqual([again.status, again.cookies], [204, []]);
  await a.req('POST', '/api/push/subscribe', cookie, a.subscription(FCM('tablette')));
  assert.equal(a.devices().length, 1);
  assert.deepEqual(a.rows().map((x) => x.deviceHash), [tokenHash(token), tokenHash(token)]);
});

test('cookie mg_device Secure en production', async () => {
  const a = api(true, { production: true });
  const r = await a.req('POST', '/api/push/subscribe', undefined, a.subscription(FCM('tel')));
  assert.match(r.cookies[0] as string, /; Secure/);
});

test('cookie mg_device inconnu ou mal formé : nouvel appareil, jeton neuf jamais celui du client', async () => {
  const a = api();
  const forged = 'A'.repeat(43);
  for (const cookie of [`mg_device=${forged}`, 'mg_device=nimportequoi']) {
    const r = await a.req('POST', '/api/push/subscribe', cookie, a.subscription(FCM('tel')));
    assert.equal(r.status, 204);
    const fresh = deviceCookie(r.cookies) as string;
    assert.ok(fresh && fresh !== cookie);
  }
  assert.equal(a.devices().length, 2);
  assert.equal(a.rows().length, 1, 'l\'endpoint passe au dernier appareil');
});

test('appareil : last_seen_at et cookie renouvelés au plus une fois par jour', async () => {
  const a = api();
  const cookie = await a.newDevice(FCM('tel'));
  a.advance(DAY / 2);
  assert.deepEqual((await a.req('POST', '/api/push/test', cookie, { endpoint: FCM('tel') })).cookies, []);
  assert.equal(a.devices()[0]?.lastSeenAt, NOW);
  a.advance(DAY);
  const r = await a.req('POST', '/api/push/test', cookie, { endpoint: FCM('tel') });
  assert.deepEqual(r.cookies.map((c) => c.split(';')[0]), [cookie], 'même jeton, cookie renouvelé');
  assert.equal(a.devices()[0]?.lastSeenAt, new Date(Date.parse(NOW) + 1.5 * DAY).toISOString());
});

test('POST /api/push/subscribe : un endpoint déjà enregistré passe à l\'appareil courant', async () => {
  const a = api();
  const one = await a.newDevice(FCM('tel'));
  const two = await a.newDevice(FCM('autre'));
  await a.req('POST', '/api/push/subscribe', two, a.subscription(FCM('tel')));
  const hashOf = (cookie: string) => tokenHash(cookie.slice('mg_device='.length));
  assert.deepEqual(a.rows(), [{ endpoint: FCM('autre'), deviceHash: hashOf(two) }, { endpoint: FCM('tel'), deviceHash: hashOf(two) }]);
  assert.notEqual(one, two);
});

test('POST /api/push/subscribe : endpoint hors services push ou clés invalides → 400, aucun appareil créé ; sans clés VAPID → 503', async () => {
  const a = api();
  const bad = async (body: unknown, field: string) => assert.deepEqual((await a.req('POST', '/api/push/subscribe', undefined, body)).body,
    { error: 'invalid_input', field }, JSON.stringify(body));
  await bad(a.subscription('https://192.168.1.1/admin'), 'endpoint');
  await bad(a.subscription('http://fcm.googleapis.com/x'), 'endpoint');
  await bad({ ...a.subscription(FCM('x')), keys: { p256dh: 'abc', auth: AUTH } }, 'keys');
  await bad({ endpoint: FCM('x') }, 'keys');
  await bad({ ...a.subscription(FCM('x')), autre: 1 }, 'autre');
  assert.deepEqual(a.rows(), []);
  assert.deepEqual(a.devices(), []);
  const off = api(false);
  assert.deepEqual(await off.req('POST', '/api/push/subscribe', undefined, off.subscription(FCM('x'))), { status: 503, body: { error: 'push_unavailable' }, cookies: [] });
  assert.deepEqual(off.devices(), []);
});

test('POST /api/push/unsubscribe : seulement l\'endpoint de l\'appareil courant ; sans appareil, 204 sans rien créer', async () => {
  const a = api();
  const ben = await a.newDevice(FCM('tel'));
  const other = await a.newDevice(FCM('autre'));
  assert.equal((await a.req('POST', '/api/push/unsubscribe', other, { endpoint: FCM('tel') })).status, 204);
  assert.equal(a.rows().length, 2);
  const none = await a.req('POST', '/api/push/unsubscribe', undefined, { endpoint: FCM('tel') });
  assert.deepEqual([none.status, none.cookies], [204, []]);
  assert.equal(a.devices().length, 2);
  assert.equal((await a.req('POST', '/api/push/unsubscribe', ben, { endpoint: FCM('tel') })).status, 204);
  assert.deepEqual(a.rows().map((r) => r.endpoint), [FCM('autre')]);
});

test('POST /api/push/test : vers l\'abonnement de l\'appareil ; inconnu → 404 ; refusé → abonnement supprimé ; sans clés → 503', async () => {
  const a = api();
  assert.equal((await a.req('POST', '/api/push/test', undefined, { endpoint: FCM('tel') })).status, 404);
  const cookie = await a.newDevice(FCM('tel'));
  const other = await a.newDevice(FCM('autre'));
  assert.equal((await a.req('POST', '/api/push/test', other, { endpoint: FCM('tel') })).status, 404);
  assert.deepEqual((await a.req('POST', '/api/push/test', cookie, { endpoint: FCM('tel') })).body, { result: 'sent' });
  assert.deepEqual(a.push.sent.map((x) => [x.endpoint, x.payload.tag]), [[FCM('tel'), 'test']]);
  a.push.results.set(FCM('tel'), 'gone');
  assert.deepEqual((await a.req('POST', '/api/push/test', cookie, { endpoint: FCM('tel') })).body, { result: 'gone' });
  assert.deepEqual(a.rows().map((r) => r.endpoint), [FCM('autre')]);
  assert.equal((await api(false).req('POST', '/api/push/test', cookie, { endpoint: FCM('tel') })).status, 503);
});
