import { type Db, openDb } from '../../src/db/index.ts';
import { migrate } from '../../src/db/migrate.ts';
import { usernameKey } from '../../src/domain/accounts.ts';
import { insertUser } from '../../src/infra/repos.ts';
import { openSession } from '../../src/usecases/auth.ts';

// Base de test, comptes et sessions écrits directement en base.

export function testDb(): Db {
  const db = openDb(':memory:');
  migrate(db);
  return db;
}

// pwHash '!' par défaut : le compte ne peut pas se connecter par mot de passe (session créée par sessionCookie).
export function addUser(db: Db, username: string, opts: { pwHash?: string; now?: string } = {}): number {
  return insertUser(db, { username, usernameKey: usernameKey(username), pwHash: opts.pwHash ?? '!', createdAt: opts.now ?? '2026-11-01T00:00:00.000Z' });
}

// En-tête Cookie d'une nouvelle session du compte.
export function sessionCookie(db: Db, userId: number, now: string): string {
  return `mg_session=${openSession({ db, now: new Date(now) }, userId)}`;
}
