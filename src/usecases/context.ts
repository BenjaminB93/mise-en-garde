import type { Db } from '../db/index.ts';

// Contexte d'une action : l'instant now est figé pour toute l'action.
export type Base = { db: Db; now: Date };

export const nowIso = (ctx: Base) => ctx.now.toISOString();

// Erreurs métier ; la couche HTTP les traduit en codes de statut. details est ajouté au corps de la réponse.
export class AppError extends Error {
  readonly code: string;
  readonly details: Record<string, string | number>;
  constructor(code: string, message?: string, details: Record<string, string | number> = {}) {
    super(message ?? code);
    this.code = code;
    this.details = details;
  }
}
export class NotFoundError extends AppError {
  constructor(what: string) { super('not_found', `${what} introuvable`); }
}
export class InvalidInputError extends AppError {
  readonly field: string;
  constructor(field: string) {
    super('invalid_input', `entrée invalide : ${field}`, { field });
    this.field = field;
  }
}
export class ForbiddenError extends AppError {
  constructor() { super('forbidden', 'rôle insuffisant'); }
}
