import { addMs } from '../domain/accounts.ts';
import { deleteExpiredSessions, deleteFollowsOfClosedMeets, deleteIdleDevices } from '../infra/repos.ts';
import { type Base, nowIso } from './context.ts';

// Purge périodique : rien de ce qui concerne les spectateurs n'est gardé au-delà du nécessaire.

const DAY_MS = 86_400_000;
export const CLOSED_FOLLOWS_KEEP_MS = 7 * DAY_MS;   // suivis d'un regroupement dont toutes les épreuves sont clôturées
export const IDLE_DEVICE_KEEP_MS = 30 * DAY_MS;     // appareil sans suivi, depuis sa dernière visite

export function purge(b: Base): { follows: number; devices: number } {
  const now = nowIso(b);
  const follows = deleteFollowsOfClosedMeets(b.db, addMs(now, -CLOSED_FOLLOWS_KEEP_MS));
  const devices = deleteIdleDevices(b.db, addMs(now, -IDLE_DEVICE_KEEP_MS));
  deleteExpiredSessions(b.db, now);
  return { follows, devices };
}
