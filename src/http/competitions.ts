import { Hono } from 'hono';
import type { Db } from '../db/index.ts';
import type { Push } from '../ports.ts';
import { AppError, InvalidInputError, NotFoundError } from '../usecases/context.ts';
import { importFile } from '../usecases/import.ts';
import { listMeets, removeCompetition, removeMeet, renameMeet, updateCompetition } from '../usecases/meets.ts';
import { type AuthEnv, requireUser } from './auth.ts';
import { jsonBody, noBody, str } from './validate.ts';

// Routes /api/admin : espace de l'organisateur connecté (cookie mg_session). Regroupements (meets), épreuves, import.

// background : reçoit les envois de notifications lancés après la réponse.
export type AdminDeps = { db: Db; now: () => Date; push: Push | undefined; background: (task: Promise<void>) => void };

// Types acceptés pour le fichier importé ; un formulaire d'un autre site ne peut envoyer aucun d'eux.
const IMPORT_TYPES = new Set(['application/xml', 'text/xml', 'application/octet-stream']);

const ID = /^[1-9]\d{0,15}$/;

function idOf(raw: string, what: string): number {
  const id = ID.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(id)) throw new NotFoundError(what);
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

  r.get('/meets', (c) => c.json({ meets: listMeets(base(), requireUser(c).id) }));

  r.patch('/meets/:id', async (c) => {
    const user = requireUser(c);
    const id = idOf(c.req.param('id'), 'compétition');
    const body = await jsonBody(c, ['title']);
    return c.json({ meet: renameMeet(base(), user.id, id, str(body.title, 'title')) });
  });

  r.delete('/meets/:id', async (c) => {
    const user = requireUser(c);
    const id = idOf(c.req.param('id'), 'compétition');
    await noBody(c);
    removeMeet(base(), user.id, id);
    return c.json({ ok: true });
  });

  r.patch('/competitions/:id', async (c) => {
    const user = requireUser(c);
    const id = idOf(c.req.param('id'), 'épreuve');
    const body = await jsonBody(c, ['closed', 'meetId']);
    if (body.closed !== undefined && typeof body.closed !== 'boolean') throw new InvalidInputError('closed');
    const meetId = body.meetId;
    if (meetId !== undefined && meetId !== 'new' && !(typeof meetId === 'number' && Number.isSafeInteger(meetId) && meetId > 0)) {
      throw new InvalidInputError('meetId');
    }
    const patch = { closed: body.closed as boolean | undefined, meetId: meetId as number | 'new' | undefined };
    return c.json({ competition: updateCompetition(base(), user.id, id, patch) });
  });

  r.delete('/competitions/:id', async (c) => {
    const user = requireUser(c);
    const id = idOf(c.req.param('id'), 'épreuve');
    await noBody(c);
    removeCompetition(base(), user.id, id);
    return c.json({ ok: true });
  });

  // Corps : octets bruts du fichier (limite MAX_IMPORT_BYTES posée dans app.ts). force=1 : accepte un fichier plus ancien.
  r.post('/import', async (c) => {
    const user = requireUser(c);
    const type = (c.req.header('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!IMPORT_TYPES.has(type)) throw new AppError('unsupported_media_type', 'fichier XML attendu');
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const { result, done } = importFile(base(), deps.push, user.id, bytes,
      { fileName: fileName(c.req.header('x-file-name')), force: c.req.query('force') === '1' });
    deps.background(done);
    return c.json(result);
  });

  return r;
}
