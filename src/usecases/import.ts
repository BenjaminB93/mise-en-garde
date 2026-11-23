import { transaction } from '../db/index.ts';
import { type Kind, type Snapshot, finishedMatchCount } from '../domain/competition.ts';
import { deriveEvents, feedRanks } from '../domain/events.ts';
import { ImportFormatError, parseFieXml } from '../domain/fie-xml.ts';
import { decodeXmlBytes } from '../domain/text-decoding.ts';
import { insertEventIfNew, insertImport, updateCompetitionSnapshot } from '../infra/repos.ts';
import type { Push } from '../ports.ts';
import { ClosedError, ownedCompetition, participantCount, readSnapshot } from './competitions.ts';
import { type Base, AppError, nowIso } from './context.ts';
import { notifyEvents } from './notify.ts';

// Import d'un fichier XML FIE : nouvel état de la compétition, événements jamais émis, puis notifications hors transaction.

export const MAX_IMPORT_BYTES = 8 * 1024 * 1024;

// title : titre du fichier (celui de la compétition, choisi par l'organisateur, ne change pas).
export type ImportSummary = {
  kind: Kind; title: string; participants: number; pools: number; brackets: number;
  finishedMatches: number; newEvents: number; notifiedDevices: number;
};

// Le fichier a moins de matchs finis que l'état courant, ou aucune poule ni aucun tableau alors que l'état courant en a
// (fichier d'inscriptions réimporté) : probablement une ancienne sauvegarde.
export class OlderFileError extends AppError {
  constructor(current: number, incoming: number) {
    super('older_file', 'fichier plus ancien que l\'état courant', { current, incoming });
  }
}

// done : fin des envois de notifications, à ne pas attendre avant de répondre.
export function importFile(b: Base, push: Push | undefined, ownerId: number, competitionId: number, bytes: Uint8Array,
  opts: { fileName: string | null; force: boolean }): { summary: ImportSummary; done: Promise<void> } {
  const row = ownedCompetition(b, ownerId, competitionId);
  if (row.closedAt !== null) throw new ClosedError();

  let snapshot;
  try {
    snapshot = parseFieXml(decodeXmlBytes(bytes));
  } catch (err) {
    if (err instanceof ImportFormatError) throw new AppError(err.code, err.message, { message: err.message });
    throw err;
  }
  const incoming = finishedMatchCount(snapshot);
  const current = readSnapshot(row);
  if (current && !opts.force && (incoming < finishedMatchCount(current) || (!hasPhases(snapshot) && hasPhases(current)))) {
    throw new OlderFileError(finishedMatchCount(current), incoming);
  }

  const now = nowIso(b);
  // Une milliseconde par rang : le fil (created_at décroissant) suit feedRanks pour les événements d'un même import.
  const events = deriveEvents(snapshot);
  const stamps = feedRanks(events).map((r) => new Date(b.now.getTime() + r).toISOString());
  const fresh = transaction(b.db, () => {
    updateCompetitionSnapshot(b.db, row.id, JSON.stringify(snapshot), now);
    const added = events.filter((e, i) => insertEventIfNew(b.db, row.id, e, stamps[i] as string));
    insertImport(b.db, { competitionId: row.id, importedAt: now, fileName: opts.fileName, finishedMatches: incoming, newEvents: added.length });
    return added;
  });

  const fanout = notifyEvents(b, push, row, snapshot, fresh);
  return {
    summary: {
      kind: snapshot.kind, title: snapshot.title, participants: participantCount(snapshot), pools: snapshot.pools.length,
      brackets: snapshot.brackets.length, finishedMatches: incoming, newEvents: fresh.length, notifiedDevices: fanout.devices,
    },
    done: fanout.done,
  };
}

const hasPhases = (s: Snapshot) => s.pools.length > 0 || s.brackets.length > 0;
