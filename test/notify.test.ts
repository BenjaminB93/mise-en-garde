// Notifications des nouveaux événements : appareils visés selon les participants, clubs et arbitres suivis dans la compétition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIGEST_FROM } from '../src/domain/notifications.ts';
import { createApp } from '../src/http/app.ts';
import { FCM, NOW, SITE, fixture, setup } from './helpers/api.ts';
import { addUser, sessionCookie, testDb } from './helpers/auth.ts';

type View = {
  fencers: { key: string; lastName: string; firstName: string; club: string }[]; teams: { key: string; name: string }[];
  referees: { key: string; club: string | null }[];
};

async function prepare(name: string) {
  const a = setup();
  const first = await a.imported(name);
  const view = (await a.request('GET', `/api/e/${first.competition.slug}`)).body.competitions[0].view as View;
  a.push.sent.length = 0;
  // Appareil abonné qui suit participants, clubs et arbitres (clés publiques) depuis une page (par défaut, celle de la compétition).
  const follower = async (endpoint: string, follows: { participants?: string[]; clubs?: string[]; referees?: string[] }, page = `/api/c/${first.meet.slug}`) => {
    const cookie = await a.newDevice(FCM(endpoint));
    const r = await a.request('PUT', `${page}/follows`, { cookie, json: follows });
    assert.equal(r.status, 200, r.text);
    return cookie;
  };
  const sentTo = () => {
    const n: Record<string, number> = {};
    for (const s of a.push.sent) {
      const endpoint = s.endpoint.slice(FCM('').length);
      n[endpoint] = (n[endpoint] ?? 0) + 1;
    }
    return n;
  };
  const payloadsOf = (endpoint: string) => a.push.sent.filter((s) => s.endpoint === FCM(endpoint)).map((s) => s.payload);
  const fencer = (lastName: string) => (view.fencers.find((f) => f.lastName === lastName) as { key: string }).key;
  const team = (n: string) => (view.teams.find((t) => t.name === n) as { key: string }).key;
  return { ...a, first, view, follower, sentTo, payloadsOf, fencer, team };
}

test("individuel : suiveurs d'un tireur et d'un club notifiés ; une notification par événement, une synthèse à partir de 4", async () => {
  // Inscriptions d'abord (aucun événement) : les suivis portent sur les tireurs connus.
  const a = await prepare('base-individuel');
  const first = a.view.fencers[0] as View['fencers'][number];
  await a.follower('tireur', { participants: [first.key] });
  await a.follower('club', { clubs: ["SALLE D'ARMES TEST"] });
  await a.follower('rien', {});
  const unsubscribed = await a.request('PUT', `/api/c/${a.first.meet.slug}/follows`, { json: { participants: [first.key] } });
  assert.equal(unsubscribed.status, 200, 'suit sans abonnement push');

  const r = await a.imported('individuel-poules');
  assert.equal(r.summary.newEvents, 14);
  assert.equal(r.summary.notifiedDevices, 2);
  await a.settle();
  const clubSize = a.view.fencers.filter((f) => f.club === "SALLE D'ARMES TEST").length;
  assert.ok(clubSize >= DIGEST_FROM);
  assert.deepEqual(a.sentTo(), { tireur: 1, club: 1 });
  assert.ok(a.push.sent.every((s) => s.urgency === 'high'));
  const slug = r.competition.slug;
  assert.deepEqual(a.payloadsOf('club')[0], {
    title: `${r.meet.title} – Épée hommes seniors`, body: `${clubSize} mises à jour : poules publiées`, tag: slug, open: `/e/${slug}`,
  });

  const payload = a.payloadsOf('tireur')[0] as Record<string, unknown>;
  assert.equal(payload.open, `/e/${slug}`);
  assert.match(payload.tag as string, new RegExp(`^${slug}:[0-9a-f]{16}$`));
  assert.equal(payload.title, `${first.lastName} ${first.firstName}`);
  assert.ok(!/lic:|arb:|1000\d\d|FRA200009|X-0010/.test(JSON.stringify(a.push.sent)), 'aucune licence dans les notifications');

  a.push.sent.length = 0;
  const again = await a.imported('individuel-poules');
  assert.equal(again.summary.notifiedDevices, 0);
  await a.settle();
  assert.deepEqual(a.push.sent, []);
});

test('suivi au niveau de la compétition : un club suivi avant l\'import d\'une autre épreuve reçoit ses événements', async () => {
  const a = await prepare('engarde/resultats-hm15');
  const dames = (await (async () => {
    const r = await a.imported('engarde/resultats-dm15');
    return { r, view: (await a.request('GET', `/api/e/${r.competition.slug}`)).body.competitions[0].view as View };
  })());
  const common = [...new Set(a.view.fencers.map((f) => f.club))].find((c) => dames.view.fencers.some((f) => f.club === c)) as string;
  assert.ok(common, 'club présent dans les deux épreuves');
  // Suivi posé depuis la page de l'épreuve hommes : vaut aussi pour les dames.
  await a.follower('club', { clubs: [common] }, `/api/e/${a.first.competition.slug}`);
  a.db.prepare('DELETE FROM events WHERE competition_id = ?').run(dames.r.competition.id);
  a.push.sent.length = 0;
  const r = await a.imported('engarde/resultats-dm15');
  assert.equal(r.summary.notifiedDevices, 1);
  await a.settle();
  assert.deepEqual(a.payloadsOf('club').map((p) => p.open), [`/e/${dames.r.competition.slug}`]);
});

test("arbitre suivi : prévenu de son affectation ; le club de l'arbitre suivi ne l'est pas", async () => {
  const a = await prepare('bellepoule/02-presents.cotcot');
  const clubs = [...new Set(a.view.referees.map((r) => r.club).filter((c) => c !== null))] as string[];
  assert.ok(clubs.length > 0);
  await a.follower('arbitres', { referees: a.view.referees.map((r) => r.key) });
  await a.follower('clubs-arbitres', { clubs });
  const r = await a.imported('bellepoule/03-poules-arbitre-piste-heure.cotcot');
  await a.settle();
  const toReferee = a.payloadsOf('arbitres');
  assert.equal(toReferee.length, 1);
  assert.match(toReferee[0]?.title as string, /^Arbitre : /);
  assert.match(toReferee[0]?.body as string, /^Poule 2/);
  assert.equal(toReferee[0]?.open, `/e/${r.competition.slug}`);
  assert.ok(a.payloadsOf('clubs-arbitres').every((p) => !/rbitre/.test(`${p.title} ${p.body}`)), 'aucun événement arbitre via le club');
});

test('abonnement gone : supprimé, plus aucun envoi vers lui', async () => {
  const a = await prepare('base-individuel');
  const key = (a.view.fencers[0] as { key: string }).key;
  await a.follower('perdu', { participants: [key] });
  await a.follower('actif', { participants: [key] });
  a.push.results.set(FCM('perdu'), 'gone');
  const r = await a.imported('individuel-tableau');
  assert.equal(r.summary.notifiedDevices, 2);
  await a.settle();
  assert.deepEqual(a.sentTo(), { actif: 1 }, 'synthèse des événements du tireur');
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
  const r = await a.imported('equipes-tableau');
  assert.equal(r.summary.newEvents, 3);
  assert.equal(r.summary.notifiedDevices, 4);
  await a.settle();
  // Demi-finales CLUB EXEMPLE – ÉQUIPE DÉMO et CERCLE – SALLE ; finale annoncée CLUB EXEMPLE – SALLE.
  assert.deepEqual(a.sentTo(), { 'tireuse-demo': 1, 'club-demo': 1, 'equipe-salle': 2, 'club-exemple': 2 });
});

test("5 000 appareils × 200 suivis : import et calcul des destinataires en moins d'une seconde", async () => {
  const a = await prepare('base-individuel');
  const meetId = a.first.meet.id;
  const keys = (JSON.parse((a.db.prepare('SELECT snapshot FROM competitions WHERE id = ?').get(a.first.competition.id) as { snapshot: string }).snapshot) as
    { fencers: { key: string }[] }).fencers.map((f) => f.key);
  const values = [...keys, ...Array.from({ length: 200 - keys.length }, (_, i) => 'lic:absent-' + i)];
  const device = a.db.prepare("INSERT INTO devices (token_hash, created_at, last_seen_at) VALUES (?, '2026-01-01', '2026-01-01')");
  const sub = a.db.prepare("INSERT INTO push_subscriptions (endpoint, device_hash, p256dh, auth, created_at) VALUES (?, ?, 'p', 'a', '2026-01-01')");
  const follow = a.db.prepare("INSERT INTO follows (device_hash, meet_id, kind, value, created_at) VALUES (?, ?, 'participant', ?, '2026-01-01')");
  a.db.exec('BEGIN');
  for (let d = 0; d < 5000; d++) {
    device.run('d' + d);
    sub.run(FCM('d' + d), 'd' + d);
    for (const v of values) follow.run('d' + d, meetId, v);
  }
  a.db.exec('COMMIT');
  const start = performance.now();
  const r = await a.importXml('individuel-tableau');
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
  const res = await app.request('/api/admin/import', { method: 'POST', headers: { cookie, 'content-type': 'application/xml' }, body: fixture('individuel-poules') });
  const { summary } = await res.json() as { summary: { newEvents: number; notifiedDevices: number } };
  assert.deepEqual([res.status, summary.newEvents, summary.notifiedDevices], [200, 14, 0]);
});
