import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bracket, Fencer, Match, Pool, Snapshot, Team } from '../src/domain/competition.ts';
import { deriveEvents, type CompetitionEvent } from '../src/domain/events.ts';

// Petits constructeurs : seuls les champs utiles au test sont à fournir.

function fencer(key: string, lastName: string, firstName: string, teamKey: string | null = null): Fencer {
  return { key, lastName, firstName, club: 'CLUB EXEMPLE', nation: 'FRA', teamKey };
}

function team(key: string, name: string): Team {
  return { key, name, club: null, nation: 'FRA' };
}

type MatchOpts = {
  piste?: string | null; date?: string | null; time?: string | null;
  scores?: [number | null, number | null]; statuses?: [Match['sides'][0]['status'], Match['sides'][1]['status']];
  winner?: string | null;
};

function match(key: string, a: string | null, b: string | null, o: MatchOpts = {}): Match {
  return {
    key,
    piste: o.piste ?? null,
    schedule: { date: o.date ?? (o.time !== undefined ? '2026-11-28' : null), time: o.time ?? null },
    sides: [
      { participant: a, score: o.scores?.[0] ?? null, status: o.statuses?.[0] ?? null },
      { participant: b, score: o.scores?.[1] ?? null, status: o.statuses?.[1] ?? null },
    ],
    winner: o.winner ?? null,
  };
}

function pool(round: number, number: number, participants: string[], o: { piste?: string; time?: string; matches?: Match[] } = {}): Pool {
  return {
    key: `t${round}-p${number}`, round, number,
    piste: o.piste ?? null,
    schedule: { date: o.time !== undefined ? '2026-11-28' : null, time: o.time ?? null },
    participants, matches: o.matches ?? [],
  };
}

function bracket(key: string, size: number, matches: Match[], suiteTitle: string | null = 'Tableau principal'): Bracket {
  return { key, suiteTitle, size, matches };
}

function snapshot(o: Partial<Snapshot> = {}): Snapshot {
  return {
    kind: 'individuel', title: 'Épée senior hommes', weapon: 'E', gender: 'M', category: 'S', date: '2026-11-28',
    fencers: [], teams: [], pools: [], roundResults: [], brackets: [], finalRanking: [],
    ...o,
  };
}

const keys = (events: CompetitionEvent[]): string[] => events.map((e) => e.key);
const ofType = (events: CompetitionEvent[], type: CompetitionEvent['type']) => events.filter((e) => e.type === type);

const FENCERS = [
  fencer('lic:1', 'DUPONT', 'Jean'),
  fencer('lic:2', 'MARTIN', 'Paul'),
  fencer('lic:3', 'DURAND', 'Luc'),
  fencer('id:4', 'PETIT', 'Marc'),
];

// Compétition individuelle complète : un tour de poules, tableau de 4 avec un exempt, finale et match pour la 3e place.
function fullIndividual(): Snapshot {
  return snapshot({
    fencers: FENCERS,
    pools: [
      pool(1, 1, ['lic:1', 'lic:2', 'lic:3'], {
        piste: '3', time: '09:30',
        matches: [
          match('t1-p1-m1', 'lic:1', 'lic:2', { scores: [5, 3], winner: 'lic:1' }),
          match('t1-p1-m2', 'lic:1', 'lic:3', { scores: [2, 5], winner: 'lic:3' }),
          match('t1-p1-m3', 'lic:2', 'lic:3', { scores: [5, 4], winner: 'lic:2' }),
        ],
      }),
      pool(1, 2, ['id:4'], { piste: '4', time: '09:30' }),
    ],
    roundResults: [
      { round: 1, participant: 'lic:1', rank: 1, status: 'Q' },
      { round: 1, participant: 'lic:2', rank: 2, status: 'Q' },
      { round: 1, participant: 'lic:3', rank: 3, status: 'Q' },
      { round: 1, participant: 'id:4', rank: 18, status: 'N' },
    ],
    brackets: [
      bracket('A-A4', 4, [
        match('A-A4-1', 'lic:1', null, { winner: 'lic:1' }),
        match('A-A4-2', 'lic:2', 'lic:3', { piste: '1', time: '11:15', scores: [15, 12], winner: 'lic:2' }),
      ]),
      bracket('A-A2', 2, [match('A-A2-1', 'lic:1', 'lic:2', { piste: '1', time: '14:00' })]),
      bracket('B-B2', 2, [match('B-B2-1', 'lic:3', null)], 'Places 3-4'),
    ],
  });
}

test('poule : un événement par participant, avec tour seulement si plusieurs tours', () => {
  const events = ofType(deriveEvents(fullIndividual()), 'poule');
  assert.deepEqual(events[0], {
    key: 'poule:t1-p1:lic:1:3:2026-11-28:09:30',
    type: 'poule',
    participants: ['lic:1'],
    title: 'DUPONT Jean',
    body: 'Poule 1, piste 3, 9 h 30',
  });
  assert.equal(events.length, 4);

  const twoRounds = snapshot({ fencers: FENCERS, pools: [pool(1, 4, ['lic:1']), pool(2, 1, ['lic:1'], { piste: '2', time: '14:05' })] });
  assert.deepEqual(ofType(deriveEvents(twoRounds), 'poule').map((e) => e.body), ['Tour 1, poule 4', 'Tour 2, poule 1, piste 2, 14 h 05']);
});

test('fin-poules : V/D comptés sur les matchs de poule du tour, classement et statut', () => {
  const events = ofType(deriveEvents(fullIndividual()), 'fin-poules');
  assert.deepEqual(events.map((e) => [e.key, e.body]), [
    ['fin-poules:1:lic:1', 'Fin des poules : 1 V / 1 D, classé 1er, qualifié'],
    ['fin-poules:1:lic:2', 'Fin des poules : 1 V / 1 D, classé 2e, qualifié'],
    ['fin-poules:1:lic:3', 'Fin des poules : 1 V / 1 D, classé 3e, qualifié'],
    ['fin-poules:1:id:4', 'Fin des poules : classé 18e, éliminé'],
  ]);

  const others = snapshot({
    fencers: FENCERS,
    roundResults: [
      { round: 1, participant: 'lic:1', rank: null, status: null },
      { round: 1, participant: 'lic:2', rank: null, status: 'X' },
      { round: 1, participant: 'lic:3', rank: 40, status: 'A' },
      { round: 1, participant: 'id:4', rank: null, status: 'E' },
    ],
  });
  assert.deepEqual(ofType(deriveEvents(others), 'fin-poules').map((e) => e.body), [
    'Fin des poules : exempté',
    'Fin des poules : classé 40e, abandon',
    'Fin des poules : exclusion',
  ]);
});

test('match : seulement les matchs de tableau non finis aux deux participants connus', () => {
  const events = ofType(deriveEvents(fullIndividual()), 'match');
  assert.deepEqual(events, [{
    key: 'match:A-A2-1:1:2026-11-28:14:00',
    type: 'match',
    participants: ['lic:1', 'lic:2'],
    title: 'Finale',
    body: 'DUPONT Jean contre MARTIN Paul, piste 1, 14 h',
  }]);
});

test('titres de tableau : taille, demi-finale, finale, suite secondaire préfixée', () => {
  const s = snapshot({
    fencers: FENCERS,
    brackets: [
      bracket('A-A32', 32, [match('m1', 'lic:1', 'lic:2')]),
      bracket('A-A4', 4, [match('m2', 'lic:1', 'lic:2')]),
      bracket('A-A2', 2, [match('m3', 'lic:1', 'lic:2')]),
      bracket('B-B2', 2, [match('m4', 'lic:3', 'id:4')], 'Places 3-4'),
      bracket('C-C4', 4, [match('m5', 'lic:3', 'id:4')], 'Places 5 à 8'),
    ],
  });
  assert.deepEqual(deriveEvents(s).map((e) => e.title), ['Tableau de 32', 'Demi-finale', 'Finale', 'Places 3-4 – Finale', 'Places 5 à 8 – Demi-finale']);
});

test('resultat : vainqueur en premier, exempts ignorés, abandon mentionné', () => {
  const events = ofType(deriveEvents(fullIndividual()), 'resultat');
  assert.deepEqual(events, [{
    key: 'resultat:A-A4-2',
    type: 'resultat',
    participants: ['lic:2', 'lic:3'],
    title: 'Demi-finale',
    body: 'MARTIN Paul bat DURAND Luc 15-12',
  }]);

  const s = snapshot({
    fencers: FENCERS,
    brackets: [bracket('A-A8', 8, [
      match('m1', 'lic:1', 'lic:2', { scores: [8, 15], winner: 'lic:2' }),
      match('m2', 'lic:3', 'id:4', { scores: [3, 6], statuses: ['V', 'A'], winner: 'lic:3' }),
      match('m3', 'lic:1', 'lic:3', { statuses: ['F', 'V'], winner: 'lic:3' }),
    ])],
  });
  assert.deepEqual(deriveEvents(s).map((e) => e.body), [
    'MARTIN Paul bat DUPONT Jean 15-8',
    'DURAND Luc bat PETIT Marc 3-6 (abandon)',
    'DURAND Luc bat DUPONT Jean (forfait)',
  ]);
});

test('classement : un événement par participant, « 1er » pour le premier', () => {
  const s = snapshot({ fencers: FENCERS, finalRanking: [{ participant: 'lic:2', rank: 1 }, { participant: 'lic:1', rank: 2 }, { participant: 'lic:3', rank: 3 }] });
  assert.deepEqual(deriveEvents(s).map((e) => [e.key, e.type, e.title, e.body]), [
    ['classement:lic:2', 'classement', 'MARTIN Paul', 'Classement final : 1er'],
    ['classement:lic:1', 'classement', 'DUPONT Jean', 'Classement final : 2e'],
    ['classement:lic:3', 'classement', 'DURAND Luc', 'Classement final : 3e'],
  ]);
});

test('déterminisme : même snapshot, mêmes événements dans le même ordre, sans doublon', () => {
  const a = deriveEvents(fullIndividual());
  const b = deriveEvents(fullIndividual());
  assert.deepEqual(a, b);
  assert.equal(new Set(keys(a)).size, a.length);
  assert.deepEqual([...new Set(a.map((e) => e.type))], ['poule', 'fin-poules', 'resultat', 'match']);

  const dup = snapshot({ fencers: FENCERS, pools: [pool(1, 1, ['lic:1', 'lic:1'])] });
  assert.equal(deriveEvents(dup).length, 1);
});

test('stabilité : un snapshot enrichi garde les anciennes clés, sauf celles dont piste ou heure ont changé', () => {
  const before = snapshot({
    fencers: FENCERS,
    pools: [pool(1, 1, ['lic:1', 'lic:2'], { piste: '3', time: '09:30' }), pool(1, 2, ['lic:3', 'id:4'], { piste: '4', time: '09:30' })],
    brackets: [bracket('A-A4', 4, [
      match('A-A4-1', 'lic:1', 'lic:3', { piste: '1', time: '11:00' }),
      match('A-A4-2', 'lic:2', 'id:4', { piste: '2', time: '11:00' }),
    ])],
  });
  const after = structuredClone(before);
  after.pools[1]!.piste = '5'; // poule 2 déplacée
  const [m1, m2] = after.brackets[0]!.matches as [Match, Match];
  m1.sides[0].score = 15; m1.sides[1].score = 10; m1.winner = 'lic:1';
  m2.schedule.time = '11:20'; // retard
  after.roundResults.push({ round: 1, participant: 'lic:1', rank: 1, status: 'Q' });
  after.brackets.push(bracket('A-A2', 2, [match('A-A2-1', 'lic:1', null)]));

  const oldKeys = keys(deriveEvents(before));
  const newKeys = new Set(keys(deriveEvents(after)));
  const lost = oldKeys.filter((k) => !newKeys.has(k));
  // A-A4-1 fini ne produit plus de « match: » : sa clé reste dans l'historique déjà émis.
  assert.deepEqual(lost, [
    'poule:t1-p2:lic:3:4:2026-11-28:09:30',
    'poule:t1-p2:id:4:4:2026-11-28:09:30',
    'match:A-A4-1:1:2026-11-28:11:00',
    'match:A-A4-2:2:2026-11-28:11:00',
  ]);
  const added = [...newKeys].filter((k) => !oldKeys.includes(k));
  assert.deepEqual(added, [
    'poule:t1-p2:lic:3:5:2026-11-28:09:30',
    'poule:t1-p2:id:4:5:2026-11-28:09:30',
    'fin-poules:1:lic:1',
    'resultat:A-A4-1',
    'match:A-A4-2:2:2026-11-28:11:20',
  ]);

  // Changement de texte seul (score corrigé) : aucune nouvelle clé.
  const corrected = structuredClone(after);
  corrected.brackets[0]!.matches[0]!.sides[1].score = 11;
  assert.deepEqual(keys(deriveEvents(corrected)), keys(deriveEvents(after)));
});

test('équipes : titres au nom de l\'équipe, participants = clés d\'équipe', () => {
  const s = snapshot({
    kind: 'equipes',
    fencers: [fencer('lic:1', 'DUPONT', 'Jean', 'eq:club exemple'), fencer('lic:2', 'MARTIN', 'Paul', 'eq:autre club')],
    teams: [team('eq:club exemple', 'CLUB EXEMPLE'), team('eq:autre club', 'AUTRE CLUB')],
    pools: [pool(1, 1, ['eq:club exemple', 'eq:autre club'], { piste: '2', time: '10:00', matches: [
      match('t1-p1-m1', 'eq:club exemple', 'eq:autre club', { scores: [45, 40], winner: 'eq:club exemple' }),
    ] })],
    roundResults: [{ round: 1, participant: 'eq:autre club', rank: 2, status: 'Q' }],
    brackets: [bracket('A-A2', 2, [match('A-A2-1', 'eq:club exemple', 'eq:autre club', { scores: [40, 45], winner: 'eq:autre club' })])],
    finalRanking: [{ participant: 'eq:autre club', rank: 1 }, { participant: 'eq:club exemple', rank: 2 }],
  });
  assert.deepEqual(deriveEvents(s).map((e) => [e.type, e.participants, e.title, e.body]), [
    ['poule', ['eq:club exemple'], 'CLUB EXEMPLE', 'Poule 1, piste 2, 10 h'],
    ['poule', ['eq:autre club'], 'AUTRE CLUB', 'Poule 1, piste 2, 10 h'],
    ['fin-poules', ['eq:autre club'], 'AUTRE CLUB', 'Fin des poules : 0 V / 1 D, classé 2e, qualifié'],
    ['resultat', ['eq:club exemple', 'eq:autre club'], 'Finale', 'AUTRE CLUB bat CLUB EXEMPLE 45-40'],
    ['classement', ['eq:autre club'], 'AUTRE CLUB', 'Classement final : 1er'],
    ['classement', ['eq:club exemple'], 'CLUB EXEMPLE', 'Classement final : 2e'],
  ]);
});

test('fin-poules : rang provisoire ignoré tant que la poule du participant n\'est pas complète', () => {
  const s = fullIndividual();
  s.pools[0]!.matches[2] = match('t1-p1-m3', 'lic:2', 'lic:3'); // dernier match pas encore tiré
  assert.deepEqual(keys(ofType(deriveEvents(s), 'fin-poules')), ['fin-poules:1:id:4']); // poule 2 sans matchs : statut retenu
  s.pools[0]!.matches.pop(); // poule incomplète : 2 matchs listés sur 3
  s.pools[0]!.matches.forEach((m) => { m.winner = m.sides[0].participant; });
  assert.deepEqual(keys(ofType(deriveEvents(s), 'fin-poules')), ['fin-poules:1:id:4']);
});

test('match et poule : date affichée seulement si elle diffère du jour de la compétition', () => {
  const s = snapshot({
    fencers: FENCERS,
    pools: [pool(1, 1, ['lic:1'], { piste: '2', time: '09:00' })],
    brackets: [bracket('A-A2', 2, [match('A-A2-1', 'lic:1', 'lic:2', { piste: '1', date: '2026-11-29', time: '10:00' })])],
  });
  const events = deriveEvents(s);
  assert.equal(ofType(events, 'poule')[0]!.body, 'Poule 1, piste 2, 9 h');
  assert.equal(ofType(events, 'match')[0]!.body, 'DUPONT Jean contre MARTIN Paul, piste 1, le 29/11, 10 h');
});
