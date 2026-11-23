import { type Kind, type Snapshot, finishedMatchCount } from '../domain/competition.ts';
import {
  type CompetitionRow, competitionCounts, deleteCompetition, getCompetition, insertCompetition, listOwnerCompetitions,
  updateCompetitionClosed, updateCompetitionTitle,
} from '../infra/repos.ts';
import { newSalt, newToken } from '../infra/secrets.ts';
import { type Base, AppError, InvalidInputError, NotFoundError, nowIso } from './context.ts';

// Compétitions de l'organisateur : création, liste, renommage, clôture, suppression. Chacun ne voit que les siennes.

export const TITLE_MAX = 120;

export type CompetitionView = {
  id: number; slug: string; title: string; kind: Kind | null;
  importedAt: string | null; closedAt: string | null; createdAt: string;
  stats: { participants: number; finishedMatches: number; events: number; followers: number };
};

export class ClosedError extends AppError {
  constructor() { super('closed', 'compétition clôturée'); }
}

export const readSnapshot = (row: CompetitionRow): Snapshot | null => (row.snapshot === null ? null : JSON.parse(row.snapshot) as Snapshot);

export function participantCount(s: Snapshot): number {
  return s.kind === 'equipes' ? s.teams.length : s.fencers.length;
}

// Espaces de bord retirés, espaces internes réduits ; 1 à TITLE_MAX caractères.
function checkTitle(raw: string): string {
  const t = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (t.length === 0 || [...t].length > TITLE_MAX) throw new InvalidInputError('title');
  return t;
}

export function competitionView(b: Base, row: CompetitionRow): CompetitionView {
  const s = readSnapshot(row);
  const counts = competitionCounts(b.db, row.id);
  return {
    id: row.id, slug: row.slug, title: row.title, kind: s?.kind ?? null,
    importedAt: row.importedAt, closedAt: row.closedAt, createdAt: row.createdAt,
    stats: { participants: s ? participantCount(s) : 0, finishedMatches: s ? finishedMatchCount(s) : 0, ...counts },
  };
}

// Compétition de l'organisateur ; celle d'un autre est introuvable.
export function ownedCompetition(b: Base, ownerId: number, id: number): CompetitionRow {
  const row = getCompetition(b.db, id);
  if (!row || row.ownerId !== ownerId) throw new NotFoundError('compétition');
  return row;
}

export function listCompetitions(b: Base, ownerId: number): CompetitionView[] {
  return listOwnerCompetitions(b.db, ownerId).map((row) => competitionView(b, row));
}

// slug : 128 bits aléatoires (22 caractères base64url), partie secrète du lien public.
export function createCompetition(b: Base, ownerId: number, title: string): CompetitionView {
  const id = insertCompetition(b.db, { ownerId, slug: newToken(16), salt: newSalt(), title: checkTitle(title), createdAt: nowIso(b) });
  return competitionView(b, getCompetition(b.db, id) as CompetitionRow);
}

// closed : true clôture (date conservée si déjà clôturée), false rouvre.
export function updateCompetition(b: Base, ownerId: number, id: number, patch: { title?: string; closed?: boolean }): CompetitionView {
  const row = ownedCompetition(b, ownerId, id);
  if (patch.title !== undefined) updateCompetitionTitle(b.db, id, checkTitle(patch.title));
  if (patch.closed === true && row.closedAt === null) updateCompetitionClosed(b.db, id, nowIso(b));
  if (patch.closed === false) updateCompetitionClosed(b.db, id, null);
  return competitionView(b, getCompetition(b.db, id) as CompetitionRow);
}

export function removeCompetition(b: Base, ownerId: number, id: number): void {
  ownedCompetition(b, ownerId, id);
  deleteCompetition(b.db, id);
}
