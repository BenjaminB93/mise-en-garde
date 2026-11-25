// Purge périodique et tâche répétée.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { every } from '../src/infra/scheduler.ts';
import { purge } from '../src/usecases/purge.ts';
import { addUser, testDb } from './helpers/auth.ts';

const DAY = 86_400_000;
const NOW = new Date('2026-12-31T12:00:00.000Z');
const ago = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();

test('purge : suivis des compétitions dont toutes les épreuves sont clôturées depuis 7 jours, appareils sans suivi inactifs depuis 30 jours, sessions expirées', () => {
  const db = testDb();
  const owner = addUser(db, 'orga');
  // Compétition (meet) et ses épreuves, chacune clôturée à la date donnée ou ouverte (null).
  const comp = (slug: string, ...closedAt: (string | null)[]) => {
    const meet = Number((db.prepare(`INSERT INTO meets (owner_id, slug, salt, title, title_key, created_at) VALUES (?, ?, 'aa', 't', 't', ?) RETURNING id`)
      .get(owner, slug, ago(60)) as { id: number }).id);
    closedAt.forEach((c, i) => db.prepare(`INSERT INTO competitions (owner_id, meet_id, slug, title, identity_key, snapshot, imported_at, closed_at, created_at)
      VALUES (?, ?, ?, 't', ?, '{}', ?, ?, ?)`).run(owner, meet, `${slug}-${i}`, `${slug}-${i}`, ago(60), c, ago(60)));
    return meet;
  };
  const device = (hash: string, seen: string) => db.prepare('INSERT INTO devices (token_hash, created_at, last_seen_at) VALUES (?, ?, ?)').run(hash, ago(90), seen);
  const follow = (hash: string, meet: number) =>
    db.prepare(`INSERT INTO follows (device_hash, meet_id, kind, value, created_at) VALUES (?, ?, 'club', 'CLUB EXEMPLE', ?)`).run(hash, meet, ago(40));

  const old = comp('ancienne', ago(8), ago(9));
  const recent = comp('recente', ago(8), ago(6));
  const open = comp('ouverte', ago(30), null);
  device('suit-ancienne', ago(40));
  device('suit-recente', ago(40));
  device('suit-ouverte', ago(1));
  device('inactif', ago(31));
  device('recent', ago(10));
  follow('suit-ancienne', old);
  follow('suit-recente', recent);
  follow('suit-ouverte', open);
  db.prepare(`INSERT INTO push_subscriptions (endpoint, device_hash, p256dh, auth, created_at) VALUES ('https://fcm.googleapis.com/fcm/send/x', 'inactif', 'p', 'a', ?)`).run(ago(31));
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').run('expiree', owner, ago(200), ago(1), ago(20));
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)').run('valide', owner, ago(2), ago(-100), ago(1));

  // Suivis purgés d'abord : l'appareil qui ne suivait que la compétition ancienne part dans le même passage.
  assert.deepEqual(purge({ db, now: NOW }), { follows: 1, devices: 2 });
  const col = (sql: string) => db.prepare(sql).all().map((r) => Object.values(r)[0]);
  assert.deepEqual(col('SELECT device_hash FROM follows ORDER BY device_hash'), ['suit-ouverte', 'suit-recente']);
  assert.deepEqual(col('SELECT token_hash FROM sessions'), ['valide']);
  assert.deepEqual(col('SELECT count(*) FROM push_subscriptions'), [0]);
  assert.deepEqual(purge({ db, now: NOW }), { follows: 0, devices: 0 });
  assert.deepEqual(col('SELECT token_hash FROM devices ORDER BY token_hash'), ['recent', 'suit-ouverte', 'suit-recente']);
});

test('every : exécution immédiate, pas de chevauchement, erreur journalisée', async () => {
  let runs = 0;
  let release: () => void = () => {};
  const errors: string[] = [];
  const job = every('essai', 5, async () => {
    runs++;
    await new Promise<void>((resolve) => { release = resolve; });
    throw new Error('panne');
  }, (m) => errors.push(m));
  assert.equal(runs, 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(runs, 1, 'exécution en cours : pas relancée');
  release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(runs >= 2);
  assert.match(errors[0] as string, /essai.*panne/);
  release();
  await job.stop();
});
