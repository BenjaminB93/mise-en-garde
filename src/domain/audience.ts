import type { Bracket, Fencer, Match, ParticipantKey, Pool, RoundResult, Snapshot, Team } from './competition.ts';
import { bracketTitle, lossReason, roundStatusText } from './events.ts';

// Qui est concerné par un événement, et vue publique d'un Snapshot (clés internes masquées, libellés calculés).

export type Audience = { participants: Set<ParticipantKey>; clubs: Set<string> };

// Participants et clubs dont les suiveurs reçoivent un événement. En équipes : l'équipe, ses tireurs, leurs clubs et celui de l'équipe.
// Index construits une fois par Snapshot : chaque appel ne coûte que la taille de son audience.
export function audienceOf(s: Snapshot): (participants: readonly ParticipantKey[]) => Audience {
  const clubOf = new Map<ParticipantKey, string | null>();
  for (const f of s.fencers) clubOf.set(f.key, f.club);
  for (const t of s.teams) clubOf.set(t.key, t.club);
  const members = new Map<ParticipantKey, Fencer[]>();
  for (const f of s.fencers) {
    if (f.teamKey === null) continue;
    const list = members.get(f.teamKey);
    if (list) list.push(f);
    else members.set(f.teamKey, [f]);
  }
  return (participants) => {
    const keys = new Set<ParticipantKey>();
    const clubs = new Set<string>();
    const add = (key: ParticipantKey, club: string | null | undefined) => {
      keys.add(key);
      if (club) clubs.add(club);
    };
    for (const p of participants) {
      add(p, clubOf.get(p));
      for (const f of members.get(p) ?? []) add(f.key, f.club);
    }
    return { participants: keys, clubs };
  };
}

// Clubs présents dans la compétition (tireurs et équipes), triés.
export function snapshotClubs(s: Snapshot): string[] {
  const clubs = new Set<string>();
  for (const f of s.fencers) if (f.club !== null) clubs.add(f.club);
  for (const t of s.teams) if (t.club !== null) clubs.add(t.club);
  return [...clubs].sort((a, b) => a.localeCompare(b, 'fr'));
}

// Clés de participants connues du Snapshot (tireurs et équipes).
export function snapshotParticipants(s: Snapshot): Set<ParticipantKey> {
  return new Set([...s.fencers.map((f) => f.key), ...s.teams.map((t) => t.key)]);
}

// Vue publique : libellés calculés ici pour que la page n'ait aucune règle à refaire.
export type PublicMatch = Match & { issue: string | null };          // motif de fin anormale du perdant
export type PublicSnapshot = Omit<Snapshot, 'teams' | 'pools' | 'roundResults' | 'brackets'> & {
  teams: (Team & { clubs: string[] })[];                             // club de l'équipe et de ses tireurs (règle de audienceOf)
  pools: (Omit<Pool, 'matches'> & { matches: PublicMatch[] })[];
  roundResults: (RoundResult & { statusText: string | null })[];
  brackets: (Omit<Bracket, 'matches'> & { title: string; matches: PublicMatch[] })[];
};

// Copie du Snapshot où chaque clé de participant, et chaque clé de match (qui en contient), passe par hide.
export function publicSnapshot(s: Snapshot, hide: (key: string) => string): PublicSnapshot {
  const opt = (k: ParticipantKey | null) => (k === null ? null : hide(k));
  const audience = audienceOf(s);
  const match = (m: Match): PublicMatch => ({
    ...m,
    key: hide(m.key),
    sides: [{ ...m.sides[0], participant: opt(m.sides[0].participant) }, { ...m.sides[1], participant: opt(m.sides[1].participant) }],
    winner: opt(m.winner),
    issue: lossReason(m),
  });
  return {
    ...s,
    fencers: s.fencers.map((f) => ({ ...f, key: hide(f.key), teamKey: opt(f.teamKey) })),
    teams: s.teams.map((t) => ({ ...t, key: hide(t.key), clubs: [...audience([t.key]).clubs].sort((a, b) => a.localeCompare(b, 'fr')) })),
    pools: s.pools.map((p) => ({ ...p, participants: p.participants.map(hide), matches: p.matches.map(match) })),
    roundResults: s.roundResults.map((r) => ({ ...r, participant: hide(r.participant), statusText: roundStatusText(r.status) })),
    brackets: s.brackets.map((b) => ({ ...b, title: bracketTitle(s, b), matches: b.matches.map(match) })),
    finalRanking: s.finalRanking.map((r) => ({ ...r, participant: hide(r.participant) })),
  };
}
