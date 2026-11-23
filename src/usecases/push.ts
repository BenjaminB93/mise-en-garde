import { TEST_PAYLOAD, isPushEndpoint, isPushKeys } from '../domain/notifications.ts';
import { deleteDevicePushSubscription, deletePushEndpoint, getPushSubscription, upsertPushSubscription } from '../infra/repos.ts';
import type { Push, PushResult, PushTarget } from '../ports.ts';
import { type Base, AppError, InvalidInputError, NotFoundError, nowIso } from './context.ts';

// Abonnements push d'un appareil anonyme (devices.token_hash).

export class PushUnavailableError extends AppError {
  constructor() { super('push_unavailable', 'notifications non configurées (clés VAPID absentes)'); }
}

export function requirePush(push: Push | undefined): Push {
  if (!push) throw new PushUnavailableError();
  return push;
}

// À appeler avant de créer l'appareil : un abonnement invalide ne laisse pas d'appareil orphelin.
export function checkSubscription(sub: PushTarget): void {
  if (!isPushEndpoint(sub.endpoint)) throw new InvalidInputError('endpoint');
  if (!isPushKeys(sub.p256dh, sub.auth)) throw new InvalidInputError('keys');
}

// Idempotent ; un endpoint déjà enregistré par un autre appareil (même navigateur, autre cookie) passe à l'appareil courant.
export function subscribe(b: Base, deviceHash: string, sub: PushTarget): void {
  checkSubscription(sub);
  upsertPushSubscription(b.db, { ...sub, deviceHash, nowIso: nowIso(b) });
}

// Idempotent : un endpoint inconnu ou d'un autre appareil ne change rien.
export function unsubscribe(b: Base, deviceHash: string, endpoint: string): void {
  deleteDevicePushSubscription(b.db, deviceHash, endpoint);
}

// Notification de test vers un abonnement de l'appareil. gone : l'abonnement est supprimé (le client se réabonne).
export async function sendTest(b: Base, push: Push, deviceHash: string, endpoint: string): Promise<{ result: PushResult }> {
  const sub = getPushSubscription(b.db, deviceHash, endpoint);
  if (!sub) throw new NotFoundError('abonnement');
  const result = await push.send(sub, TEST_PAYLOAD);
  if (result === 'gone') deletePushEndpoint(b.db, endpoint);
  return { result };
}
