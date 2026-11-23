import { Hono } from 'hono';
import type { Push } from '../ports.ts';
import { InvalidInputError, NotFoundError } from '../usecases/context.ts';
import { checkSubscription, requirePush, sendTest, subscribe, unsubscribe } from '../usecases/push.ts';
import { type DeviceDeps, currentDevice, ensureDevice } from './auth.ts';
import { jsonBody, str } from './validate.ts';

// Routes /api/push : abonnements Web Push de l'appareil anonyme (cookie mg_device). push absent : notifications désactivées.

export type PushDeps = DeviceDeps & { push: Push | undefined };

export function createPushRoutes(deps: PushDeps): Hono {
  const r = new Hono();
  const base = () => ({ db: deps.db, now: deps.now() });

  r.get('/key', (c) => c.json({ publicKey: deps.push?.publicKey ?? null }));

  // Corps : PushSubscription.toJSON() du navigateur. Crée l'appareil (et son cookie) au besoin.
  r.post('/subscribe', async (c) => {
    requirePush(deps.push);
    const body = await jsonBody(c, ['endpoint', 'expirationTime', 'keys']);
    const keys = body.keys;
    if (keys === null || typeof keys !== 'object' || Array.isArray(keys)) throw new InvalidInputError('keys');
    const { p256dh, auth } = keys as Record<string, unknown>;
    const sub = { endpoint: str(body.endpoint, 'endpoint', 1000), p256dh: str(p256dh, 'keys', 200), auth: str(auth, 'keys', 100) };
    checkSubscription(sub);
    subscribe(base(), ensureDevice(c, deps), sub);
    return c.body(null, 204);
  });

  // Sans appareil connu, rien à désabonner : 204 quand même.
  r.post('/unsubscribe', async (c) => {
    const body = await jsonBody(c, ['endpoint']);
    const endpoint = str(body.endpoint, 'endpoint', 1000);
    const device = currentDevice(c, deps);
    if (device) unsubscribe(base(), device, endpoint);
    return c.body(null, 204);
  });

  r.post('/test', async (c) => {
    const push = requirePush(deps.push);
    const body = await jsonBody(c, ['endpoint']);
    const endpoint = str(body.endpoint, 'endpoint', 1000);
    const device = currentDevice(c, deps);
    if (!device) throw new NotFoundError('abonnement');
    return c.json(await sendTest(base(), push, device, endpoint));
  });

  return r;
}
