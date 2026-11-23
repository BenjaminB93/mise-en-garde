import { Hono } from 'hono';
import type { Db } from '../db/index.ts';
import type { Push } from '../ports.ts';
import { createCompetition, listCompetitions, removeCompetition, updateCompetition } from '../usecases/competitions.ts';
import { AppError, InvalidInputError, NotFoundError } from '../usecases/context.ts';
import { importFile } from '../usecases/import.ts';
import { type AuthEnv, requireUser } from './auth.ts';
import { jsonBody, noBody, str } from './validate.ts';

// Routes /api/admin/competitions : espace de l'organisateur connecté (cookie mg_session).

// background : reçoit les envois de notifications lancés après la réponse.
export type AdminDeps = { db: Db; now: () => Date; push: Push | undefined; background: (task: Promise<void>) => void };

// Types acceptés pour le fichier importé ; un formulaire d'un autre site ne peut envoyer aucun d'eux.
const IMPORT_TYPES = new Set(['application/xml', 'text/xml', 'application/octet-stream']);

function competitionId(raw: string): number {
  const id = /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(id)) throw new NotFoundError('compétition');
  return id;
}

// En-tête X-File-Name URL-encodé ; illisible → ignoré.
function fileName(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  try {
    const name = decodeURIComponent(raw).replace(/[\p{Cc}]/gu, '').trim().slice(0, 255);
    return name === '' ? null : name;
  } catch {
    return null;
  }
}

export function createAdminRoutes(deps: AdminDeps): Hono<AuthEnv> {
  const r = new Hono<AuthEnv>();
  const base = () => ({ db: deps.db, now: deps.now() });

  r.get('/', (c) => c.json({ competitions: listCompetitions(base(), requireUser(c).id) }));

  r.post('/', async (c) => {
    const user = requireUser(c);
    const body = await jsonBody(c, ['title']);
    return c.json({ competition: createCompetition(base(), user.id, str(body.title, 'title')) }, 201);
  });

  r.patch('/:id', async (c) => {
    const user = requireUser(c);
    const id = competitionId(c.req.param('id'));
    const body = await jsonBody(c, ['title', 'closed']);
    if (body.closed !== undefined && typeof body.closed !== 'boolean') throw new InvalidInputError('closed');
    const patch = { title: body.title === undefined ? undefined : str(body.title, 'title'), closed: body.closed as boolean | undefined };
    return c.json({ competition: updateCompetition(base(), user.id, id, patch) });
  });

  r.delete('/:id', async (c) => {
    const user = requireUser(c);
    const id = competitionId(c.req.param('id'));
    await noBody(c);
    removeCompetition(base(), user.id, id);
    return c.json({ ok: true });
  });

  // Corps : octets bruts du fichier (limite MAX_IMPORT_BYTES posée dans app.ts). force=1 : accepte un fichier plus ancien.
  r.post('/:id/import', async (c) => {
    const user = requireUser(c);
    const id = competitionId(c.req.param('id'));
    const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!IMPORT_TYPES.has(type)) throw new AppError('unsupported_media_type', 'fichier XML attendu');
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const { summary, done } = importFile(base(), deps.push, user.id, id, bytes,
      { fileName: fileName(c.req.header('x-file-name')), force: c.req.query('force') === '1' });
    deps.background(done);
    return c.json({ summary });
  });

  return r;
}
