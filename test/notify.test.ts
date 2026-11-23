// Notifications des nouveaux événements : appareils visés selon les participants et clubs suivis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIGEST_FROM } from '../src/domain/notifications.ts';
import { createApp } from '../src/http/app.ts';
import { FCM, NOW, SITE, fixture, setup } from './helpers/api.ts';
import { addUser, sessionCookie, testDb } from './helpers/auth.ts';

type View = { fencers: { key: string; lastName: string; club: string }[]; teams: { key: string; name: string }[] };

async function prepare(fixture: string) {
  const a = setup();
  const c = await a.create();
  await a.importXml(c.id, fixture);
  const view = (await a.request('GET', `/api/c/${c.slug}`)).body.view as View;
  a.push.sent.length = 0;
  // Appareil abonné qui suit participants (clés publiques) et clubs.
  const follower = async (name: string, follows: { participants?: string[]; clubs?: string[] }) => {
    const cookie = await a.newDevice(FCM(name));
    const r = await a.request('PUT', `/api/c/${c.slug}/follows`, { cookie, json: { participants: follows.participants ?? [], clubs: follows.clubs ?? [] } });
    assert.equal(r.status, 200, r.text);
    return cookie;
  };
  const sentTo = () => {
    const n: Record<string, number> = {};
    for (const s of a.push.sent) {
      const name = s.endpoint.slice(FCM('').length);
      n[name] = (n[name] ?? 0) + 1;
    }
    return n;
  };
  const fencer = (lastName: string) => (view.fencers.find((f) => f.lastName === lastName) as { key: string }).key;
  const team = (name: string) => (view.teams.find((t) => t.name === name) as { key: string }).key;
  return { ...a, c, view, follower, sentTo, fencer, team };
}

test("individuel : suiveurs d'un tireur et d'un club notifiés ; une notification par événement, une synthèse à partir de 4", async () => {
  // Inscriptions d'abord (aucun événement) : les suivis exigent un import.
  const a = await prepare('base-individuel');
  const first = a.view.fencers[0] as View['fencers'][number] & { firstName: string };
  await a.follower('tireur', { participants: [first.key] });
  await a.follower('club', { clubs: ["SALLE D'ARMES TEST"] });
  await a.follower('rien', {});
  const unsubscribed = await a.request('PUT', `/api/c/${a.c.slug}/follows`, { json: { participants: [first.key], clubs: [] } });
  assert.equal(unsubscribed.status, 200, 'suit sans abonnement push');

  const r = await a.importXml(a.c.id, 'individuel-poules');
  assert.equal(r.body.summary.newEvents, 12);
  assert.equal(r.body.summary.notifiedDevices, 2);
  await a.settle();
  const clubSize = a.view.fencers.filter((f) => f.club === "SALLE D'ARMES TEST").length;
  assert.ok(clubSize >= DIGEST_FROM);
  assert.deepEqual(a.sentTo(), { tireur: 1, club: 1 });
  assert.ok(a.push.sent.every((s) => s.urgency === 'high'));
  const digest = (a.push.sent.find((x) => x.endpoint === FCM('club')) as { payload: Record<string, unknown> }).payload;
  assert.deepEqual(digest, { title: 'Circuit du club', body: `${clubSize} mises à jour : poules publiées`, tag: a.c.slug, open: `/c/${a.c.slug}` });

  const payload = (a.push.sent.find((x) => x.endpoint === FCM('tireur')) as { payload: Record<string, unknown> }).payload;
  assert.equal(payload.open, `/c/${a.c.slug}`);
  assert.match(payload.tag as string, new RegExp(`^${a.c.slug}:[0-9a-f]{16}$`));
  assert.equal(payload.title, `${first.lastName} ${first.firstName}`);
  assert.ok(!/lic:|1000\d\d|FRA200009|X-0010/.test(JSON.stringify(a.push.sent)), 'aucune licence dans les notifications');

  a.push.sent.length = 0;
  const again = await a.importXml(a.c.id, 'individuel-poules');
  assert.equal(again.body.summary.notifiedDevices, 0);
  await a.settle();
  assert.deepEqual(a.push.sent, []);
});

test('abonnement gone : supprimé, plus aucun envoi vers lui', async () => {
  const a = await prepare('base-individuel');
  const key = (a.view.fencers[0] as { key: string }).key;
  await a.follower('perdu', { participants: [key] });
  await a.follower('actif', { participants: [key] });
  a.push.results.set(FCM('perdu'), 'gone');
  const r = await a.importXml(a.c.id, 'individuel-tableau');
  assert.equal(r.body.summary.notifiedDevices, 2);
  await a.settle();
  assert.ok((a.sentTo().actif ?? 0) > 1, 'plusieurs événements pour ce tireur');
  const endpoints = a.db.prepare('SELECT endpoint FROM push_subscriptions ORDER BY endpoint').all().map((x) => (x as { endpoint: string }).endpoint);
  assert.deepEqual(endpoints, [FCM('actif')]);
});

test("équipes : suiveurs d'une équipe, d'une tireuse, du club d'une équipe ou d'une tireuse", async () => {
  const a = await prepare('equipes-tableau');
  await a.follower('tireuse-demo', { participants: [a.fencer('ROUSSEAU')] });
  await a.follower('club-demo', { clubs: ['CLUB DÉMO'] });
  await a.follower('equipe-salle', { participants: [a.team("SALLE D'ARMES TEST")] });
  await a.follower('club-exemple', { clubs: ['CLUB EXEMPLE'] });

  // Événements effacés : le réimport les rend tous nouveaux.
  a.db.prepare('DELETE FROM events').run();
  const r = await a.importXml(a.c.id, 'equipes-tableau');
  assert.equal(r.body.summary.newEvents, 3);
  assert.equal(r.body.summary.notifiedDevices, 4);
  await a.settle();
  // Demi-finales CLUB EXEMPLE – ÉQUIPE DÉMO et CERCLE – SALLE ; finale annoncée CLUB EXEMPLE – SALLE.
  assert.deepEqual(a.sentTo(), { 'tireuse-demo': 1, 'club-demo': 1, 'equipe-salle': 2, 'club-exemple': 2 });
});

test("5 000 appareils × 200 suivis : import et calcul des destinataires en moins d'une seconde", async () => {
  const a = await prepare('base-individuel');
  const competitionId = a.c.id;
  const keys = (JSON.parse((a.db.prepare('SELECT snapshot FROM competitions WHERE id = ?').get(competitionId) as { snapshot: string }).snapshot) as
    { fencers: { key: string }[] }).fencers.map((f) => f.key);
  const values = [...keys, ...Array.from({ length: 200 - keys.length }, (_, i) => 'lic:absent-' + i)];
  const device = a.db.prepare("INSERT INTO devices (token_hash, created_at, last_seen_at) VALUES (?, '2026-01-01', '2026-01-01')");
  const sub = a.db.prepare("INSERT INTO push_subscriptions (endpoint, device_hash, p256dh, auth, created_at) VALUES (?, ?, 'p', 'a', '2026-01-01')");
  const follow = a.db.prepare("INSERT INTO follows (device_hash, competition_id, kind, value, created_at) VALUES (?, ?, 'participant', ?, '2026-01-01')");
  a.db.exec('BEGIN');
  for (let d = 0; d < 5000; d++) {
    device.run('d' + d);
    sub.run(FCM('d' + d), 'd' + d);
    for (const v of values) follow.run('d' + d, competitionId, v);
  }
  a.db.exec('COMMIT');
  const start = performance.now();
  const r = await a.importXml(competitionId, 'individuel-tableau');
  const elapsed = performance.now() - start;
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.summary.notifiedDevices, 5000);
  assert.ok(elapsed < 1000, `${Math.round(elapsed)} ms`);
  await a.settle();
  assert.equal(a.push.sent.length, 5000, 'une synthèse par appareil');
});

test('sans Push configuré : import normal, aucun appareil visé', async () => {
  const db = testDb();
  const app = createApp({ db, siteUrl: SITE });
  const cookie = sessionCookie(db, addUser(db, 'orga'), NOW);
  const created = await app.request('/api/admin/competitions', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"title":"x"}' });
  const { competition } = await created.json() as { competition: { id: number } };
  const res = await app.request(`/api/admin/competitions/${competition.id}/import`, { method: 'POST', headers: { cookie, 'content-type': 'application/xml' }, body: fixture('individuel-poules') });
  const { summary } = await res.json() as { summary: { newEvents: number; notifiedDevices: number } };
  assert.deepEqual([res.status, summary.newEvents, summary.notifiedDevices], [200, 12, 0]);
});
