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

// ---------- clés de dépôt ----------

export type ApiKeyRow = { id: number; label: string; createdAt: string; lastUsedAt: string | null };
const API_KEY_COLS = 'id, label, created_at AS createdAt, last_used_at AS lastUsedAt';

export function insertApiKey(db: Db, k: { userId: number; tokenHash: string; label: string; createdAt: string }): ApiKeyRow {
  return one<ApiKeyRow>(db, `INSERT INTO api_keys (user_id, token_hash, label, created_at) VALUES (?, ?, ?, ?) RETURNING ${API_KEY_COLS}`,
    k.userId, k.tokenHash, k.label, k.createdAt) as ApiKeyRow;
}

// Plus récentes d'abord.
export function listUserApiKeys(db: Db, userId: number): ApiKeyRow[] {
  return all<ApiKeyRow>(db, `SELECT ${API_KEY_COLS} FROM api_keys WHERE user_id = ? ORDER BY created_at DESC, id DESC`, userId);
}

export function userApiKeyCount(db: Db, userId: number): number {
  return one<{ n: number }>(db, 'SELECT count(*) AS n FROM api_keys WHERE user_id = ?', userId)?.n ?? 0;
}

// Vrai si la clé existait et appartenait à cet organisateur.
export function deleteApiKey(db: Db, userId: number, id: number): boolean {
  return Number(db.prepare('DELETE FROM api_keys WHERE id = ? AND user_id = ?').run(id, userId).changes) === 1;
}

export function getApiKeyUser(db: Db, tokenHash: string): (UserRow & { keyId: number }) | undefined {
  return one<UserRow & { keyId: number }>(db, `SELECT u.id, u.username, k.id AS keyId FROM api_keys k JOIN users u ON u.id = k.user_id
    WHERE k.token_hash = ?`, tokenHash);
}

export function touchApiKey(db: Db, id: number, nowIso: string): void {
  db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(nowIso, id);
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

// ---------- regroupements (meets) ----------

export type MeetRow = {
  id: number; ownerId: number | null; slug: string; salt: string; title: string; titleKey: string;
  organizer: string | null; organizerKey: string | null; place: string | null; startDate: string | null; createdAt: string;
};
const MEET_COLS = `id, owner_id AS ownerId, slug, salt, title, title_key AS titleKey, organizer, organizer_key AS organizerKey, place,
  start_date AS startDate, created_at AS createdAt`;

export function insertMeet(db: Db, m: Omit<MeetRow, 'id'>): number {
  const row = one<{ id: number }>(db, `INSERT INTO meets (owner_id, slug, salt, title, title_key, organizer, organizer_key, place, start_date, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  m.ownerId, m.slug, m.salt, m.title, m.titleKey, m.organizer, m.organizerKey, m.place, m.startDate, m.createdAt);
  return (row as { id: number }).id;
}

export function getMeet(db: Db, id: number): MeetRow | undefined {
  return one<MeetRow>(db, `SELECT ${MEET_COLS} FROM meets WHERE id = ?`, id);
}

// Slug courant ou ancien slug (alias d'un regroupement absorbé).
export function getMeetBySlug(db: Db, slug: string): MeetRow | undefined {
  return one<MeetRow>(db, `SELECT ${MEET_COLS} FROM meets WHERE slug = ?`, slug)
    ?? one<MeetRow>(db, `SELECT ${MEET_COLS} FROM meets WHERE id = (SELECT meet_id FROM meet_aliases WHERE slug = ?)`, slug);
}

// Plus récents d'abord ; sans date en dernier.
export function listOwnerMeets(db: Db, ownerId: number): MeetRow[] {
  return all<MeetRow>(db, `SELECT ${MEET_COLS} FROM meets WHERE owner_id = ? ORDER BY start_date IS NULL, start_date DESC, id DESC`, ownerId);
}

export function updateMeetTitle(db: Db, id: number, title: string): void {
  db.prepare('UPDATE meets SET title = ? WHERE id = ?').run(title, id);
}

export function updateMeetInfo(db: Db, id: number, m: { organizer: string | null; organizerKey: string | null; place: string | null }): void {
  db.prepare('UPDATE meets SET organizer = ?, organizer_key = ?, place = ? WHERE id = ?').run(m.organizer, m.organizerKey, m.place, id);
}

// start_date = plus ancienne date des épreuves du regroupement (date du Snapshot).
export function refreshMeetStartDate(db: Db, id: number): void {
  db.prepare(`UPDATE meets SET start_date = (SELECT min(json_extract(snapshot, '$.date')) FROM competitions WHERE meet_id = ?)
    WHERE id = ?`).run(id, id);
}

export type MeetCandidateRow = { id: number; organizerKey: string | null; titleKey: string; start: string | null; end: string | null };

// Regroupements de l'organisateur avec la plus ancienne et la plus récente date de leurs épreuves (choix du regroupement d'accueil).
export function listMeetCandidates(db: Db, ownerId: number | null): MeetCandidateRow[] {
  return all<MeetCandidateRow>(db, `SELECT m.id, m.organizer_key AS organizerKey, m.title_key AS titleKey, m.start_date AS start,
    coalesce((SELECT max(json_extract(c.snapshot, '$.date')) FROM competitions c WHERE c.meet_id = m.id), m.start_date) AS end
    FROM meets m WHERE m.owner_id IS ? ORDER BY m.id`, ownerId);
}

// Plus ancienne et plus récente date des autres épreuves du regroupement, null s'il n'y en a pas.
export function meetDatesWithout(db: Db, meetId: number, competitionId: number): { start: string | null; end: string | null } | null {
  const r = one<{ n: number; start: string | null; end: string | null }>(db, `SELECT count(*) AS n, min(json_extract(snapshot, '$.date')) AS start,
    max(json_extract(snapshot, '$.date')) AS end FROM competitions WHERE meet_id = ? AND id <> ?`, meetId, competitionId);
  return r && r.n > 0 ? { start: r.start, end: r.end } : null;
}

export function deleteMeet(db: Db, id: number): void {
  db.prepare('DELETE FROM meets WHERE id = ?').run(id);
}

// Regroupement vidé fusionné dans un autre : suivis repris (sans doublon), annonces reprises, slug et alias gardés comme alias de la destination.
export function absorbMeet(db: Db, from: MeetRow, toId: number): void {
  db.prepare(`INSERT OR IGNORE INTO follows (device_hash, meet_id, kind, value, created_at)
    SELECT device_hash, ?, kind, value, created_at FROM follows WHERE meet_id = ?`).run(toId, from.id);
  db.prepare('UPDATE meet_aliases SET meet_id = ? WHERE meet_id = ?').run(toId, from.id);
  db.prepare('UPDATE announcements SET meet_id = ? WHERE meet_id = ?').run(toId, from.id);
  db.prepare('INSERT INTO meet_aliases (slug, meet_id) VALUES (?, ?)').run(from.slug, toId);
  db.prepare('DELETE FROM meets WHERE id = ?').run(from.id);
}

// Suivis d'un regroupement qui portent sur ces participants, clubs ou arbitres, recopiés (sans doublon) dans un autre.
export function copyFollows(db: Db, fromMeetId: number, toMeetId: number, universe: { participants: string[]; clubs: string[]; referees: string[] }): void {
  db.prepare(`INSERT OR IGNORE INTO follows (device_hash, meet_id, kind, value, created_at)
    SELECT device_hash, ?, kind, value, created_at FROM follows WHERE meet_id = ?
      AND ((kind = 'participant' AND value IN (SELECT value FROM json_each(?)))
        OR (kind = 'club' AND value IN (SELECT value FROM json_each(?)))
        OR (kind = 'referee' AND value IN (SELECT value FROM json_each(?))))`)
    .run(toMeetId, fromMeetId, JSON.stringify(universe.participants), JSON.stringify(universe.clubs), JSON.stringify(universe.referees));
}

export function meetCompetitionCount(db: Db, meetId: number): number {
  return one<{ n: number }>(db, 'SELECT count(*) AS n FROM competitions WHERE meet_id = ?', meetId)?.n ?? 0;
}

export function meetFollowerCount(db: Db, meetId: number): number {
  return one<{ n: number }>(db, 'SELECT count(DISTINCT device_hash) AS n FROM follows WHERE meet_id = ?', meetId)?.n ?? 0;
}

// ---------- épreuves (competitions) ----------

export type CompetitionRow = {
  id: number; ownerId: number | null; meetId: number; slug: string; title: string; identityKey: string; placedManually: boolean;
  snapshot: string; importedAt: string; closedAt: string | null; createdAt: string;
};
const COMPETITION_COLS = `id, owner_id AS ownerId, meet_id AS meetId, slug, title, identity_key AS identityKey,
  placed_manually AS placedManually, snapshot, imported_at AS importedAt, closed_at AS closedAt, created_at AS createdAt`;
type RawCompetition = Omit<CompetitionRow, 'placedManually'> & { placedManually: number };
const competitionOf = (r: RawCompetition | undefined): CompetitionRow | undefined => r && { ...r, placedManually: r.placedManually === 1 };

export function insertCompetition(db: Db, c: { ownerId: number | null; meetId: number; slug: string; title: string; identityKey: string;
  snapshot: string; importedAt: string; createdAt: string }): number {
  const row = one<{ id: number }>(db, `INSERT INTO competitions (owner_id, meet_id, slug, title, identity_key, snapshot, imported_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, c.ownerId, c.meetId, c.slug, c.title, c.identityKey, c.snapshot, c.importedAt, c.createdAt);
  return (row as { id: number }).id;
}

export function getCompetition(db: Db, id: number): CompetitionRow | undefined {
  return competitionOf(one<RawCompetition>(db, `SELECT ${COMPETITION_COLS} FROM competitions WHERE id = ?`, id));
}

export function getCompetitionBySlug(db: Db, slug: string): CompetitionRow | undefined {
  return competitionOf(one<RawCompetition>(db, `SELECT ${COMPETITION_COLS} FROM competitions WHERE slug = ?`, slug));
}

export function getCompetitionByIdentity(db: Db, identityKey: string): CompetitionRow | undefined {
  return competitionOf(one<RawCompetition>(db, `SELECT ${COMPETITION_COLS} FROM competitions WHERE identity_key = ?`, identityKey));
}

// Rattacher une compétition (et son meet s'il était orphelin) à un organisateur :
export function claimCompetitionOwner(db: Db, competitionId: number, ownerId: number): void {
  db.prepare('UPDATE competitions SET owner_id = ? WHERE id = ?').run(ownerId, competitionId);
  db.prepare(`UPDATE meets SET owner_id = ? WHERE id = (SELECT meet_id FROM competitions WHERE id = ?) AND owner_id IS NULL`)
    .run(ownerId, competitionId);
}

export function listMeetCompetitions(db: Db, meetId: number): CompetitionRow[] {
  return all<RawCompetition>(db, `SELECT ${COMPETITION_COLS} FROM competitions WHERE meet_id = ? ORDER BY id`, meetId)
    .map((r) => competitionOf(r) as CompetitionRow);
}

export function updateCompetitionImport(db: Db, id: number, c: { title: string; snapshot: string; importedAt: string }): void {
  db.prepare('UPDATE competitions SET title = ?, snapshot = ?, imported_at = ? WHERE id = ?').run(c.title, c.snapshot, c.importedAt, id);
}

export function updateCompetitionClosed(db: Db, id: number, closedAt: string | null): void {
  db.prepare('UPDATE competitions SET closed_at = ? WHERE id = ?').run(closedAt, id);
}

export function setCompetitionMeet(db: Db, id: number, meetId: number, placedManually: boolean): void {
  db.prepare('UPDATE competitions SET meet_id = ?, placed_manually = ? WHERE id = ?').run(meetId, placedManually ? 1 : 0, id);
}

export function deleteCompetition(db: Db, id: number): void {
  db.prepare('DELETE FROM competitions WHERE id = ?').run(id);
}

export function competitionEventCount(db: Db, id: number): number {
  return one<{ n: number }>(db, 'SELECT count(*) AS n FROM events WHERE competition_id = ?', id)?.n ?? 0;
}

// ---------- imports et événements ----------

export function insertImport(db: Db, i: { competitionId: number; importedAt: string; fileName: string | null; finishedMatches: number; newEvents: number }): void {
  db.prepare('INSERT INTO imports (competition_id, imported_at, file_name, finished_matches, new_events) VALUES (?, ?, ?, ?, ?)')
    .run(i.competitionId, i.importedAt, i.fileName, i.finishedMatches, i.newEvents);
}

export type EventRow = {
  competitionId: number; key: string; type: string; participants: string[]; title: string; body: string; createdAt: string;
};

// Vrai si l'événement est nouveau ; une clé déjà émise est ignorée.
export function insertEventIfNew(db: Db, competitionId: number, e: { key: string; type: string; participants: string[]; title: string; body: string }, createdAt: string): boolean {
  const r = db.prepare(`INSERT OR IGNORE INTO events (competition_id, key, type, participants, title, body, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(competitionId, e.key, e.type, JSON.stringify(e.participants), e.title, e.body, createdAt);
  return Number(r.changes) === 1;
}

// Les limit événements les plus récents de chacune de ces épreuves, du plus récent au plus ancien toutes épreuves confondues.
export function listRecentEvents(db: Db, competitionIds: number[], limit: number): EventRow[] {
  return all<Omit<EventRow, 'participants'> & { participants: string }>(db, `SELECT competitionId, key, type, participants, title, body, createdAt
    FROM (SELECT competition_id AS competitionId, key, type, participants, title, body, created_at AS createdAt,
      row_number() OVER (PARTITION BY competition_id ORDER BY created_at DESC, key DESC) AS n
      FROM events WHERE competition_id IN (SELECT value FROM json_each(?)))
    WHERE n <= ? ORDER BY createdAt DESC, competitionId DESC, key DESC`, JSON.stringify(competitionIds), limit)
    .map((r) => ({ ...r, participants: JSON.parse(r.participants) as string[] }));
}

// ---------- suivis (au niveau du regroupement) ----------

export type FollowKind = 'participant' | 'club' | 'referee';
export type FollowRow = { kind: FollowKind; value: string };

export function listDeviceFollows(db: Db, deviceHash: string, meetId: number): FollowRow[] {
  return all<FollowRow>(db, 'SELECT kind, value FROM follows WHERE device_hash = ? AND meet_id = ? ORDER BY created_at, kind, value',
    deviceHash, meetId);
}

// Remplace les suivis de l'appareil compris dans universe (kind + value) ; les autres suivis du regroupement restent.
export function replaceDeviceFollows(db: Db, deviceHash: string, meetId: number, inUniverse: (f: FollowRow) => boolean, follows: FollowRow[], nowIso: string): void {
  const remove = db.prepare('DELETE FROM follows WHERE device_hash = ? AND meet_id = ? AND kind = ? AND value = ?');
  for (const f of listDeviceFollows(db, deviceHash, meetId)) if (inUniverse(f)) remove.run(deviceHash, meetId, f.kind, f.value);
  const insert = db.prepare('INSERT OR IGNORE INTO follows (device_hash, meet_id, kind, value, created_at) VALUES (?, ?, ?, ?, ?)');
  for (const f of follows) insert.run(deviceHash, meetId, f.kind, f.value, nowIso);
}

// Suivis de ces participants, clubs et arbitres, par les appareils qui ont au moins un abonnement push.
export type FollowerTarget = { deviceHash: string; kind: FollowKind; value: string };

export function listSubscribedFollows(db: Db, meetId: number, targets: { participants: string[]; clubs: string[]; referees: string[] }): FollowerTarget[] {
  return all<FollowerTarget>(db, `SELECT f.device_hash AS deviceHash, f.kind, f.value FROM follows f
    WHERE f.meet_id = ?
      AND ((f.kind = 'participant' AND f.value IN (SELECT value FROM json_each(?)))
        OR (f.kind = 'club' AND f.value IN (SELECT value FROM json_each(?)))
        OR (f.kind = 'referee' AND f.value IN (SELECT value FROM json_each(?))))
      AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.device_hash = f.device_hash)`,
  meetId, JSON.stringify(targets.participants), JSON.stringify(targets.clubs), JSON.stringify(targets.referees));
}

export function listDevicesPushSubscriptions(db: Db, deviceHashes: string[]): (PushSubscriptionRow & { deviceHash: string })[] {
  if (deviceHashes.length === 0) return [];
  return all<PushSubscriptionRow & { deviceHash: string }>(db, `SELECT device_hash AS deviceHash, endpoint, p256dh, auth
    FROM push_subscriptions WHERE device_hash IN (SELECT value FROM json_each(?)) ORDER BY created_at`, JSON.stringify(deviceHashes));
}

// ---------- annonces de l'organisateur ----------

export type AnnouncementRow = { id: number; meetId: number; title: string; body: string; createdAt: string };
const ANNOUNCEMENT_COLS = 'id, meet_id AS meetId, title, body, created_at AS createdAt';

export function insertAnnouncement(db: Db, a: Omit<AnnouncementRow, 'id'>): AnnouncementRow {
  return one<AnnouncementRow>(db, `INSERT INTO announcements (meet_id, title, body, created_at) VALUES (?, ?, ?, ?)
    RETURNING ${ANNOUNCEMENT_COLS}`, a.meetId, a.title, a.body, a.createdAt) as AnnouncementRow;
}

// Plus récentes d'abord.
export function listMeetAnnouncements(db: Db, meetId: number, limit: number): AnnouncementRow[] {
  return all<AnnouncementRow>(db, `SELECT ${ANNOUNCEMENT_COLS} FROM announcements WHERE meet_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
    meetId, limit);
}

// Vrai si l'annonce existait dans ce regroupement.
export function deleteAnnouncement(db: Db, meetId: number, id: number): boolean {
  return Number(db.prepare('DELETE FROM announcements WHERE id = ? AND meet_id = ?').run(id, meetId).changes) === 1;
}

// Appareils qui suivent au moins un tireur, club ou arbitre du regroupement et ont un abonnement push.
export function listMeetSubscribedDevices(db: Db, meetId: number): string[] {
  return all<{ deviceHash: string }>(db, `SELECT DISTINCT f.device_hash AS deviceHash FROM follows f WHERE f.meet_id = ?
    AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.device_hash = f.device_hash) ORDER BY f.device_hash`, meetId).map((r) => r.deviceHash);
}

// ---------- purge ----------

// Suivis des regroupements dont toutes les épreuves sont clôturées depuis closedBefore au moins.
export function deleteFollowsOfClosedMeets(db: Db, closedBefore: string): number {
  return Number(db.prepare(`DELETE FROM follows WHERE meet_id IN (SELECT m.id FROM meets m
    WHERE EXISTS (SELECT 1 FROM competitions c WHERE c.meet_id = m.id)
      AND NOT EXISTS (SELECT 1 FROM competitions c WHERE c.meet_id = m.id AND (c.closed_at IS NULL OR c.closed_at > ?)))`)
    .run(closedBefore).changes);
}

// Appareils sans suivi et inactifs ; leurs abonnements push partent avec eux (ON DELETE CASCADE).
export function deleteIdleDevices(db: Db, seenBefore: string): number {
  return Number(db.prepare(`DELETE FROM devices WHERE last_seen_at <= ?
    AND NOT EXISTS (SELECT 1 FROM follows f WHERE f.device_hash = devices.token_hash)`).run(seenBefore).changes);
}
