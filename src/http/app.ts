import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { etag } from 'hono/etag';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { serveStatic } from '@hono/node-server/serve-static';
import { join } from 'node:path';
import type { Db } from '../db/index.ts';
import { AppError } from '../usecases/context.ts';

export const PUBLIC_DIR = join(import.meta.dirname, '..', '..', 'public');

// siteUrl : origine publique (contrôle d'Origin). production : Origin comparé à siteUrl seul.
export type AppDeps = { db: Db; now?: () => Date; siteUrl?: string; production?: boolean };

const STATUS: Record<string, ContentfulStatusCode> = {
  unauthorized: 401,
  forbidden: 403,
  invalid_input: 400,
  json_required: 400,
  invalid_json: 400,
  not_found: 404,
};

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Corps de requête JSON : refusé au-delà, avant lecture complète (RAM du conteneur limitée).
export const MAX_BODY_BYTES = 64 * 1024;

// En-têtes de sécurité propres à l'appli, sur toutes les réponses. Le reverse proxy ne garde que le transport (HTTPS, HSTS).
// CSP : scripts tous externes ; styles inline (attributs style des vues).
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
};
// Valeur par défaut seulement : une page dont l'adresse contient un secret pose no-referrer.
const DEFAULT_REFERRER_POLICY = 'strict-origin-when-cross-origin';

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const api = new Hono();
  const siteUrl = new URL(deps.siteUrl ?? 'http://localhost:3000').origin;
  const production = deps.production ?? false;

  app.use('*', async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) c.header(name, value);
    if (!c.res.headers.has('Referrer-Policy')) c.header('Referrer-Policy', DEFAULT_REFERRER_POLICY);
  });

  // CSRF : une écriture venant d'une autre origine est refusée.
  // Sans en-tête Origin (client hors navigateur), la requête passe : elle ne porte pas de cookie à l'insu de l'utilisateur.
  const originAllowed = (origin: string, c: Context) => {
    if (origin === siteUrl) return true;
    if (production) return false;
    try {
      return new URL(origin).host === new URL(c.req.url).host;
    } catch {
      return false;
    }
  };
  api.use('*', async (c, next) => {
    const origin = c.req.header('origin');
    if (UNSAFE_METHODS.has(c.req.method) && origin !== undefined && !originAllowed(origin, c)) {
      return c.json({ error: 'bad_origin' }, 403);
    }
    await next();
  });
  api.use('*', bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'payload_too_large' }, 413) }));
  api.get('/health', (c) => {
    deps.db.prepare('SELECT 1').get();
    return c.json({ ok: true });
  });

  app.route('/api', api);
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  // Fichiers statiques revalidés à chaque chargement (304 via ETag si inchangés) : sans Cache-Control, le navigateur
  // garde les modules JS selon sa propre heuristique et une mise à jour reste invisible après actualisation.
  app.use('/*', etag(), async (c, next) => {
    await next();
    if (c.res.ok) c.header('Cache-Control', 'no-cache');
  }, serveStatic({ root: PUBLIC_DIR }));

  app.onError((err, c) => {
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    if (err instanceof AppError) {
      const status = STATUS[err.code] ?? 500;
      if (status >= 500) console.error(err.message);
      return c.json({ error: err.code, ...err.details }, status);
    }
    console.error(err);
    return c.json({ error: 'internal' }, 500);
  });
  return app;
}
