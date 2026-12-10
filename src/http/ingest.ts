import { Hono } from 'hono';
import { resolveApiKey } from '../usecases/api-keys.ts';
import { AppError } from '../usecases/context.ts';
import { type AdminDeps, importRequest } from './competitions.ts';

// Route /api/ingest : import d'un fichier par un programme (script qui relaie les fichiers reçus par FTP…), authentifié par
// une clé de dépôt (Authorization: Bearer <clé>). Le cookie de session n'y est pas accepté. Même import, mêmes réponses que
// /api/admin/import ; le fichier rejoint les compétitions de l'organisateur de la clé.

const BEARER = /^Bearer ([A-Za-z0-9_-]+)$/;

export function createIngestRoutes(deps: AdminDeps): Hono {
  const r = new Hono();

  r.post('/', (c) => {
    const token = BEARER.exec(c.req.header('authorization') ?? '')?.[1];
    const user = token === undefined ? null : resolveApiKey({ db: deps.db, now: deps.now() }, token);
    if (token !== undefined && !user) {
      c.header('WWW-Authenticate', 'Bearer');
      throw new AppError('unauthorized', 'clé de dépôt invalide');
    }
    // Si aucune clé n'est fournie, user?.id vaut null (dépôt automatique anonyme)
    return importRequest(c, deps, user?.id ?? null);
  });

  return r;
}
