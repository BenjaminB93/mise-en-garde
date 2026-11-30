// Annonces de l'organisateur : envoi aux appareils qui suivent quelque chose dans la compétition, affichage public, accès réservé au propriétaire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANNOUNCEMENT_PUSH_CHARS, announcementPayload } from '../src/domain/notifications.ts';
import { checkBody } from '../src/usecases/announcements.ts';
import { FCM, NOW, setup } from './helpers/api.ts';
import { addUser, sessionCookie } from './helpers/auth.ts';

async function prepare() {
  const a = setup();
  const r = await a.imported('individuel-poules');
  const view = (await a.request('GET', `/api/c/${r.meet.slug}`)).body.competitions[0].view as { fencers: { key: string }[] };
  const follower = async (endpoint: string, follows: { participants?: string[]; clubs?: string[] }) => {
    const cookie = await a.newDevice(FCM(endpoint));
    const res = await a.request('PUT', `/api/c/${r.meet.slug}/follows`, { cookie, json: follows });
    assert.equal(res.status, 200, res.text);
    return cookie;
  };
  const post = (json: unknown, cookie = a.admin) => a.request('POST', `/api/admin/meets/${r.meet.id}/announcements`, { cookie, json });
  return { ...a, r, view, follower, post };
}

test('annonce : envoyée aux seuls appareils qui suivent quelque chose dans la compétition, affichée sur ses pages', async () => {
  const a = await prepare();
  await a.follower('tireur', { participants: [(a.view.fencers[0] as { key: string }).key] });
  await a.follower('club', { clubs: ["SALLE D'ARMES TEST"] });
  await a.newDevice(FCM('rien'));
  a.push.sent.length = 0;

  const res = await a.post({ title: '  Retard  ', body: 'Début des poules\r\nà 10 h.   \n\n\n\nMerci.' });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.notifiedDevices, 2);
  const ann = res.body.announcement;
  assert.deepEqual({ title: ann.title, body: ann.body, createdAt: ann.createdAt }, { title: 'Retard', body: 'Début des poules\nà 10 h.\n\nMerci.', createdAt: NOW });
  await a.settle();
  assert.deepEqual(a.push.sent.map((s) => s.endpoint).sort(), [FCM('club'), FCM('tireur')]);
  assert.deepEqual(a.push.sent[0]?.payload, { title: 'Retard', body: ann.body, tag: `${a.r.meet.slug}:annonce:${ann.id}`, open: `/c/${a.r.meet.slug}` });
  assert.ok(a.push.sent.every((s) => s.urgency === 'high'));

  for (const path of [`/api/c/${a.r.meet.slug}`, `/api/e/${a.r.competition.slug}`]) {
    assert.deepEqual((await a.request('GET', path)).body.announcements, [ann], path);
  }
  assert.deepEqual((await a.meets())[0].announcements, [ann]);

  const del = await a.request('DELETE', `/api/admin/meets/${a.r.meet.id}/announcements/${ann.id}`, { cookie: a.admin });
  assert.equal(del.status, 200, del.text);
  assert.deepEqual((await a.request('GET', `/api/c/${a.r.meet.slug}`)).body.announcements, []);
  assert.equal((await a.request('DELETE', `/api/admin/meets/${a.r.meet.id}/announcements/${ann.id}`, { cookie: a.admin })).status, 404);
});

test("annonce : réservée au propriétaire de la compétition, entrées contrôlées", async () => {
  const a = await prepare();
  const ok = await a.post({ title: 'Info', body: 'Texte' });
  assert.equal(ok.status, 200);

  assert.equal((await a.post({ title: 'x', body: 'y' }, '')).status, 401);
  const other = sessionCookie(a.db, addUser(a.db, 'autre'), NOW);
  assert.equal((await a.post({ title: 'x', body: 'y' }, other)).status, 404);
  const del = await a.request('DELETE', `/api/admin/meets/${a.r.meet.id}/announcements/${ok.body.announcement.id}`, { cookie: other });
  assert.equal(del.status, 404);
  assert.equal((await a.request('GET', `/api/c/${a.r.meet.slug}`)).body.announcements.length, 1);

  for (const json of [{ title: '', body: 'y' }, { title: 'x', body: '  \n ' }, { title: 'x'.repeat(121), body: 'y' }, { title: 'x', body: 'y'.repeat(1001) },
    { title: 'x' }, { title: 'x', body: 3 }, { title: 'x', body: 'y', autre: 1 }]) {
    assert.equal((await a.post(json)).status, 400, JSON.stringify(json).slice(0, 80));
  }
});

test("annonce d'une compétition absorbée par une fusion : reprise par la destination", async () => {
  const a = setup();
  const dames = await a.imported('engarde/resultats-dm15');
  const inscription = await a.imported('engarde/inscription-hm15');
  assert.notEqual(inscription.meet.id, dames.meet.id);
  const res = await a.request('POST', `/api/admin/meets/${inscription.meet.id}/announcements`, { cookie: a.admin, json: { title: 'Info', body: 'Texte' } });
  assert.equal(res.status, 200, res.text);
  await a.imported('engarde/resultats-hm15');
  assert.equal((await a.meets()).length, 1, 'compétition de l\'inscription absorbée');
  assert.deepEqual((await a.request('GET', `/api/c/${dames.meet.slug}`)).body.announcements.map((x: { title: string }) => x.title), ['Info']);
});

test('texte et notification : lignes nettoyées, extrait borné', () => {
  assert.equal(checkBody(' a \r\n\r\n\r\nb\t\n'), 'a\n\nb');
  assert.throws(() => checkBody(' \n\t'));
  const long = 'é'.repeat(ANNOUNCEMENT_PUSH_CHARS + 50);
  const p = announcementPayload('s', { id: 1, title: 't', body: long });
  assert.equal([...p.body].length, ANNOUNCEMENT_PUSH_CHARS);
  assert.ok(p.body.endsWith('…'));
  assert.equal(announcementPayload('s', { id: 1, title: 't', body: 'court' }).body, 'court');
});
