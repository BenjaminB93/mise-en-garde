import { transaction } from '../db/index.ts';
import { type PublicSnapshot, publicSnapshot, snapshotClubs, snapshotParticipants } from '../domain/audience.ts';
import { type Kind, type Snapshot, competitionLabel } from '../domain/competition.ts';
import {
  type CompetitionRow, type FollowRow, getCompetitionBySlug, listDeviceFollows, listRecentEvents, replaceDeviceFollows,
} from '../infra/repos.ts';
import { opaqueKey } from '../infra/secrets.ts';
import { readSnapshot } from './competitions.ts';
import { type Base, InvalidInputError, NotFoundError, nowIso } from './context.ts';

// Page publique d'une compétition (lien /c/<slug>) et suivis d'un appareil anonyme.
// Les clés internes (licences) ne sortent jamais : chaque clé de participant est remplacée par sa clé opaque.

export const RECENT_EVENTS = 50;
export const MAX_FOLLOWS = 200;

export type Followed = { participants: string[]; clubs: string[] };

export type PublicView = {
  competition: {
    title: string; kind: Kind | null; weapon: Snapshot['weapon']; gender: Snapshot['gender']; category: string | null;
    date: string | null; closed: boolean; importedAt: string | null;
    label: string;          // « Épée hommes seniors », vide avant le premier import
  };
  view: PublicSnapshot | null;
  followed: Followed;
  events: { type: string; title: string; body: string; participants: string[]; createdAt: string }[];
};

function bySlug(b: Base, slug: string): CompetitionRow {
  const row = getCompetitionBySlug(b.db, slug);
  if (!row) throw new NotFoundError('compétition');
  return row;
}

const hider = (row: CompetitionRow) => (key: string) => opaqueKey(row.salt, key);

function followedOf(b: Base, row: CompetitionRow, deviceHash: string | null): Followed {
  const rows = deviceHash === null ? [] : listDeviceFollows(b.db, deviceHash, row.id);
  const hide = hider(row);
  return {
    participants: rows.filter((f) => f.kind === 'participant').map((f) => hide(f.value)),
    clubs: rows.filter((f) => f.kind === 'club').map((f) => f.value),
  };
}

export function publicView(b: Base, slug: string, deviceHash: string | null): PublicView {
  const row = bySlug(b, slug);
  const s = readSnapshot(row);
  const hide = hider(row);
  return {
    competition: {
      title: row.title, kind: s?.kind ?? null, weapon: s?.weapon ?? null, gender: s?.gender ?? null, category: s?.category ?? null,
      date: s?.date ?? null, closed: row.closedAt !== null, importedAt: row.importedAt,
      label: s ? competitionLabel(s.weapon, s.gender, s.category) : '',
    },
    view: s && publicSnapshot(s, hide),
    followed: followedOf(b, row, deviceHash),
    events: listRecentEvents(b.db, row.id, RECENT_EVENTS).map((e) => ({
      type: e.type, title: e.title, body: e.body, participants: e.participants.map(hide), createdAt: e.createdAt,
    })),
  };
}

// Remplace l'ensemble suivi par l'appareil. Clés et clubs absents du dernier import ignorés.
// device : appelé seulement si la demande est valide (crée l'appareil au besoin).
export function setFollows(b: Base, slug: string, device: () => string, input: { participants: string[]; clubs: string[] }): Followed {
  const row = bySlug(b, slug);
  if (input.participants.length + input.clubs.length > MAX_FOLLOWS) throw new InvalidInputError('follows');
  const s = readSnapshot(row);
  const hide = hider(row);
  const byPublic = new Map(s ? [...snapshotParticipants(s)].map((k) => [hide(k), k] as const) : []);
  const clubs = new Set(s ? snapshotClubs(s) : []);
  const follows: FollowRow[] = [];
  for (const p of new Set(input.participants)) {
    const key = byPublic.get(p);
    if (key !== undefined) follows.push({ kind: 'participant', value: key });
  }
  for (const c of new Set(input.clubs)) if (clubs.has(c)) follows.push({ kind: 'club', value: c });
  const deviceHash = device();
  transaction(b.db, () => replaceDeviceFollows(b.db, deviceHash, row.id, follows, nowIso(b)));
  return followedOf(b, row, deviceHash);
}
