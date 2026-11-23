// Configuration lue une fois au démarrage, depuis l'environnement (.env en dev via --env-file-if-exists).

export type Config = {
  env: 'development' | 'production' | 'test';
  host: string;
  port: number;
  dbPath: string;
  siteUrl: string;     // origine publique, sans « / » final (liens envoyés, contrôle d'Origin)
  trustProxy: boolean; // derrière le reverse proxy : adresse du client lue dans X-Forwarded-For
  vapid: Vapid | null; // null : notifications désactivées
};

// Clés VAPID (base64url, générées par npm run vapid-keys) ; subject : contact transmis aux services push.
export type Vapid = { publicKey: string; privateKey: string; subject: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = env.NODE_ENV === 'production' || env.NODE_ENV === 'test' ? env.NODE_ENV : 'development';
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT invalide : ${env.PORT}`);
  let site: URL;
  try {
    site = new URL(env.SITE_URL || 'http://localhost:3000');
  } catch {
    throw new Error(`SITE_URL invalide : ${env.SITE_URL}`);
  }
  if (!['http:', 'https:'].includes(site.protocol) || site.pathname !== '/' || site.search || site.hash) {
    throw new Error(`SITE_URL doit être une origine (ex. https://paris.exemple.fr) : ${env.SITE_URL}`);
  }
  return {
    env: mode,
    host: env.HOST || '127.0.0.1',
    port,
    dbPath: env.DB_PATH || 'data/app.sqlite',
    siteUrl: site.origin,
    trustProxy: env.TRUST_PROXY === '1',
    vapid: loadVapid(env, site),
  };
}

function loadVapid(env: NodeJS.ProcessEnv, site: URL): Vapid | null {
  const pub = env.VAPID_PUBLIC_KEY || undefined;
  const priv = env.VAPID_PRIVATE_KEY || undefined;
  const subject = env.VAPID_SUBJECT || undefined;
  if (!pub && !priv) return null;
  if (!pub || !priv) throw new Error('VAPID_PUBLIC_KEY et VAPID_PRIVATE_KEY vont ensemble (npm run vapid-keys)');
  if (!/^[A-Za-z0-9_-]{87}$/.test(pub)) throw new Error('VAPID_PUBLIC_KEY invalide');
  if (!/^[A-Za-z0-9_-]{43}$/.test(priv)) throw new Error('VAPID_PRIVATE_KEY invalide');
  // Les services push exigent une adresse https: ou mailto: ; le site lui-même convient en https.
  const sub = subject ?? (site.protocol === 'https:' ? site.origin : 'mailto:notifications@localhost.invalid');
  if (!sub.startsWith('https://') && !sub.startsWith('mailto:')) throw new Error(`VAPID_SUBJECT doit commencer par https:// ou mailto: : ${sub}`);
  return { publicKey: pub, privateKey: priv, subject: sub };
}
