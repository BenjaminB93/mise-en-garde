import type { Db } from '../db/index.ts';

// Accès SQL, une section par table ou groupe de tables. Les requêtes vivent ici, les règles dans src/usecases.

type Param = string | number | null;
const all = <T>(db: Db, sql: string, ...params: Param[]) => db.prepare(sql).all(...params) as unknown as T[];
const one = <T>(db: Db, sql: string, ...params: Param[]) => db.prepare(sql).get(...params) as unknown as T | undefined;

// ---------- utilisateurs (organisateurs) ----------

export type UserRow = { id: number; username: string };
export type AccountRow = UserRow & { pwHash: string };

export function getUser(db: Db, id: number): UserRow | undefined {
  return one<UserRow>(db, 'SELECT id, username FROM users WHERE id = ?', id);
}

export function getAccountByKey(db: Db, key: string): AccountRow | undefined {
  return one<AccountRow>(db, 'SELECT id, username, pw_hash AS pwHash FROM users WHERE username_key = ?', key);
}

export function insertUser(db: Db, u: { username: string; usernameKey: string; pwHash: string; createdAt: string }): number {
  const row = one<{ id: number }>(db, `INSERT INTO users (username, username_key, pw_hash, created_at) VALUES (?, ?, ?, ?) RETURNING id`,
    u.username, u.usernameKey, u.pwHash, u.createdAt);
  return (row as { id: number }).id;
}

export function setPasswordHash(db: Db, id: number, pwHash: string): void {
  db.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').run(pwHash, id);
}

// ---------- sessions ----------

export type SessionRow = { user: UserRow; expiresAt: string; lastSeenAt: string };

export function insertSession(db: Db, tokenHash: string, userId: number, nowIso: string, expiresAt: string): void {
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
    .run(tokenHash, userId, nowIso, expiresAt, nowIso);
}

export function getSession(db: Db, tokenHash: string): SessionRow | undefined {
  const r = one<{ id: number; username: string; expiresAt: string; lastSeenAt: string }>(db, `SELECT u.id, u.username,
    s.expires_at AS expiresAt, s.last_seen_at AS lastSeenAt FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, tokenHash);
  return r && { user: { id: r.id, username: r.username }, expiresAt: r.expiresAt, lastSeenAt: r.lastSeenAt };
}

export function touchSession(db: Db, tokenHash: string, nowIso: string, expiresAt: string): void {
  db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?').run(nowIso, expiresAt, tokenHash);
}

export function deleteSession(db: Db, tokenHash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function deleteUserSessions(db: Db, userId: number): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function deleteExpiredSessions(db: Db, nowIso: string): void {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
}

// ---------- appareils anonymes ----------

export type DeviceRow = { tokenHash: string; lastSeenAt: string };

export function insertDevice(db: Db, tokenHash: string, nowIso: string): void {
  db.prepare('INSERT INTO devices (token_hash, created_at, last_seen_at) VALUES (?, ?, ?)').run(tokenHash, nowIso, nowIso);
}

export function getDevice(db: Db, tokenHash: string): DeviceRow | undefined {
  return one<DeviceRow>(db, 'SELECT token_hash AS tokenHash, last_seen_at AS lastSeenAt FROM devices WHERE token_hash = ?', tokenHash);
}

export function touchDevice(db: Db, tokenHash: string, nowIso: string): void {
  db.prepare('UPDATE devices SET last_seen_at = ? WHERE token_hash = ?').run(nowIso, tokenHash);
}

// ---------- abonnements push ----------

export type PushSubscriptionRow = { endpoint: string; p256dh: string; auth: string };

// Un endpoint appartient au dernier appareil qui l'a enregistré (même navigateur, cookie renouvelé ou effacé).
export function upsertPushSubscription(db: Db, s: { endpoint: string; deviceHash: string; p256dh: string; auth: string; nowIso: string }): void {
  db.prepare(`INSERT INTO push_subscriptions (endpoint, device_hash, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (endpoint) DO UPDATE SET device_hash = excluded.device_hash, p256dh = excluded.p256dh, auth = excluded.auth`)
    .run(s.endpoint, s.deviceHash, s.p256dh, s.auth, s.nowIso);
}

export function getPushSubscription(db: Db, deviceHash: string, endpoint: string): PushSubscriptionRow | undefined {
  return one<PushSubscriptionRow>(db, 'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE device_hash = ? AND endpoint = ?', deviceHash, endpoint);
}

export function listDevicePushSubscriptions(db: Db, deviceHash: string): PushSubscriptionRow[] {
  return all<PushSubscriptionRow>(db, 'SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE device_hash = ? ORDER BY created_at', deviceHash);
}

export function deleteDevicePushSubscription(db: Db, deviceHash: string, endpoint: string): void {
  db.prepare('DELETE FROM push_subscriptions WHERE device_hash = ? AND endpoint = ?').run(deviceHash, endpoint);
}

// Abonnement refusé par le service push (appli désinstallée, permission retirée).
export function deletePushEndpoint(db: Db, endpoint: string): void {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

// ---------- compétitions ----------

export type CompetitionRow = {
  id: number; ownerId: number; slug: string; salt: string; title: string;
  snapshot: string | null; importedAt: string | null; closedAt: string | null; createdAt: string;
};
const COMPETITION_COLS = `id, owner_id AS ownerId, slug, salt, title, snapshot, imported_at AS importedAt,
  closed_at AS closedAt, created_at AS createdAt`;

export function insertCompetition(db: Db, c: { ownerId: number; slug: string; salt: string; title: string; createdAt: string }): number {
  const row = one<{ id: number }>(db, 'INSERT INTO competitions (owner_id, slug, salt, title, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
    c.ownerId, c.slug, c.salt, c.title, c.createdAt);
  return (row as { id: number }).id;
}

export function getCompetition(db: Db, id: number): CompetitionRow | undefined {
  return one<CompetitionRow>(db, `SELECT ${COMPETITION_COLS} FROM competitions WHERE id = ?`, id);
}

export function getCompetitionBySlug(db: Db, slug: string): CompetitionRow | undefined {
  return one<CompetitionRow>(db, `SELECT ${COMPETITION_COLS} FROM competitions WHERE slug = ?`, slug);
}

export function listOwnerCompetitions(db: Db, ownerId: number): CompetitionRow[] {
  return all<CompetitionRow>(db, `SELECT ${COMPETITION_COLS} FROM competitions WHERE owner_id = ? ORDER BY created_at DESC, id DESC`, ownerId);
}

export function updateCompetitionTitle(db: Db, id: number, title: string): void {
  db.prepare('UPDATE competitions SET title = ? WHERE id = ?').run(title, id);
}

export function updateCompetitionClosed(db: Db, id: number, closedAt: string | null): void {
  db.prepare('UPDATE competitions SET closed_at = ? WHERE id = ?').run(closedAt, id);
}

export function updateCompetitionSnapshot(db: Db, id: number, snapshot: string, importedAt: string): void {
  db.prepare('UPDATE competitions SET snapshot = ?, imported_at = ? WHERE id = ?').run(snapshot, importedAt, id);
}

export function deleteCompetition(db: Db, id: number): void {
  db.prepare('DELETE FROM competitions WHERE id = ?').run(id);
}

export type CompetitionCounts = { events: number; followers: number };

export function competitionCounts(db: Db, id: number): CompetitionCounts {
  const events = one<{ n: number }>(db, 'SELECT count(*) AS n FROM events WHERE competition_id = ?', id);
  const followers = one<{ n: number }>(db, 'SELECT count(DISTINCT device_hash) AS n FROM follows WHERE competition_id = ?', id);
  return { events: events?.n ?? 0, followers: followers?.n ?? 0 };
}

// ---------- imports et événements ----------

export function insertImport(db: Db, i: { competitionId: number; importedAt: string; fileName: string | null; finishedMatches: number; newEvents: number }): void {
  db.prepare('INSERT INTO imports (competition_id, imported_at, file_name, finished_matches, new_events) VALUES (?, ?, ?, ?, ?)')
    .run(i.competitionId, i.importedAt, i.fileName, i.finishedMatches, i.newEvents);
}

export type EventRow = { key: string; type: string; participants: string[]; title: string; body: string; createdAt: string };

// Vrai si l'événement est nouveau ; une clé déjà émise est ignorée.
export function insertEventIfNew(db: Db, competitionId: number, e: { key: string; type: string; participants: string[]; title: string; body: string }, createdAt: string): boolean {
  const r = db.prepare(`INSERT OR IGNORE INTO events (competition_id, key, type, participants, title, body, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(competitionId, e.key, e.type, JSON.stringify(e.participants), e.title, e.body, createdAt);
  return Number(r.changes) === 1;
}

export function listRecentEvents(db: Db, competitionId: number, limit: number): EventRow[] {
  return all<Omit<EventRow, 'participants'> & { participants: string }>(db, `SELECT key, type, participants, title, body, created_at AS createdAt
    FROM events WHERE competition_id = ? ORDER BY created_at DESC, key DESC LIMIT ?`, competitionId, limit)
    .map((r) => ({ ...r, participants: JSON.parse(r.participants) as string[] }));
}

// ---------- suivis ----------

export type FollowKind = 'participant' | 'club';
export type FollowRow = { kind: FollowKind; value: string };

export function listDeviceFollows(db: Db, deviceHash: string, competitionId: number): FollowRow[] {
  return all<FollowRow>(db, 'SELECT kind, value FROM follows WHERE device_hash = ? AND competition_id = ? ORDER BY created_at, kind, value',
    deviceHash, competitionId);
}

export function replaceDeviceFollows(db: Db, deviceHash: string, competitionId: number, follows: FollowRow[], nowIso: string): void {
  db.prepare('DELETE FROM follows WHERE device_hash = ? AND competition_id = ?').run(deviceHash, competitionId);
  const insert = db.prepare('INSERT OR IGNORE INTO follows (device_hash, competition_id, kind, value, created_at) VALUES (?, ?, ?, ?, ?)');
  for (const f of follows) insert.run(deviceHash, competitionId, f.kind, f.value, nowIso);
}

// Suivis de ces participants et clubs, par les appareils qui ont au moins un abonnement push.
export type FollowerTarget = { deviceHash: string; kind: FollowKind; value: string };

export function listSubscribedFollows(db: Db, competitionId: number, targets: { participants: string[]; clubs: string[] }): FollowerTarget[] {
  return all<FollowerTarget>(db, `SELECT f.device_hash AS deviceHash, f.kind, f.value FROM follows f
    WHERE f.competition_id = ?
      AND ((f.kind = 'participant' AND f.value IN (SELECT value FROM json_each(?)))
        OR (f.kind = 'club' AND f.value IN (SELECT value FROM json_each(?))))
      AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.device_hash = f.device_hash)`,
  competitionId, JSON.stringify(targets.participants), JSON.stringify(targets.clubs));
}

export function listDevicesPushSubscriptions(db: Db, deviceHashes: string[]): (PushSubscriptionRow & { deviceHash: string })[] {
  if (deviceHashes.length === 0) return [];
  return all<PushSubscriptionRow & { deviceHash: string }>(db, `SELECT device_hash AS deviceHash, endpoint, p256dh, auth
    FROM push_subscriptions WHERE device_hash IN (SELECT value FROM json_each(?)) ORDER BY created_at`, JSON.stringify(deviceHashes));
}

// ---------- purge ----------

export function deleteFollowsOfClosedCompetitions(db: Db, closedBefore: string): number {
  return Number(db.prepare(`DELETE FROM follows WHERE competition_id IN
    (SELECT id FROM competitions WHERE closed_at IS NOT NULL AND closed_at <= ?)`).run(closedBefore).changes);
}

// Appareils sans suivi et inactifs ; leurs abonnements push partent avec eux (ON DELETE CASCADE).
export function deleteIdleDevices(db: Db, seenBefore: string): number {
  return Number(db.prepare(`DELETE FROM devices WHERE last_seen_at <= ?
    AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.device_hash = devices.token_hash)`).run(seenBefore).changes);
}
