import { SESSION_TOUCH_MS, SESSION_TTL_MS, addMs, normalizeUsername, passwordLengthOk, usernameKey } from '../domain/accounts.ts';
import {
  type UserRow, deleteExpiredSessions, deleteSession, getAccountByKey, getSession, insertSession, touchSession,
} from '../infra/repos.ts';
import { newToken, tokenHash, tokenShape, verifyPassword } from '../infra/secrets.ts';
import { type Base, AppError, InvalidInputError, nowIso } from './context.ts';

// Connexion de l'organisateur et sessions. Les comptes se créent en ligne de commande (src/cli/create-admin.ts).

export type User = UserRow;

export const SESSION_TOKEN = tokenShape(32);

export type Opened = { user: User; token: string };

// Nouveau jeton à chaque appel (pas de fixation de session). Purge au passage les sessions expirées.
export function openSession(b: Base, userId: number): string {
  const token = newToken(32);
  const now = nowIso(b);
  deleteExpiredSessions(b.db, now);
  insertSession(b.db, tokenHash(token), userId, now, addMs(now, SESSION_TTL_MS));
  return token;
}

export type Resolved = { user: User; extended: boolean };

// Session valide → utilisateur. Durée glissante : prolongée au plus une fois par jour (extended = cookie à renvoyer).
export function resolveSession(b: Base, token: string): Resolved | null {
  if (!SESSION_TOKEN.test(token)) return null;
  const hash = tokenHash(token);
  const s = getSession(b.db, hash);
  if (!s) return null;
  const now = nowIso(b);
  if (s.expiresAt <= now) {
    deleteSession(b.db, hash);
    return null;
  }
  const extended = b.now.getTime() - Date.parse(s.lastSeenAt) >= SESSION_TOUCH_MS;
  if (extended) touchSession(b.db, hash, now, addMs(now, SESSION_TTL_MS));
  return { user: s.user, extended };
}

export function closeSession(b: Base, token: string): void {
  if (SESSION_TOKEN.test(token)) deleteSession(b.db, tokenHash(token));
}

// Même erreur, et même temps de calcul, que le compte existe ou non.
export async function login(b: Base, username: string, password: string): Promise<Opened> {
  const name = normalizeUsername(username);
  const account = name === null ? undefined : getAccountByKey(b.db, usernameKey(name));
  const ok = await verifyPassword(password, account?.pwHash ?? '!');
  if (!account || !ok) throw new AppError('invalid_credentials');
  return { user: { id: account.id, username: account.username }, token: openSession(b, account.id) };
}

export function checkPassword(password: string): void {
  if (!passwordLengthOk(password)) throw new InvalidInputError('password');
}
