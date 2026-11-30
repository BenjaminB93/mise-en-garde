import {
  type ApiKeyRow, deleteApiKey, getApiKeyUser, insertApiKey, listUserApiKeys, touchApiKey, userApiKeyCount,
} from '../infra/repos.ts';
import { newToken, tokenHash, tokenShape } from '../infra/secrets.ts';
import type { User } from './auth.ts';
import { type Base, AppError, InvalidInputError, NotFoundError, nowIso } from './context.ts';

// Clés de dépôt : un programme qui en détient une importe des fichiers au nom de l'organisateur (POST /api/ingest), rien d'autre.
// La clé n'est montrée qu'à sa création ; seul son SHA-256 est stocké.

export const API_KEY = tokenShape(32);
export const API_KEYS_MAX = 20;
export const API_KEY_LABEL_MAX = 60;

export type ApiKeyView = ApiKeyRow;

export const listApiKeys = (b: Base, userId: number): ApiKeyView[] => listUserApiKeys(b.db, userId);

// Libellé : espaces réduits, 1 à API_KEY_LABEL_MAX caractères.
export function checkLabel(raw: string): string {
  const t = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (t.length === 0 || [...t].length > API_KEY_LABEL_MAX) throw new InvalidInputError('label');
  return t;
}

export function createApiKey(b: Base, userId: number, label: string): { key: ApiKeyView; token: string } {
  const clean = checkLabel(label);
  if (userApiKeyCount(b.db, userId) >= API_KEYS_MAX) throw new AppError('too_many_keys', 'trop de clés de dépôt', { max: API_KEYS_MAX });
  const token = newToken(32);
  return { key: insertApiKey(b.db, { userId, tokenHash: tokenHash(token), label: clean, createdAt: nowIso(b) }), token };
}

export function revokeApiKey(b: Base, userId: number, id: number): void {
  if (!deleteApiKey(b.db, userId, id)) throw new NotFoundError('clé');
}

// Organisateur de la clé, ou null ; date de dernier usage mise à jour.
export function resolveApiKey(b: Base, token: string): User | null {
  if (!API_KEY.test(token)) return null;
  const row = getApiKeyUser(b.db, tokenHash(token));
  if (!row) return null;
  touchApiKey(b.db, row.keyId, nowIso(b));
  return { id: row.id, username: row.username };
}
