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
    const auth = c.req.header('authorization');
    if (auth !== undefined) {
      const token = BEARER.exec(auth)?.[1];
      const user = token === undefined ? null : resolveApiKey({ db: deps.db, now: deps.now() }, token);
      if (!user) {
        c.header('WWW-Authenticate', 'Bearer');
        throw new AppError('unauthorized', 'clé de dépôt invalide');
      }
      return importRequest(c, deps, user.id);
    }
    return importRequest(c, deps, null);
  });

  return r;
}
