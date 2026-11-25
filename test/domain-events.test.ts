import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bracket, Fencer, Match, Pool, Referee, RefereeAssignment, Snapshot, Team } from '../src/domain/competition.ts';
import { deriveEvents, feedRanks, refereeLabel, roleText, type CompetitionEvent } from '../src/domain/events.ts';

// Petits constructeurs : seuls les champs utiles au test sont à fournir.

function fencer(key: string, lastName: string, firstName: string, teamKey: string | null = null): Fencer {
  return { key, lastName, firstName, club: 'CLUB EXEMPLE', nation: 'FRA', teamKey };
}

function team(key: string, name: string): Team {
  return { key, name, club: null, nation: 'FRA' };
}

function referee(key: string, lastName: string, firstName: string): Referee {
  return { key, lastName, firstName, club: 'CLUB EXEMPLE', nation: 'FRA' };
}

type MatchOpts = {
  piste?: string | null; date?: string | null; time?: string | null;
  scores?: [number | null, number | null]; statuses?: [Match['sides'][0]['status'], Match['sides'][1]['status']];
  winner?: string | null; referees?: RefereeAssignment[];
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
    referees: o.referees ?? [],
  };
}

type PoolOpts = { piste?: string; time?: string; matches?: Match[]; referees?: RefereeAssignment[] };

function pool(round: number, number: number, participants: string[], o: PoolOpts = {}): Pool {
  return {
    key: `t${round}-p${number}`, round, number,
    piste: o.piste ?? null,
    schedule: { date: o.time !== undefined ? '2026-11-28' : null, time: o.time ?? null },
    participants, matches: o.matches ?? [], referees: o.referees ?? [],
  };
}

function bracket(key: string, size: number, matches: Match[], suiteTitle: string | null = 'Tableau principal'): Bracket {
  return { key, suiteTitle, size, matches };
}

function snapshot(o: Partial<Snapshot> = {}): Snapshot {
  return {
    kind: 'individuel', title: 'Épée senior hommes', federationId: null, organizer: null, place: null,
    weapon: 'E', gender: 'M', category: 'S', date: '2026-11-28',
    fencers: [], teams: [], referees: [], pools: [], roundResults: [], brackets: [], finalRanking: [],
    ...o,
  };
}

// Matchs d'une poule complète, le premier tireur cité gagnant ; `winners` false : aucun match encore tiré.
function poolMatches(prefix: string, participants: string[], winners = true): Match[] {
  const out: Match[] = [];
  for (let i = 0; i < participants.length; i++) {
    for (let j = i + 1; j < participants.length; j++) {
      const [a, b] = [participants[i]!, participants[j]!];
      out.push(match(`${prefix}-m${out.length + 1}`, a, b, winners ? { scores: [5, 2], winner: a } : {}));
    }
  }
  return out;
}

const keys = (events: CompetitionEvent[]): string[] => events.map((e) => e.key);
const ofType = (events: CompetitionEvent[], type: CompetitionEvent['type']) => events.filter((e) => e.type === type);
const P = (referee: string, role: RefereeAssignment['role'] = null): RefereeAssignment => ({ referee, role });

const FENCERS = [
  fencer('lic:1', 'DUPONT', 'Jean'),
  fencer('lic:2', 'MARTIN', 'Paul'),
  fencer('lic:3', 'DURAND', 'Luc'),
  fencer('id:4', 'PETIT', 'Marc'),
];
const REFEREES = [referee('arb:10', 'BERNARD', 'Anne'), referee('arbid:11', 'ROBERT', 'Lise')];

// Épreuve individuelle complète : un tour de poules, tableau de 4 avec un exempt, finale et match pour la 3e place.
function fullIndividual(): Snapshot {
  return snapshot({
    fencers: FENCERS,
    referees: REFEREES,
    pools: [
      pool(1, 1, ['lic:1', 'lic:2', 'lic:3'], {
        piste: '3', time: '09:30', referees: [P('arb:10')],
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
        match('A-A4-2', 'lic:2', 'lic:3', { piste: '1', time: '11:15', scores: [15, 12], winner: 'lic:2', referees: [P('arb:10')] }),
      ]),
      bracket('A-A2', 2, [match('A-A2-1', 'lic:1', 'lic:2', { piste: '1', time: '14:00', referees: [P('arb:10'), P('arbid:11', 'V')] })]),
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

test('poule-terminee : V/D de la poule, seulement quand tous ses matchs sont saisis, sans qualifié ni éliminé', () => {
  const events = ofType(deriveEvents(fullIndividual()), 'poule-terminee');
  assert.deepEqual(events.map((e) => [e.key, e.participants, e.title, e.body]), [
    ['poule-terminee:t1-p1:lic:1', ['lic:1'], 'DUPONT Jean', 'Poule 1 terminée : 1 V / 1 D'],
    ['poule-terminee:t1-p1:lic:2', ['lic:2'], 'MARTIN Paul', 'Poule 1 terminée : 1 V / 1 D'],
    ['poule-terminee:t1-p1:lic:3', ['lic:3'], 'DURAND Luc', 'Poule 1 terminée : 1 V / 1 D'],
  ]); // poule 2 sans matchs : rien

  const s = fullIndividual();
  s.pools[0]!.matches[2] = match('t1-p1-m3', 'lic:2', 'lic:3'); // dernier match pas encore tiré
  assert.deepEqual(ofType(deriveEvents(s), 'poule-terminee'), []);
  s.pools[0]!.matches.pop(); // 2 matchs listés sur 3, tous joués
  assert.deepEqual(ofType(deriveEvents(s), 'poule-terminee'), []);

  const twoRounds = snapshot({
    fencers: FENCERS,
    pools: [pool(1, 1, ['lic:1', 'lic:2']), pool(2, 1, ['lic:1', 'lic:2', 'lic:3'], { matches: poolMatches('t2-p1', ['lic:1', 'lic:2', 'lic:3']) })],
  });
  assert.deepEqual(ofType(deriveEvents(twoRounds), 'poule-terminee').map((e) => [e.key, e.body]), [
    ['poule-terminee:t2-p1:lic:1', 'Tour 2, poule 1 terminée : 2 V / 0 D'],
    ['poule-terminee:t2-p1:lic:2', 'Tour 2, poule 1 terminée : 1 V / 1 D'],
    ['poule-terminee:t2-p1:lic:3', 'Tour 2, poule 1 terminée : 0 V / 2 D'],
  ]);
});

test('classement-poules : rang connu et tour terminé, jamais de statut', () => {
  const events = ofType(deriveEvents(fullIndividual()), 'classement-poules');
  assert.deepEqual(events.map((e) => [e.key, e.participants, e.title, e.body]), [
    ['classement-poules:1:lic:1', ['lic:1'], 'DUPONT Jean', 'Classement après les poules : 1er'],
    ['classement-poules:1:lic:2', ['lic:2'], 'MARTIN Paul', 'Classement après les poules : 2e'],
    ['classement-poules:1:lic:3', ['lic:3'], 'DURAND Luc', 'Classement après les poules : 3e'],
    ['classement-poules:1:id:4', ['id:4'], 'PETIT Marc', 'Classement après les poules : 18e'],
  ]);

  // Statut seul (Q par défaut, exempté, abandon sans rang) : rien.
  const noRank = snapshot({
    fencers: FENCERS,
    roundResults: [
      { round: 1, participant: 'lic:1', rank: null, status: 'Q' },
      { round: 1, participant: 'lic:2', rank: null, status: 'X' },
      { round: 1, participant: 'lic:3', rank: 40, status: 'A' },
    ],
  });
  assert.deepEqual(ofType(deriveEvents(noRank), 'classement-poules').map((e) => e.body), ['Classement après les poules : 40e']);

  // Rang provisoire : une poule du tour n'est pas finie.
  const s = fullIndividual();
  s.pools[1] = pool(1, 2, ['id:4', 'lic:9'], { matches: [match('t1-p2-m1', 'id:4', 'lic:9')] });
  assert.deepEqual(ofType(deriveEvents(s), 'classement-poules'), []);

  const twoRounds = snapshot({
    fencers: FENCERS,
    pools: [pool(1, 1, ['lic:1']), pool(2, 1, ['lic:1'])],
    roundResults: [{ round: 1, participant: 'lic:1', rank: 7, status: 'Q' }, { round: 2, participant: 'lic:1', rank: 5, status: 'N' }],
  });
  assert.deepEqual(ofType(deriveEvents(twoRounds), 'classement-poules').map((e) => [e.key, e.body]), [
    ['classement-poules:1:lic:1', 'Classement après le tour 1 de poules : 7e'],
    ['classement-poules:2:lic:1', 'Classement après le tour 2 de poules : 5e'],
  ]);
});

test('aucun texte d\'événement ne parle de qualification ou d\'élimination', () => {
  const s = fullIndividual();
  for (const e of deriveEvents(s)) assert.doesNotMatch(e.body, /qualifi|élimin/i);
});

test('match : seulement les matchs de tableau non finis aux deux participants connus, avec piste ou heure', () => {
  const events = ofType(deriveEvents(fullIndividual()), 'match');
  assert.deepEqual(events, [{
    key: 'match:A-A2-1:1:2026-11-28:14:00',
    type: 'match',
    participants: ['lic:1', 'lic:2'],
    title: 'Finale',
    body: 'DUPONT Jean contre MARTIN Paul, piste 1, 14 h',
  }]);

  const s = snapshot({
    fencers: FENCERS,
    brackets: [bracket('A-A8', 8, [
      match('m1', 'lic:1', 'lic:2'),
      match('m2', 'lic:3', 'id:4', { date: '2026-11-28' }),
      match('m3', 'lic:1', 'lic:3', { piste: '2' }),
      match('m4', 'lic:2', 'id:4', { time: '15:00' }),
    ])],
  });
  assert.deepEqual(keys(ofType(deriveEvents(s), 'match')), ['match:m3:2::', 'match:m4::2026-11-28:15:00']);
});

test('arbitre : poule non finie et match de tableau non fini, même sans piste ni heure, rôle précisé', () => {
  const events = ofType(deriveEvents(fullIndividual()), 'arbitre');
  // Poule 1 finie et demi-finale jouée : pas d'affectation annoncée.
  assert.deepEqual(events, [
    {
      key: 'arbitre:A-A2-1:arb:10:1:2026-11-28:14:00',
      type: 'arbitre',
      participants: ['arb:10'],
      title: 'Arbitre : BERNARD Anne',
      body: 'Finale : DUPONT Jean contre MARTIN Paul, piste 1, 14 h',
    },
    {
      key: 'arbitre:A-A2-1:arbid:11:1:2026-11-28:14:00',
      type: 'arbitre',
      participants: ['arbid:11'],
      title: 'Arbitre : ROBERT Lise',
      body: 'Finale : DUPONT Jean contre MARTIN Paul, piste 1, 14 h (arbitre vidéo)',
    },
  ]);

  const s = snapshot({
    fencers: FENCERS,
    referees: REFEREES,
    pools: [
      pool(1, 2, ['lic:1', 'lic:2'], { piste: '3', time: '09:30', referees: [P('arb:10', 'P'), P('arbid:11', 'A')], matches: poolMatches('t1-p2', ['lic:1', 'lic:2'], false) }),
      pool(1, 3, ['lic:3', 'id:4'], { referees: [P('arbid:99')] }),
    ],
    brackets: [bracket('A-A16', 16, [match('A-A16-1', 'lic:1', 'lic:2', { referees: [P('arb:10')] })])],
  });
  assert.deepEqual(ofType(deriveEvents(s), 'arbitre').map((e) => [e.key, e.title, e.body]), [
    ['arbitre:t1-p2:arb:10:3:2026-11-28:09:30', 'Arbitre : BERNARD Anne', 'Poule 2, piste 3, 9 h 30'],
    ['arbitre:t1-p2:arbid:11:3:2026-11-28:09:30', 'Arbitre : ROBERT Lise', 'Poule 2, piste 3, 9 h 30 (deuxième arbitre)'],
    ['arbitre:t1-p3:arbid:99:::', 'Arbitre : ?', 'Poule 3'],
    ['arbitre:A-A16-1:arb:10:::', 'Arbitre : BERNARD Anne', 'Tableau de 16 : DUPONT Jean contre MARTIN Paul'],
  ]);
});

test('refereeLabel et roleText', () => {
  assert.equal(refereeLabel({ lastName: 'BERNARD', firstName: 'Anne' }), 'BERNARD Anne');
  assert.equal(refereeLabel({ lastName: '', firstName: '' }), '?');
  assert.deepEqual([roleText(null), roleText('P'), roleText('A'), roleText('V')], [null, null, 'deuxième arbitre', 'arbitre vidéo']);
});

test('titres de tableau : taille, demi-finale, finale, suite secondaire préfixée', () => {
  const s = snapshot({
    fencers: FENCERS,
    brackets: [
      bracket('A-A32', 32, [match('m1', 'lic:1', 'lic:2', { piste: '1' })]),
      bracket('A-A4', 4, [match('m2', 'lic:1', 'lic:2', { piste: '1' })]),
      bracket('A-A2', 2, [match('m3', 'lic:1', 'lic:2', { piste: '1' })]),
      bracket('B-B2', 2, [match('m4', 'lic:3', 'id:4', { piste: '1' })], 'Places 3-4'),
      bracket('C-C4', 4, [match('m5', 'lic:3', 'id:4', { piste: '1' })], 'Places 5 à 8'),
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
  assert.deepEqual([...new Set(a.map((e) => e.type))], ['poule', 'poule-terminee', 'classement-poules', 'resultat', 'match', 'arbitre']);

  const dup = snapshot({ fencers: FENCERS, pools: [pool(1, 1, ['lic:1', 'lic:1'])] });
  assert.equal(deriveEvents(dup).length, 1);
});

test('feedRanks : étape la plus avancée en haut, ordre de dérivation dans une étape', () => {
  const events = deriveEvents(fullIndividual());
  const ranks = feedRanks(events);
  const top = events[ranks.indexOf(Math.max(...ranks))]!;
  assert.equal(top.type, 'resultat');
  const byType = (t: CompetitionEvent['type']) => ranks.filter((_, i) => events[i]!.type === t);
  assert.ok(Math.min(...byType('poule-terminee')) > Math.max(...byType('poule')));
  assert.ok(Math.min(...byType('classement-poules')) > Math.max(...byType('poule-terminee')));
  assert.ok(Math.min(...byType('match')) > Math.max(...byType('classement-poules')));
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
    'classement-poules:1:lic:1',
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
    ['poule-terminee', ['eq:club exemple'], 'CLUB EXEMPLE', 'Poule 1 terminée : 1 V / 0 D'],
    ['poule-terminee', ['eq:autre club'], 'AUTRE CLUB', 'Poule 1 terminée : 0 V / 1 D'],
    ['classement-poules', ['eq:autre club'], 'AUTRE CLUB', 'Classement après les poules : 2e'],
    ['resultat', ['eq:club exemple', 'eq:autre club'], 'Finale', 'AUTRE CLUB bat CLUB EXEMPLE 45-40'],
    ['classement', ['eq:autre club'], 'AUTRE CLUB', 'Classement final : 1er'],
    ['classement', ['eq:club exemple'], 'CLUB EXEMPLE', 'Classement final : 2e'],
  ]);
});

test('match et poule : date affichée seulement si elle diffère du jour de l\'épreuve', () => {
  const s = snapshot({
    fencers: FENCERS,
    pools: [pool(1, 1, ['lic:1'], { piste: '2', time: '09:00' })],
    brackets: [bracket('A-A2', 2, [match('A-A2-1', 'lic:1', 'lic:2', { piste: '1', date: '2026-11-29', time: '10:00' })])],
  });
  const events = deriveEvents(s);
  assert.equal(ofType(events, 'poule')[0]!.body, 'Poule 1, piste 2, 9 h');
  assert.equal(ofType(events, 'match')[0]!.body, 'DUPONT Jean contre MARTIN Paul, piste 1, le 29/11, 10 h');
});

// Déroulé d'un export BellePoule capturé à chaque étape : Statut Q posé par défaut dès les poules, RangFinal écrit seulement
// après le classement, arbitres affectés aux poules et aux matchs, match non joué sans score.
test('scénario BellePoule : chaque import n\'émet que les nouveautés attendues', () => {
  const p1 = ['lic:1', 'lic:2', 'lic:3'];
  const p2 = ['id:4', 'lic:5', 'lic:6'];
  const fencers = [...FENCERS, fencer('lic:5', 'LEROY', 'Hugo'), fencer('lic:6', 'MOREAU', 'Théo')];
  const s = snapshot({
    fencers,
    referees: REFEREES,
    pools: [
      pool(1, 1, p1, { piste: '1', time: '09:00', referees: [P('arb:10')], matches: poolMatches('t1-p1', p1, false) }),
      pool(1, 2, p2, { piste: '2', time: '09:00', referees: [P('arbid:11')], matches: poolMatches('t1-p2', p2, false) }),
    ],
    roundResults: [...p1, ...p2].map((participant) => ({ round: 1, participant, rank: null, status: 'Q' as const })),
  });

  const emitted = new Set<string>();
  const importSnapshot = (snap: Snapshot): CompetitionEvent[] => {
    const fresh = deriveEvents(snap).filter((e) => !emitted.has(e.key));
    for (const e of fresh) emitted.add(e.key);
    return fresh;
  };
  const summary = (events: CompetitionEvent[]) => events.map((e) => `${e.type} ${e.participants.join(',')}`);

  // Poules publiées.
  assert.deepEqual(summary(importSnapshot(s)), [
    'poule lic:1', 'poule lic:2', 'poule lic:3', 'arbitre arb:10',
    'poule id:4', 'poule lic:5', 'poule lic:6', 'arbitre arbid:11',
  ]);

  // Poule 1 finie : ses membres seulement, aucun classement (pas de RangFinal, poule 2 en cours).
  s.pools[0]!.matches = poolMatches('t1-p1', p1);
  const afterPool1 = importSnapshot(s);
  assert.deepEqual(afterPool1.map((e) => [e.type, e.participants, e.body]), [
    ['poule-terminee', ['lic:1'], 'Poule 1 terminée : 2 V / 0 D'],
    ['poule-terminee', ['lic:2'], 'Poule 1 terminée : 1 V / 1 D'],
    ['poule-terminee', ['lic:3'], 'Poule 1 terminée : 0 V / 2 D'],
  ]);

  // Poule 2 finie puis RangFinal écrit : classement pour tous.
  s.pools[1]!.matches = poolMatches('t1-p2', p2);
  assert.deepEqual(summary(importSnapshot(s)), ['poule-terminee id:4', 'poule-terminee lic:5', 'poule-terminee lic:6']);
  s.roundResults.forEach((r, i) => { r.rank = i + 1; });
  assert.deepEqual(summary(importSnapshot(s)), [
    'classement-poules lic:1', 'classement-poules lic:2', 'classement-poules lic:3',
    'classement-poules id:4', 'classement-poules lic:5', 'classement-poules lic:6',
  ]);

  // Tableau publié sans piste ni heure : l'arbitre est prévenu, pas les tireurs.
  s.brackets = [bracket('A-A8', 8, [match('A-A8-1', 'lic:1', 'lic:6', { referees: [P('arb:10')] })])];
  assert.deepEqual(importSnapshot(s).map((e) => [e.key, e.title, e.body]), [
    ['arbitre:A-A8-1:arb:10:::', 'Arbitre : BERNARD Anne', 'Tableau de 8 : DUPONT Jean contre MOREAU Théo'],
  ]);

  // Piste ajoutée : match annoncé et arbitre renotifié.
  s.brackets[0]!.matches[0]!.piste = '4';
  assert.deepEqual(importSnapshot(s).map((e) => [e.key, e.body]), [
    ['match:A-A8-1:4::', 'DUPONT Jean contre MOREAU Théo, piste 4'],
    ['arbitre:A-A8-1:arb:10:4::', 'Tableau de 8 : DUPONT Jean contre MOREAU Théo, piste 4'],
  ]);

  // Réimport identique : rien.
  assert.deepEqual(importSnapshot(s), []);
});
