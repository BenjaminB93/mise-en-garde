import { type Kind, type Snapshot, finishedMatchCount } from '../domain/competition.ts';
import { type CompetitionRow, type MeetRow, competitionEventCount, getCompetition, getMeet } from '../infra/repos.ts';
import { type Base, AppError, InvalidInputError, NotFoundError } from './context.ts';

// Épreuves de l'organisateur : lecture, vue d'administration. Chacun ne voit que les siennes et ses compétitions (ownedCompetition, ownedMeet).

export const TITLE_MAX = 120;

// title : libellé calculé (« Épée hommes M15 ») ; fileTitle : titre du fichier.
export type CompetitionView = {
  id: number; slug: string; title: string; fileTitle: string; kind: Kind; date: string | null;
  importedAt: string; closedAt: string | null; placedManually: boolean;
  stats: { participants: number; finishedMatches: number; events: number };
};

export class ClosedError extends AppError {
  constructor(competitionId: number) { super('closed', 'épreuve clôturée', { competitionId }); }
}

export const readSnapshot = (row: CompetitionRow): Snapshot => JSON.parse(row.snapshot) as Snapshot;

export function participantCount(s: Snapshot): number {
  return s.kind === 'equipes' ? s.teams.length : s.fencers.length;
}

// Espaces de bord retirés, espaces internes réduits ; 1 à TITLE_MAX caractères.
export function checkTitle(raw: string, field = 'title'): string {
  const t = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (t.length === 0 || [...t].length > TITLE_MAX) throw new InvalidInputError(field);
  return t;
}

export function competitionView(b: Base, row: CompetitionRow): CompetitionView {
  const s = readSnapshot(row);
  return {
    id: row.id, slug: row.slug, title: row.title, fileTitle: s.title, kind: s.kind, date: s.date,
    importedAt: row.importedAt, closedAt: row.closedAt, placedManually: row.placedManually,
    stats: { participants: participantCount(s), finishedMatches: finishedMatchCount(s), events: competitionEventCount(b.db, row.id) },
  };
}

// Épreuve de l'organisateur ; celle d'un autre est introuvable.
export function ownedCompetition(b: Base, ownerId: number, id: number): CompetitionRow {
  const row = getCompetition(b.db, id);
  if (!row || row.ownerId !== ownerId) throw new NotFoundError('épreuve');
  return row;
}

// Regroupement de l'organisateur ; celui d'un autre est introuvable.
export function ownedMeet(b: Base, ownerId: number, id: number): MeetRow {
  const row = getMeet(b.db, id);
  if (!row || row.ownerId !== ownerId) throw new NotFoundError('compétition');
  return row;
}

export const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title, 'fr');
