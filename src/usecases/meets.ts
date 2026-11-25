import { transaction } from '../db/index.ts';
import { snapshotUniverse } from '../domain/audience.ts';
import type { Snapshot } from '../domain/competition.ts';
import { chooseMeet, meetTitle, meetTitleKey, organizerKey, stillFits } from '../domain/meets.ts';
import {
  type CompetitionRow, type MeetRow, absorbMeet, copyFollows, deleteCompetition, deleteMeet, getCompetition, getMeet, insertMeet,
  listMeetCandidates, listMeetCompetitions, listOwnerMeets, meetCompetitionCount, meetDatesWithout, meetFollowerCount, refreshMeetStartDate,
  setCompetitionMeet, updateCompetitionClosed, updateMeetInfo, updateMeetTitle,
} from '../infra/repos.ts';
import { newSalt, newToken } from '../infra/secrets.ts';
import {
  type CompetitionView, byTitle, checkTitle, competitionView, ownedCompetition, readSnapshot,
} from './competitions.ts';
import { type Base, NotFoundError, nowIso } from './context.ts';

// Regroupements (meets) de l'organisateur : placement des épreuves importées, déplacement manuel, renommage, suppression.
// Une épreuve déplacée emporte une copie des suivis qui la concernent. Un regroupement vidé par un déplacement est absorbé
// par la destination (suivis et liens repris) ; vidé par une suppression, il est supprimé.

export type MeetView = {
  id: number; slug: string; title: string; organizer: string | null; place: string | null; startDate: string | null;
  createdAt: string; followers: number; competitions: CompetitionView[];
};

export function meetView(b: Base, row: MeetRow): MeetView {
  return {
    id: row.id, slug: row.slug, title: row.title, organizer: row.organizer, place: row.place, startDate: row.startDate,
    createdAt: row.createdAt, followers: meetFollowerCount(b.db, row.id),
    competitions: listMeetCompetitions(b.db, row.id).map((c) => competitionView(b, c)).sort(byTitle),
  };
}

export function listMeets(b: Base, ownerId: number): MeetView[] {
  return listOwnerMeets(b.db, ownerId).map((row) => meetView(b, row));
}

export function ownedMeet(b: Base, ownerId: number, id: number): MeetRow {
  const row = getMeet(b.db, id);
  if (!row || row.ownerId !== ownerId) throw new NotFoundError('compétition');
  return row;
}

export function renameMeet(b: Base, ownerId: number, id: number, title: string): MeetView {
  ownedMeet(b, ownerId, id);
  updateMeetTitle(b.db, id, checkTitle(title));
  return meetView(b, getMeet(b.db, id) as MeetRow);
}

// Supprime le regroupement et ses épreuves (événements, suivis et alias en cascade).
export function removeMeet(b: Base, ownerId: number, id: number): void {
  ownedMeet(b, ownerId, id);
  deleteMeet(b.db, id);
}

// slug : 128 bits aléatoires (22 caractères base64url), partie secrète du lien public.
function createMeetFor(b: Base, ownerId: number, s: Snapshot): number {
  return insertMeet(b.db, {
    ownerId, slug: newToken(16), salt: newSalt(), title: meetTitle(s), titleKey: meetTitleKey(s),
    organizer: s.organizer, organizerKey: organizerKey(s.organizer), place: s.place, startDate: s.date, createdAt: nowIso(b),
  });
}

// Après le départ d'une épreuve : regroupement vide absorbé par destination, ou supprimé sans destination ; sinon date recalculée.
function leaveMeet(b: Base, meetId: number, destination: number | null): void {
  if (meetCompetitionCount(b.db, meetId) > 0) {
    refreshMeetStartDate(b.db, meetId);
    return;
  }
  const meet = getMeet(b.db, meetId) as MeetRow;
  if (destination !== null && destination !== meetId) absorbMeet(b.db, meet, destination);
  else deleteMeet(b.db, meetId);
}

// Range l'épreuve dans target. Changement de regroupement : les suivis de ses tireurs, clubs et arbitres (snapshots : avant et
// après l'import) sont recopiés dans target ; ils restent aussi dans l'ancien regroupement, qui est ensuite absorbé s'il est vide.
function moveCompetition(b: Base, row: CompetitionRow, snapshots: Snapshot[], target: number, manual: boolean): void {
  setCompetitionMeet(b.db, row.id, target, manual);
  if (target === row.meetId) return;
  const u = snapshotUniverse(snapshots);
  copyFollows(b.db, row.meetId, target, { participants: [...u.participants], clubs: [...u.clubs], referees: [...u.referees] });
  leaveMeet(b, row.meetId, target);
}

// Organisateur et lieu renseignés s'ils manquaient ; date de début recalculée (le Snapshot de l'épreuve doit être enregistré).
export function refreshMeet(b: Base, meetId: number, s: Snapshot): void {
  const meet = getMeet(b.db, meetId) as MeetRow;
  const organizer = meet.organizerKey === null && organizerKey(s.organizer) !== null ? s.organizer : meet.organizer;
  updateMeetInfo(b.db, meetId, { organizer, organizerKey: organizerKey(organizer), place: meet.place ?? s.place });
  refreshMeetStartDate(b.db, meetId);
}

// Regroupement d'une épreuve importée (row null : nouvelle épreuve, pas encore enregistrée). Appelé dans la transaction d'import.
// Épreuve placée à la main : ne bouge plus. Sinon elle reste si son regroupement convient encore, rejoint le regroupement
// choisi par chooseMeet, ou, seule dans le sien, lui donne l'organisateur, le lieu et la date du fichier ; à défaut, nouveau regroupement.
// row : état avant l'import (son Snapshot est l'ancien).
export function placeImported(b: Base, ownerId: number, row: CompetitionRow | null, s: Snapshot): number {
  const candidates = (exclude: number | null) => listMeetCandidates(b.db, ownerId).filter((m) => m.id !== exclude);
  if (row === null) return chooseMeet(candidates(null), s) ?? createMeetFor(b, ownerId, s);
  if (row.placedManually) return row.meetId;

  const meet = getMeet(b.db, row.meetId) as MeetRow;
  if (stillFits(meet, meetDatesWithout(b.db, meet.id, row.id), s)) return meet.id;
  const target = chooseMeet(candidates(meet.id), s);
  if (target === null && meetCompetitionCount(b.db, meet.id) === 1) {
    updateMeetInfo(b.db, meet.id, { organizer: s.organizer, organizerKey: organizerKey(s.organizer), place: s.place });
    return meet.id;
  }
  const destination = target ?? createMeetFor(b, ownerId, s);
  moveCompetition(b, row, [readSnapshot(row), s], destination, false);
  return destination;
}

// closed : true clôture (date conservée si déjà clôturée), false rouvre. meetId : déplacement manuel ('new' : regroupement à elle seule).
export function updateCompetition(b: Base, ownerId: number, id: number, patch: { closed?: boolean; meetId?: number | 'new' }): CompetitionView {
  const row = ownedCompetition(b, ownerId, id);
  if (patch.meetId !== undefined && patch.meetId !== 'new') ownedMeet(b, ownerId, patch.meetId);
  transaction(b.db, () => {
    if (patch.closed === true && row.closedAt === null) updateCompetitionClosed(b.db, id, nowIso(b));
    if (patch.closed === false) updateCompetitionClosed(b.db, id, null);
    if (patch.meetId === undefined) return;
    const s = readSnapshot(row);
    const target = patch.meetId === 'new' ? createMeetFor(b, ownerId, s) : patch.meetId;
    moveCompetition(b, row, [s], target, true);
    refreshMeet(b, target, s);
  });
  return competitionView(b, getCompetition(b.db, id) as CompetitionRow);
}

// Supprime l'épreuve ; son regroupement, s'il est vidé, est supprimé aussi.
export function removeCompetition(b: Base, ownerId: number, id: number): void {
  const row = ownedCompetition(b, ownerId, id);
  transaction(b.db, () => {
    deleteCompetition(b.db, id);
    leaveMeet(b, row.meetId, null);
  });
}
