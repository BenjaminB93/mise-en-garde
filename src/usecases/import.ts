import { transaction } from '../db/index.ts';
import { type Kind, type Snapshot, finishedMatchCount } from '../domain/competition.ts';
import { deriveEvents, feedRanks } from '../domain/events.ts';
import { ImportFormatError, parseFieXml } from '../domain/fie-xml.ts';
import { competitionTitle, identityKey } from '../domain/meets.ts';
import { decodeXmlBytes } from '../domain/text-decoding.ts';
import {
  type CompetitionRow, type MeetRow, getCompetition, getCompetitionByIdentity, getMeet, insertCompetition, insertEventIfNew, insertImport,
  updateCompetitionImport,
} from '../infra/repos.ts';
import { newToken } from '../infra/secrets.ts';
import type { Push } from '../ports.ts';
import { ClosedError, participantCount, readSnapshot } from './competitions.ts';
import { type Base, AppError, nowIso } from './context.ts';
import { placeImported, refreshMeet } from './meets.ts';
import { notifyEvents } from './notify.ts';

// Import d'un fichier XML FIE : l'épreuve est retrouvée par son identité (identity_key) ou créée, placée dans un regroupement,
// son état remplacé ; les événements jamais émis sont enregistrés, puis notifiés hors transaction.

export const MAX_IMPORT_BYTES = 8 * 1024 * 1024;

// title : titre du fichier.
export type ImportSummary = {
  kind: Kind; title: string; participants: number; pools: number; brackets: number;
  finishedMatches: number; newEvents: number; notifiedDevices: number;
};

export type ImportResult = {
  action: 'created' | 'updated';
  meet: { id: number; slug: string; title: string };
  competition: { id: number; slug: string; title: string };
  summary: ImportSummary;
};

// Le fichier a moins de matchs finis que l'état courant, ou aucune poule ni aucun tableau alors que l'état courant en a
// (fichier d'inscriptions réimporté) : probablement une ancienne sauvegarde.
export class OlderFileError extends AppError {
  constructor(current: number, incoming: number, competitionId: number) {
    super('older_file', 'fichier plus ancien que l\'état courant', { current, incoming, competitionId });
  }
}

function parse(bytes: Uint8Array): Snapshot {
  try {
    return parseFieXml(decodeXmlBytes(bytes));
  } catch (err) {
    if (err instanceof ImportFormatError) throw new AppError(err.code, err.message, { message: err.message });
    throw err;
  }
}

// done : fin des envois de notifications, à ne pas attendre avant de répondre.
export function importFile(b: Base, push: Push | undefined, ownerId: number, bytes: Uint8Array,
  opts: { fileName: string | null; force: boolean }): { result: ImportResult; done: Promise<void> } {
  const snapshot = parse(bytes);
  const identity = identityKey(snapshot);
  const existing = getCompetitionByIdentity(b.db, ownerId, identity) ?? null;
  const incoming = finishedMatchCount(snapshot);
  if (existing) {
    if (existing.closedAt !== null) throw new ClosedError(existing.id);
    const current = readSnapshot(existing);
    if (!opts.force && (incoming < finishedMatchCount(current) || (!hasPhases(snapshot) && hasPhases(current)))) {
      throw new OlderFileError(finishedMatchCount(current), incoming, existing.id);
    }
  }

  const now = nowIso(b);
  const title = competitionTitle(snapshot);
  // Une milliseconde par rang : le fil (created_at décroissant) suit feedRanks pour les événements d'un même import.
  const events = deriveEvents(snapshot);
  const stamps = feedRanks(events).map((r) => new Date(b.now.getTime() + r).toISOString());
  const { competition, meet, fresh } = transaction(b.db, () => {
    let id: number;
    if (existing) {
      id = existing.id;
      updateCompetitionImport(b.db, id, { title, snapshot: JSON.stringify(snapshot), importedAt: now });
      placeImported(b, ownerId, existing, snapshot);
    } else {
      const meetId = placeImported(b, ownerId, null, snapshot);
      id = insertCompetition(b.db, {
        ownerId, meetId, slug: newToken(16), title, identityKey: identity, snapshot: JSON.stringify(snapshot), importedAt: now, createdAt: now,
      });
    }
    const competition = getCompetition(b.db, id) as CompetitionRow;
    refreshMeet(b, competition.meetId, snapshot);
    const added = events.filter((e, i) => insertEventIfNew(b.db, id, e, stamps[i] as string));
    insertImport(b.db, { competitionId: id, importedAt: now, fileName: opts.fileName, finishedMatches: incoming, newEvents: added.length });
    return { competition, meet: getMeet(b.db, competition.meetId) as MeetRow, fresh: added };
  });

  const fanout = notifyEvents(b, push, meet, competition, snapshot, fresh);
  return {
    result: {
      action: existing ? 'updated' : 'created',
      meet: { id: meet.id, slug: meet.slug, title: meet.title },
      competition: { id: competition.id, slug: competition.slug, title: competition.title },
      summary: {
        kind: snapshot.kind, title: snapshot.title, participants: participantCount(snapshot), pools: snapshot.pools.length,
        brackets: snapshot.brackets.length, finishedMatches: incoming, newEvents: fresh.length, notifiedDevices: fanout.devices,
      },
    },
    done: fanout.done,
  };
}

const hasPhases = (s: Snapshot) => s.pools.length > 0 || s.brackets.length > 0;
