import type { Context } from 'hono';
import { AppError, InvalidInputError } from '../usecases/context.ts';

// Validation stricte des entrées HTTP. Toute erreur lève InvalidInputError (→ 400).

// Corps JSON objet obligatoire sur les écritures (Content-Type application/json : protège aussi des formulaires d'autres sites).
export async function jsonBody(c: Context, allowedKeys: readonly string[]): Promise<Record<string, unknown>> {
  if (!/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) throw new AppError('json_required', 'corps JSON requis');
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    throw new AppError('invalid_json', 'JSON invalide');
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new AppError('invalid_json', 'objet JSON attendu');
  for (const key of Object.keys(body)) if (!allowedKeys.includes(key)) throw new InvalidInputError(key);
  return body as Record<string, unknown>;
}

// Chaîne dans un corps JSON, longueur bornée (les règles métier sont vérifiées plus loin).
export function str(raw: unknown, field: string, max = 1000): string {
  if (typeof raw !== 'string' || raw.length > max) throw new InvalidInputError(field);
  return raw;
}

// Écriture sans paramètre : corps absent, ou objet JSON vide.
export async function noBody(c: Context): Promise<void> {
  if (c.req.header('content-type') === undefined && (await c.req.text()) === '') return;
  await jsonBody(c, []);
}
