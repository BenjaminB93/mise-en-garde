import type { Bracket, Fencer, Match, ParticipantKey, Pool, RefereeAssignment, RefereeKey, Snapshot, Team } from './competition.ts';
import { type CompetitionEvent, bracketTitle, lossReason, roleText } from './events.ts';
import { type RoundRanking, poolComplete, poolTitle, roundRankings } from './rankings.ts';

// Qui est concerné par un événement, et vue publique d'un Snapshot (clés internes masquées, libellés calculés).

export type Audience = { participants: Set<ParticipantKey>; clubs: Set<string>; referees: Set<RefereeKey> };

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
    return { participants: keys, clubs, referees: new Set<RefereeKey>() };
  };
}

// Audience d'un événement : événement arbitre → les suiveurs de l'arbitre seulement (pas ceux de son club) ; sinon audienceOf.
export function eventAudience(s: Snapshot): (e: Pick<CompetitionEvent, 'type' | 'participants'>) => Audience {
  const audience = audienceOf(s);
  return (e) => (e.type === 'arbitre'
    ? { participants: new Set(), clubs: new Set(), referees: new Set(e.participants) }
    : audience(e.participants));
}

// Clubs présents dans la compétition (tireurs et équipes), triés.
export function snapshotClubs(s: Snapshot): string[] {
  const clubs = new Set<string>();
  for (const f of s.fencers) if (f.club !== null) clubs.add(f.club);
  for (const t of s.teams) if (t.club !== null) clubs.add(t.club);
  return [...clubs].sort((a, b) => a.localeCompare(b, 'fr'));
}

// Clés d'arbitres connues du Snapshot.
export function snapshotReferees(s: Snapshot): Set<RefereeKey> {
  return new Set(s.referees.map((r) => r.key));
}

// Clés de participants connues du Snapshot (tireurs et équipes).
export function snapshotParticipants(s: Snapshot): Set<ParticipantKey> {
  return new Set([...s.fencers.map((f) => f.key), ...s.teams.map((t) => t.key)]);
}

// Tireurs et équipes, clubs, arbitres de ces Snapshots : ce qu'un appareil peut suivre à leur sujet.
export function snapshotUniverse(snapshots: readonly Snapshot[]): Audience {
  const u: Audience = { participants: new Set(), clubs: new Set(), referees: new Set() };
  for (const s of snapshots) {
    for (const p of snapshotParticipants(s)) u.participants.add(p);
    for (const c of snapshotClubs(s)) u.clubs.add(c);
    for (const r of snapshotReferees(s)) u.referees.add(r);
  }
  return u;
}

// Vue publique : libellés calculés ici pour que la page n'ait aucune règle à refaire.
export type PublicAssignment = RefereeAssignment & { roleText: string | null };   // « deuxième arbitre », « arbitre vidéo »
export type PublicMatch = Omit<Match, 'referees'> & { issue: string | null; referees: PublicAssignment[] };  // issue : motif de fin anormale du perdant
// Sans roundResults : le rang d'un tour passe par roundRankings, qui ne le donne qu'une fois le tour terminé.
// Pool.title : « Tour 2, poule 1 » ; Pool.done : poule terminée (poolComplete).
export type PublicSnapshot = Omit<Snapshot, 'teams' | 'pools' | 'roundResults' | 'brackets'> & {
  teams: (Team & { clubs: string[] })[];                             // club de l'équipe et de ses tireurs (règle de audienceOf)
  pools: (Omit<Pool, 'matches' | 'referees'> & { title: string; done: boolean; matches: PublicMatch[]; referees: PublicAssignment[] })[];
  brackets: (Omit<Bracket, 'matches'> & { title: string; matches: PublicMatch[] })[];
  roundRankings: RoundRanking[];
};

// Copie du Snapshot où chaque clé de participant ou d'arbitre, et chaque clé de match (qui en contient), passe par hide.
export function publicSnapshot(s: Snapshot, hide: (key: string) => string): PublicSnapshot {
  const opt = (k: ParticipantKey | null) => (k === null ? null : hide(k));
  const audience = audienceOf(s);
  const assignments = (list: RefereeAssignment[]): PublicAssignment[] =>
    list.map((a) => ({ referee: hide(a.referee), role: a.role, roleText: roleText(a.role) }));
  const match = (m: Match): PublicMatch => ({
    ...m,
    key: hide(m.key),
    sides: [{ ...m.sides[0], participant: opt(m.sides[0].participant) }, { ...m.sides[1], participant: opt(m.sides[1].participant) }],
    winner: opt(m.winner),
    issue: lossReason(m),
    referees: assignments(m.referees),
  });
  const { roundResults: _, ...rest } = s;
  return {
    ...rest,
    fencers: s.fencers.map((f) => ({ ...f, key: hide(f.key), teamKey: opt(f.teamKey) })),
    teams: s.teams.map((t) => ({ ...t, key: hide(t.key), clubs: [...audience([t.key]).clubs].sort((a, b) => a.localeCompare(b, 'fr')) })),
    referees: s.referees.map((r) => ({ ...r, key: hide(r.key) })),
    pools: s.pools.map((p) => ({
      ...p, title: poolTitle(s, p), done: poolComplete(p), participants: p.participants.map(hide), matches: p.matches.map(match),
      referees: assignments(p.referees),
    })),
    brackets: s.brackets.map((b) => ({ ...b, title: bracketTitle(s, b), matches: b.matches.map(match) })),
    finalRanking: s.finalRanking.map((r) => ({ ...r, participant: hide(r.participant) })),
    roundRankings: roundRankings(s).map((r) => ({ ...r, rows: r.rows.map((row) => ({ ...row, participant: hide(row.participant) })) })),
  };
}
