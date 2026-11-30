import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { etag } from 'hono/etag';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { serveStatic } from '@hono/node-server/serve-static';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from '../db/index.ts';
import { APP_INFO } from '../app-info.ts';
import { HashBusyError } from '../infra/secrets.ts';
import type { Push } from '../ports.ts';
import { AppError } from '../usecases/context.ts';
import { MAX_IMPORT_BYTES } from '../usecases/import.ts';
import { type AuthEnv, type Limits, createAuthRoutes, sessionMiddleware } from './auth.ts';
import { createAdminRoutes } from './competitions.ts';
import { renderHelpPage } from './help-page.ts';
import { createIngestRoutes } from './ingest.ts';
import { createPublicRoutes } from './public.ts';
import { createPushRoutes } from './push.ts';
import { TooManyAttemptsError, defaultLimits } from './rate-limit.ts';

export const PUBLIC_DIR = join(import.meta.dirname, '..', '..', 'public');

// siteUrl : origine publique (contrôle d'Origin) ; en https, cookies Secure. production : cookies Secure, Origin comparé à siteUrl seul.
// push absent : notifications désactivées. trustProxy : l'adresse du client est lue dans X-Forwarded-For (derrière le reverse proxy).
// background : reçoit les envois de notifications lancés après la réponse (les tests les attendent).
export type AppDeps = {
  db: Db; push?: Push; now?: () => Date; siteUrl?: string; production?: boolean; trustProxy?: boolean; limits?: Limits;
  background?: (task: Promise<void>) => void;
};

const STATUS: Record<string, ContentfulStatusCode> = {
  unauthorized: 401,
  invalid_credentials: 401,
  forbidden: 403,
  invalid_input: 400,
  json_required: 400,
  invalid_json: 400,
  not_found: 404,
  older_file: 409,
  closed: 409,
  invalid_xml: 400,
  unsupported_format: 400,
  unsupported_media_type: 415,
  too_many_attempts: 429,
  too_many_keys: 409,
  push_unavailable: 503,
};

// Routes d'import de fichier : seules à dépasser la limite des corps JSON.
const IMPORT_PATHS = new Set(['/api/admin/import', '/api/ingest']);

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
  const api = new Hono<AuthEnv>();
  const now = deps.now ?? (() => new Date());
  const siteUrl = new URL(deps.siteUrl ?? 'http://localhost:3000').origin;
  const production = deps.production ?? false;
  const secureCookie = production || siteUrl.startsWith('https:');
  const auth = { db: deps.db, now, secureCookie, trustProxy: deps.trustProxy ?? false, limits: deps.limits ?? defaultLimits() };
  const devices = { db: deps.db, now, secureCookie, trustProxy: auth.trustProxy, newDevices: auth.limits.newDevices };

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
  const tooLarge = (c: Context) => c.json({ error: 'payload_too_large' }, 413);
  const jsonLimit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge });
  const importLimit = bodyLimit({ maxSize: MAX_IMPORT_BYTES, onError: tooLarge });
  api.use('*', (c, next) => (IMPORT_PATHS.has(c.req.path) ? importLimit : jsonLimit)(c, next));
  api.get('/health', (c) => {
    deps.db.prepare('SELECT 1').get();
    return c.json({ ok: true });
  });
  api.use('*', sessionMiddleware(auth));
  api.route('/auth', createAuthRoutes(auth));
  api.route('/push', createPushRoutes({ ...devices, push: deps.push }));
  const background = deps.background ?? ((task: Promise<void>) => { void task; });
  const admin = { db: deps.db, now, push: deps.push, background };
  api.route('/admin', createAdminRoutes(admin));
  api.route('/ingest', createIngestRoutes(admin));
  api.route('/c', createPublicRoutes({ ...devices, push: deps.push }, 'meet'));
  api.route('/e', createPublicRoutes({ ...devices, push: deps.push }, 'competition'));

  app.route('/api', api);
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  // Pages publiques d'une compétition (/c) et d'une épreuve (/e) : le slug, secret, est dans l'adresse ; jamais transmis en Referer.
  const publicPage = async (c: Context) => {
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-cache');
    return c.html(await readFile(join(PUBLIC_DIR, 'index.html'), 'utf8'));
  };
  for (const prefix of ['/c', '/e']) {
    app.get(`${prefix}/:slug`, publicPage);
    app.get(`${prefix}/:slug/`, publicPage);
  }

  // Aide et « À propos », pour tous : générée une fois au démarrage.
  const help = renderHelpPage(APP_INFO);
  app.get('/aide', (c) => {
    c.header('Cache-Control', 'no-cache');
    return c.html(help);
  });

  // Fichiers statiques revalidés à chaque chargement (304 via ETag si inchangés) : sans Cache-Control, le navigateur
  // garde les modules JS selon sa propre heuristique et une mise à jour reste invisible après actualisation.
  app.use('/*', etag(), async (c, next) => {
    await next();
    if (c.res.ok) c.header('Cache-Control', 'no-cache');
  }, serveStatic({ root: PUBLIC_DIR }));

  app.onError((thrown, c) => {
    // File de calculs scrypt pleine : même réponse qu'une limitation, à retenter tout de suite.
    const err = thrown instanceof HashBusyError ? new TooManyAttemptsError(1) : thrown;
    if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
    if (err instanceof AppError) {
      const status = STATUS[err.code] ?? 500;
      if (status >= 500) console.error(err.message);
      if (err instanceof TooManyAttemptsError) c.header('Retry-After', String(err.retryAfter));
      return c.json({ error: err.code, ...err.details }, status);
    }
    console.error(err);
    return c.json({ error: 'internal' }, 500);
  });
  return app;
}
