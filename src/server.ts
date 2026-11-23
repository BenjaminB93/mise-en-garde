import { serve } from '@hono/node-server';
import { APP_INFO } from './app-info.ts';
import { loadConfig } from './config.ts';
import { openDb } from './db/index.ts';
import { migrate } from './db/migrate.ts';
import { createApp } from './http/app.ts';

const config = loadConfig();
const db = openDb(config.dbPath);
const applied = migrate(db);
if (applied.length) console.log(`migrations appliquées : ${applied.join(', ')}`);

if (config.env === 'production' && !config.siteUrl.startsWith('https://')) console.warn(`SITE_URL n'est pas en HTTPS : ${config.siteUrl}`);
if (config.env !== 'production' && config.siteUrl.startsWith('https://')) console.warn(`SITE_URL est en HTTPS mais NODE_ENV n'est pas production (${config.env}) : mettre NODE_ENV=production.`);

const app = createApp({ db, siteUrl: config.siteUrl, production: config.env === 'production' });

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`Mise en garde ${APP_INFO.version} : écoute sur http://${info.address}:${info.port} (${config.env})`);
});

// Arrêt : plus de nouvelle connexion, les requêtes en cours finissent. Au plus tard après SHUTDOWN_MS (Docker tue à 10 s),
// sortie forcée. Un second signal sort tout de suite.
const SHUTDOWN_MS = 8000;
let stopping = false;
function exit(code: number): void {
  db.close();
  process.exit(code);
}
function shutdown(): void {
  if (stopping) return exit(1);
  stopping = true;
  setTimeout(() => {
    console.warn(`arrêt forcé après ${SHUTDOWN_MS / 1000} s : requête encore en cours`);
    exit(1);
  }, SHUTDOWN_MS).unref();
  server.close(() => exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
