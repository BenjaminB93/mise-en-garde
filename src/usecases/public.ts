import { transaction } from '../db/index.ts';
import { type Audience, type PublicSnapshot, publicSnapshot, snapshotUniverse } from '../domain/audience.ts';
import { type Kind, type Snapshot, competitionLabel } from '../domain/competition.ts';
import {
  type CompetitionRow, type FollowRow, type MeetRow, getCompetitionBySlug, getMeet, getMeetBySlug, listDeviceFollows, listMeetCompetitions,
  listRecentEvents, replaceDeviceFollows,
} from '../infra/repos.ts';
import { opaqueKey } from '../infra/secrets.ts';
import { type AnnouncementView, listAnnouncements } from './announcements.ts';
import { byTitle, readSnapshot } from './competitions.ts';
import { type Base, InvalidInputError, NotFoundError, nowIso } from './context.ts';

// Pages publiques : un regroupement entier (/c/<slug>) ou une épreuve (/e/<slug>), et suivis d'un appareil anonyme.
// Les suivis vivent au niveau du regroupement ; une page ne lit et ne remplace que ceux de son univers (tireurs, clubs et
// arbitres de ses épreuves). Les clés internes (licences) ne sortent jamais : chaque clé passe par HMAC(sel du regroupement).
// La page d'une épreuve donne le slug de son regroupement : le lien /e/ ouvre aussi /c/.

// Événements du fil : les RECENT_EVENTS plus récents de chaque épreuve affichée (le filtre par épreuve d'une page /c/ reste complet).
export const RECENT_EVENTS = 50;
export const MAX_FOLLOWS = 300;

export type Scope = 'meet' | 'competition';
export type Followed = { participants: string[]; clubs: string[]; referees: string[] };

export type PublicCompetition = {
  slug: string; title: string; kind: Kind; weapon: Snapshot['weapon']; gender: Snapshot['gender']; category: string | null;
  label: string;            // « Épée hommes M15 »
  date: string | null; closed: boolean; importedAt: string; view: PublicSnapshot;
};

export type PublicView = {
  scope: Scope;
  meet: { slug: string; title: string; organizer: string | null; place: string | null; startDate: string | null };
  competitions: PublicCompetition[];
  followed: Followed;
  announcements: AnnouncementView[];   // annonces de l'organisateur à la compétition, plus récentes d'abord
  events: { type: string; title: string; body: string; participants: string[]; competition: { slug: string; title: string }; createdAt: string }[];
};

type Page = { scope: Scope; meet: MeetRow; competitions: CompetitionRow[] };

// slug du regroupement (ou ancien slug d'un regroupement absorbé), ou de l'épreuve.
function page(b: Base, scope: Scope, slug: string): Page {
  if (scope === 'meet') {
    const meet = getMeetBySlug(b.db, slug);
    if (!meet) throw new NotFoundError('compétition');
    return { scope, meet, competitions: listMeetCompetitions(b.db, meet.id).sort(byTitle) };
  }
  const competition = getCompetitionBySlug(b.db, slug);
  if (!competition) throw new NotFoundError('épreuve');
  return { scope, meet: getMeet(b.db, competition.meetId) as MeetRow, competitions: [competition] };
}

// Univers d'une page : tireurs et équipes, clubs, arbitres des épreuves affichées (clés internes).
const inUniverse = (u: Audience) => (f: FollowRow) =>
  (f.kind === 'participant' ? u.participants : f.kind === 'club' ? u.clubs : u.referees).has(f.value);

function followedOf(b: Base, meet: MeetRow, u: Audience, deviceHash: string | null): Followed {
  const rows = deviceHash === null ? [] : listDeviceFollows(b.db, deviceHash, meet.id).filter(inUniverse(u));
  const hide = (k: string) => opaqueKey(meet.salt, k);
  return {
    participants: rows.filter((f) => f.kind === 'participant').map((f) => hide(f.value)),
    clubs: rows.filter((f) => f.kind === 'club').map((f) => f.value),
    referees: rows.filter((f) => f.kind === 'referee').map((f) => hide(f.value)),
  };
}

const snapshotsOf = (p: Page) => p.competitions.map(readSnapshot);

export function publicView(b: Base, scope: Scope, slug: string, deviceHash: string | null): PublicView {
  const p = page(b, scope, slug);
  const hide = (k: string) => opaqueKey(p.meet.salt, k);
  const byId = new Map(p.competitions.map((c) => [c.id, c]));
  return {
    scope,
    meet: { slug: p.meet.slug, title: p.meet.title, organizer: p.meet.organizer, place: p.meet.place, startDate: p.meet.startDate },
    competitions: p.competitions.map((c) => {
      const s = readSnapshot(c);
      return {
        slug: c.slug, title: c.title, kind: s.kind, weapon: s.weapon, gender: s.gender, category: s.category,
        label: competitionLabel(s.weapon, s.gender, s.category), date: s.date, closed: c.closedAt !== null,
        importedAt: c.importedAt, view: publicSnapshot(s, hide),
      };
    }),
    followed: followedOf(b, p.meet, snapshotUniverse(snapshotsOf(p)), deviceHash),
    announcements: listAnnouncements(b, p.meet.id),
    events: listRecentEvents(b.db, [...byId.keys()], RECENT_EVENTS).map((e) => {
      const c = byId.get(e.competitionId) as CompetitionRow;
      return {
        type: e.type, title: e.title, body: e.body, participants: e.participants.map(hide),
        competition: { slug: c.slug, title: c.title }, createdAt: e.createdAt,
      };
    }),
  };
}

// Remplace les suivis de l'appareil compris dans l'univers de la page ; clés, clubs et arbitres hors univers ignorés.
// device : appelé seulement si la demande est valide (crée l'appareil au besoin).
export function setFollows(b: Base, scope: Scope, slug: string, device: () => string,
  input: { participants: string[]; clubs: string[]; referees: string[] }): Followed {
  const p = page(b, scope, slug);
  if (input.participants.length + input.clubs.length + input.referees.length > MAX_FOLLOWS) throw new InvalidInputError('follows');
  const u = snapshotUniverse(snapshotsOf(p));
  const hide = (k: string) => opaqueKey(p.meet.salt, k);
  const participants = new Map([...u.participants].map((k) => [hide(k), k] as const));
  const referees = new Map([...u.referees].map((k) => [hide(k), k] as const));
  const follows: FollowRow[] = [];
  for (const k of new Set(input.participants)) {
    const key = participants.get(k);
    if (key !== undefined) follows.push({ kind: 'participant', value: key });
  }
  for (const c of new Set(input.clubs)) if (u.clubs.has(c)) follows.push({ kind: 'club', value: c });
  for (const k of new Set(input.referees)) {
    const key = referees.get(k);
    if (key !== undefined) follows.push({ kind: 'referee', value: key });
  }
  const deviceHash = device();
  transaction(b.db, () => replaceDeviceFollows(b.db, deviceHash, p.meet.id, inUniverse(u), follows, nowIso(b)));
  return followedOf(b, p.meet, u, deviceHash);
}
