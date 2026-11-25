import { Hono } from 'hono';
import type { Push } from '../ports.ts';
import { InvalidInputError, NotFoundError } from '../usecases/context.ts';
import { MAX_FOLLOWS, type Scope, publicView, setFollows } from '../usecases/public.ts';
import { type DeviceDeps, currentDevice, ensureDevice } from './auth.ts';
import { jsonBody } from './validate.ts';

// Routes /api/c/:slug (regroupement) et /api/e/:slug (épreuve) : page publique, suivis de l'appareil anonyme (cookie mg_device).

export type PublicDeps = DeviceDeps & { push: Push | undefined };

// slug : 22 caractères base64url ; toute autre forme est introuvable sans requête en base.
const SLUG = /^[A-Za-z0-9_-]{22}$/;

function slugOf(raw: string): string {
  if (!SLUG.test(raw)) throw new NotFoundError('page');
  return raw;
}

function strings(raw: unknown, field: string): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_FOLLOWS || raw.some((x) => typeof x !== 'string' || x.length > 200)) throw new InvalidInputError(field);
  return raw as string[];
}

export function createPublicRoutes(deps: PublicDeps, scope: Scope): Hono {
  const r = new Hono();
  const base = () => ({ db: deps.db, now: deps.now() });

  r.get('/:slug', (c) => {
    const view = publicView(base(), scope, slugOf(c.req.param('slug')), currentDevice(c, deps));
    c.header('Cache-Control', 'no-store');
    return c.json({ ...view, push: { publicKey: deps.push?.publicKey ?? null } });
  });

  r.put('/:slug/follows', async (c) => {
    const slug = slugOf(c.req.param('slug'));
    const body = await jsonBody(c, ['participants', 'clubs', 'referees']);
    const input = {
      participants: strings(body.participants, 'participants'), clubs: strings(body.clubs, 'clubs'), referees: strings(body.referees, 'referees'),
    };
    c.header('Cache-Control', 'no-store');
    return c.json({ followed: setFollows(base(), scope, slug, () => ensureDevice(c, deps), input) });
  });

  return r;
}
