import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Match, Pool, RoundResult, Snapshot } from '../src/domain/competition.ts';
import { roundRankings } from '../src/domain/rankings.ts';

function bout(key: string, a: string, b: string, scores: [number, number] | null): Match {
  const winner = scores === null ? null : scores[0] > scores[1] ? a : b;
  return {
    key, piste: null, schedule: { date: null, time: null },
    sides: [
      { participant: a, score: scores?.[0] ?? null, status: scores === null ? null : winner === a ? 'V' : 'D' },
      { participant: b, score: scores?.[1] ?? null, status: scores === null ? null : winner === b ? 'V' : 'D' },
    ],
    winner, referees: [],
  };
}

function pool(round: number, number: number, participants: string[], matches: Match[]): Pool {
  return {
    key: `t${round}-p${number}`, round, number, piste: null, schedule: { date: null, time: null },
    participants, matches, referees: [],
  };
}

function result(round: number, participant: string, rank: number | null): RoundResult {
  return { round, participant, rank, status: rank === null ? null : 'Q' };
}

function snapshot(o: Partial<Snapshot> = {}): Snapshot {
  return {
    kind: 'individuel', title: 'Épreuve exemple', federationId: null, organizer: null, place: null,
    weapon: 'E', gender: 'M', category: 'S', date: '2026-11-28',
    fencers: [], teams: [], referees: [], pools: [], roundResults: [], brackets: [], finalRanking: [],
    ...o,
  };
}

const POOL1 = pool(1, 1, ['a', 'b', 'c'], [
  bout('m1', 'a', 'b', [5, 3]),
  bout('m2', 'b', 'c', [5, 1]),
  bout('m3', 'a', 'c', [2, 5]),
]);

test('roundRankings : statistiques des matchs finis et tri sans rang', () => {
  const [r1] = roundRankings(snapshot({ pools: [POOL1] }));
  assert.equal(r1?.round, 1);
  // a : 1V/2, TD 7, TR 8 ; b : 1V/2, TD 8, TR 6 ; c : 1V/2, TD 6, TR 7 → départage à l'indice.
  assert.deepEqual(r1?.rows, [
    { participant: 'b', rank: null, wins: 1, bouts: 2, touchesGiven: 8, touchesReceived: 6, index: 2 },
    { participant: 'a', rank: null, wins: 1, bouts: 2, touchesGiven: 7, touchesReceived: 8, index: -1 },
    { participant: 'c', rank: null, wins: 1, bouts: 2, touchesGiven: 6, touchesReceived: 7, index: -1 },
  ]);
});

test('roundRankings : ratio victoires/matchs avant indice, matchs non finis ignorés', () => {
  const p = pool(1, 1, ['a', 'b', 'c'], [bout('m1', 'a', 'b', [5, 0]), bout('m2', 'b', 'c', [5, 4]), bout('m3', 'a', 'c', null)]);
  const rows = roundRankings(snapshot({ pools: [p] }))[0]!.rows;
  // a : 1/1 ; b : 1/2 (indice -4) ; c : 0/1.
  assert.deepEqual(rows.map((r) => [r.participant, r.wins, r.bouts, r.index]), [['a', 1, 1, 5], ['b', 1, 2, -4], ['c', 0, 1, -1]]);
});

test('roundRankings : rang connu prioritaire, rangs inconnus ensuite', () => {
  const rows = roundRankings(snapshot({
    pools: [POOL1],
    roundResults: [result(1, 'c', 1), result(1, 'a', 2), result(1, 'b', null)],
  }))[0]!.rows;
  assert.deepEqual(rows.map((r) => [r.participant, r.rank]), [['c', 1], ['a', 2], ['b', null]]);
});

test('roundRankings : rangs d\'une poule sans matchs connus (tour terminé)', () => {
  const p = pool(1, 1, ['a', 'b'], []);
  const [r] = roundRankings(snapshot({ pools: [p], roundResults: [result(1, 'b', 1), result(1, 'a', 2)] }));
  assert.equal(r!.complete, true);
  assert.deepEqual(r!.rows.map((x) => [x.participant, x.rank, x.bouts]), [['b', 1, 0], ['a', 2, 0]]);
});

test('roundRankings : rang provisoire non retenu tant que le tour n\'est pas terminé', () => {
  // Match non fini, ou poule de 3 avec 2 matchs seulement (tous finis) : tour en cours.
  const unfinished = pool(1, 1, ['a', 'b'], [bout('m1', 'a', 'b', null)]);
  const short = pool(1, 1, ['a', 'b', 'c'], [bout('m1', 'a', 'b', [5, 3]), bout('m2', 'b', 'c', [5, 1])]);
  for (const p of [unfinished, short]) {
    const [r] = roundRankings(snapshot({ pools: [p], roundResults: [result(1, 'b', 1), result(1, 'a', 2)] }));
    assert.equal(r!.complete, false);
    assert.ok(r!.rows.every((x) => x.rank === null));
  }
});

test('roundRankings : titre selon le nombre de tours', () => {
  assert.equal(roundRankings(snapshot({ pools: [POOL1] }))[0]!.title, 'Classement après les poules');
  const tour2 = pool(2, 1, ['a', 'b'], [bout('m1', 'a', 'b', [3, 5])]);
  assert.deepEqual(roundRankings(snapshot({ pools: [POOL1, tour2] })).map((r) => r.title),
    ['Classement après le tour 1 de poules', 'Classement après le tour 2 de poules']);
});

test('roundRankings : plusieurs tours, tour vide', () => {
  const tour2 = pool(2, 1, ['a', 'b'], [bout('m1', 'a', 'b', [3, 5])]);
  const tour3 = pool(3, 1, ['a', 'b'], [bout('m1', 'a', 'b', null)]);
  const rankings = roundRankings(snapshot({ pools: [tour3, tour2, POOL1], roundResults: [result(1, 'a', 1)] }));
  assert.deepEqual(rankings.map((r) => r.round), [1, 2, 3]);
  assert.equal(rankings[0]!.rows.length, 3);
  assert.deepEqual(rankings[0]!.rows.map((r) => r.participant), ['a', 'b', 'c']);
  assert.deepEqual(rankings[1]!.rows.map((r) => [r.participant, r.wins, r.touchesGiven]), [['b', 1, 5], ['a', 0, 3]]);
  assert.deepEqual(rankings[2]!.rows, []);
});

test('roundRankings : aucune poule → aucun tour', () => {
  assert.deepEqual(roundRankings(snapshot()), []);
});
