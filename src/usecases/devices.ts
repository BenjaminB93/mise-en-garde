import { DEVICE_TOUCH_MS } from '../domain/accounts.ts';
import { getDevice, insertDevice, touchDevice } from '../infra/repos.ts';
import { newToken, tokenHash, tokenShape } from '../infra/secrets.ts';
import { type Base, nowIso } from './context.ts';

// Appareil anonyme d'un spectateur : un jeton aléatoire (cookie), seul son SHA-256 est stocké. Aucune donnée personnelle.

const DEVICE_TOKEN = tokenShape(32);

// hash : clé de l'appareil en base (devices.token_hash). touched : last_seen_at mis à jour (cookie à renouveler).
export type Device = { hash: string; touched: boolean };

// Appareil connu d'après son jeton, ou null. last_seen_at est mis à jour au plus une fois par jour.
export function findDevice(b: Base, token: string): Device | null {
  if (!DEVICE_TOKEN.test(token)) return null;
  const hash = tokenHash(token);
  const d = getDevice(b.db, hash);
  if (!d) return null;
  const touched = b.now.getTime() - Date.parse(d.lastSeenAt) >= DEVICE_TOUCH_MS;
  if (touched) touchDevice(b.db, hash, nowIso(b));
  return { hash, touched };
}

// Nouvel appareil : jeton neuf, jamais celui proposé par le client.
export function createDevice(b: Base): { token: string; hash: string } {
  const token = newToken(32);
  const hash = tokenHash(token);
  insertDevice(b.db, hash, nowIso(b));
  return { token, hash };
}
