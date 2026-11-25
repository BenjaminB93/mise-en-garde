// Tours de poules : poule terminée, tour terminé, libellés, et classement de chaque tour (statistiques des matchs de poule
// finis et rang du fichier, RoundResult.rank, retenu seulement une fois le tour terminé).

import type { ParticipantKey, Pool, Snapshot } from './competition.ts';

// Poule terminée : matchs connus, au moins n(n-1)/2, tous avec un vainqueur.
export function poolComplete(pool: Pool): boolean {
  const n = pool.participants.length;
  return pool.matches.length > 0 && pool.matches.length >= (n * (n - 1)) / 2 && pool.matches.every((m) => m.winner !== null);
}

// Toutes les poules du tour sont terminées : un export pris pendant les poules peut porter un rang provisoire.
// Une poule sans matchs connus (exempté, logiciel sans matchs) ne bloque pas.
export function roundDone(s: Snapshot, round: number): boolean {
  return s.pools.every((p) => p.round !== round || p.matches.length === 0 || poolComplete(p));
}

// Plusieurs tours de poules (poules ou résultats de tour) : les libellés précisent le tour.
export function severalRounds(s: Snapshot): boolean {
  return new Set(s.pools.map((p) => p.round)).size > 1 || new Set(s.roundResults.map((r) => r.round)).size > 1;
}

// « Poule 1 », « Tour 2, poule 1 ».
export function poolTitle(s: Snapshot, pool: Pool): string {
  return `${severalRounds(s) ? `Tour ${pool.round}, poule` : 'Poule'} ${pool.number}`;
}

// « Classement après les poules », « Classement après le tour 2 de poules ».
export function roundRankingTitle(s: Snapshot, round: number): string {
  return `Classement après ${severalRounds(s) ? `le tour ${round} de poules` : 'les poules'}`;
}

export type RoundRankingRow = {
  participant: ParticipantKey;
  rank: number | null;      // RoundResult.rank ; null tant que le fichier ne le donne pas ou que le tour n'est pas terminé
  wins: number;
  bouts: number;            // matchs de poule finis
  touchesGiven: number;
  touchesReceived: number;
  index: number;            // touchesGiven - touchesReceived
};

// complete : toutes les poules du tour terminées (roundDone). title : roundRankingTitle.
export type RoundRanking = { round: number; title: string; complete: boolean; rows: RoundRankingRow[] };

const ratio = (r: RoundRankingRow): number => (r.bouts === 0 ? 0 : r.wins / r.bouts);

// Tri : rang connu d'abord (croissant), puis ratio victoires/matchs, indice, touches données (décroissants).
function compareRows(a: RoundRankingRow, b: RoundRankingRow): number {
  if (a.rank !== b.rank) {
    if (a.rank === null) return 1;
    if (b.rank === null) return -1;
    return a.rank - b.rank;
  }
  return ratio(b) - ratio(a) || b.index - a.index || b.touchesGiven - a.touchesGiven
    || (a.participant < b.participant ? -1 : a.participant > b.participant ? 1 : 0);
}

// Un classement par tour (croissant) ; rows vide pour un tour sans match fini ni rang retenu.
export function roundRankings(s: Snapshot): RoundRanking[] {
  const rounds = [...new Set([...s.pools.map((p) => p.round), ...s.roundResults.map((r) => r.round)])].sort((a, b) => a - b);
  return rounds.map((round) => {
    const complete = roundDone(s, round);
    const title = roundRankingTitle(s, round);
    const rows = new Map<ParticipantKey, RoundRankingRow>();
    const row = (participant: ParticipantKey): RoundRankingRow => {
      let r = rows.get(participant);
      if (!r) {
        r = { participant, rank: null, wins: 0, bouts: 0, touchesGiven: 0, touchesReceived: 0, index: 0 };
        rows.set(participant, r);
      }
      return r;
    };
    let finished = 0;
    for (const pool of s.pools) {
      if (pool.round !== round) continue;
      for (const p of pool.participants) row(p);
      for (const m of pool.matches) {
        if (m.winner === null) continue;
        finished++;
        for (const [own, other] of [[m.sides[0], m.sides[1]], [m.sides[1], m.sides[0]]] as const) {
          if (own.participant === null) continue;
          const r = row(own.participant);
          r.bouts++;
          if (m.winner === own.participant) r.wins++;
          r.touchesGiven += own.score ?? 0;
          r.touchesReceived += other.score ?? 0;
        }
      }
    }
    let ranked = 0;
    for (const res of s.roundResults) {
      if (res.round !== round) continue;
      const rank = complete ? res.rank : null;
      row(res.participant).rank = rank;
      if (rank !== null) ranked++;
    }
    if (finished === 0 && ranked === 0) return { round, title, complete, rows: [] };
    const list = [...rows.values()];
    for (const r of list) r.index = r.touchesGiven - r.touchesReceived;
    return { round, title, complete, rows: list.sort(compareRows) };
  });
}
