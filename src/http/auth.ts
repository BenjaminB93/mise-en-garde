import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Db } from '../db/index.ts';
import { DEVICE_TTL_MS, SESSION_TTL_MS, usernameKey } from '../domain/accounts.ts';
import { type User, closeSession, login, resolveSession } from '../usecases/auth.ts';
import { AppError } from '../usecases/context.ts';
import { createDevice, findDevice } from '../usecases/devices.ts';
import { type FailureLimiter, clientIp, counting, guard } from './rate-limit.ts';
import { jsonBody, noBody, str } from './validate.ts';

// Cookies : session de l'organisateur (mg_session) et appareil anonyme du spectateur (mg_device). Routes /api/auth.

export type Session = { user: User; token: string };
export type AuthEnv = { Variables: { session: Session | null } };

export type Limits = {
  loginUser: FailureLimiter;   // verrou du compte : 5 s après chaque échec
  loginIp: FailureLimiter;     // échecs de connexion par adresse, tous comptes confondus : 10 en 15 min
  newDevices: FailureLimiter;  // appareils anonymes créés par adresse : 20 par heure
};

// secureCookie : en production ou si SITE_URL est en https (en local, le site est servi en HTTP).
export type AuthDeps = { db: Db; now: () => Date; secureCookie: boolean; trustProxy: boolean; limits: Limits };

export const SESSION_COOKIE = 'mg_session';
export const DEVICE_COOKIE = 'mg_device';

const cookieBase = (secure: boolean) => ({ httpOnly: true, sameSite: 'Lax', path: '/', secure }) as const;
const hasSetCookie = (c: Context, name: string) => c.res.headers.getSetCookie().some((v) => v.startsWith(`${name}=`));

function setSessionCookie(c: Context, token: string, secure: boolean): void {
  setCookie(c, SESSION_COOKIE, token, { ...cookieBase(secure), maxAge: SESSION_TTL_MS / 1000 });
}

function clearSessionCookie(c: Context, secure: boolean): void {
  deleteCookie(c, SESSION_COOKIE, cookieBase(secure));
}

// Lit le cookie : session valide → c.var.session ; cookie périmé ou inconnu → effacé. Prolongée → cookie renvoyé.
// Un seul Set-Cookie mg_session par réponse : celui posé par la route (connexion, déconnexion) prime.
export function sessionMiddleware(deps: AuthDeps): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    let session: Session | null = null;
    let cookie: 'clear' | 'extend' | null = null;
    if (token !== undefined) {
      const r = resolveSession({ db: deps.db, now: deps.now() }, token);
      if (!r) cookie = 'clear';
      else {
        session = { user: r.user, token };
        if (r.extended) cookie = 'extend';
      }
    }
    c.set('session', session);
    await next();
    if (cookie === null || hasSetCookie(c, SESSION_COOKIE)) return;
    if (cookie === 'clear') clearSessionCookie(c, deps.secureCookie);
    else setSessionCookie(c, token as string, deps.secureCookie);
  };
}

// Organisateur connecté, sinon 401.
export function requireUser(c: Context<AuthEnv>): User {
  const session = c.get('session');
  if (!session) throw new AppError('unauthorized', 'connexion requise');
  return session.user;
}

export function createAuthRoutes(deps: AuthDeps): Hono<AuthEnv> {
  const r = new Hono<AuthEnv>();
  const base = () => ({ db: deps.db, now: deps.now() });

  // Ferme la session précédente éventuelle avant d'ouvrir la nouvelle.
  r.post('/login', async (c) => {
    const body = await jsonBody(c, ['username', 'password']);
    const username = str(body.username, 'username');
    const password = str(body.password, 'password');
    const b = base();
    const userKey = usernameKey(username).slice(0, 64);
    const checks: [FailureLimiter, string][] = [[deps.limits.loginUser, userKey], [deps.limits.loginIp, clientIp(c, deps.trustProxy)]];
    const opened = await counting(checks, b.now.getTime(), ['invalid_credentials'], () => login(b, username, password));
    deps.limits.loginUser.reset(userKey);
    const previous = c.get('session');
    if (previous) closeSession(b, previous.token);
    setSessionCookie(c, opened.token, deps.secureCookie);
    return c.json({ user: { username: opened.user.username } });
  });

  r.post('/logout', async (c) => {
    await noBody(c);
    const session = c.get('session');
    if (session) closeSession(base(), session.token);
    clearSessionCookie(c, deps.secureCookie);
    return c.body(null, 204);
  });

  r.get('/me', (c) => c.json({ user: { username: requireUser(c).username } }));

  return r;
}

// ---------- appareil anonyme ----------

export type DeviceDeps = { db: Db; now: () => Date; secureCookie: boolean; trustProxy: boolean; newDevices: FailureLimiter };

function setDeviceCookie(c: Context, token: string, secure: boolean): void {
  setCookie(c, DEVICE_COOKIE, token, { ...cookieBase(secure), maxAge: DEVICE_TTL_MS / 1000 });
}

// Appareil du cookie (hash), ou null : une lecture n'en crée pas. Cookie renouvelé au plus une fois par jour.
export function currentDevice(c: Context, deps: DeviceDeps): string | null {
  const token = getCookie(c, DEVICE_COOKIE);
  if (token === undefined) return null;
  const device = findDevice({ db: deps.db, now: deps.now() }, token);
  if (device?.touched && !hasSetCookie(c, DEVICE_COOKIE)) setDeviceCookie(c, token, deps.secureCookie);
  return device?.hash ?? null;
}

// Appareil du cookie, créé avec son cookie s'il est absent ou inconnu (écriture qui en a besoin). Créations limitées par adresse.
export function ensureDevice(c: Context, deps: DeviceDeps): string {
  const known = currentDevice(c, deps);
  if (known) return known;
  const now = deps.now();
  const ip = clientIp(c, deps.trustProxy);
  guard([[deps.newDevices, ip]], now.getTime());
  deps.newDevices.fail(ip, now.getTime());
  const { token, hash } = createDevice({ db: deps.db, now });
  setDeviceCookie(c, token, deps.secureCookie);
  return hash;
}
