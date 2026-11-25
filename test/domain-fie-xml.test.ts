import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodeXmlBytes } from '../src/domain/text-decoding.ts';
import { ImportFormatError, parseFieXml } from '../src/domain/fie-xml.ts';
import { competitionLabel, finishedMatchCount, type Match, type Snapshot } from '../src/domain/competition.ts';

const dir = join(import.meta.dirname, 'fixtures', 'fie');
const bytes = (name: string) => new Uint8Array(readFileSync(join(dir, name)));
const load = (name: string): Snapshot => parseFieXml(decodeXmlBytes(bytes(name)));

const allMatches = (s: Snapshot): Match[] => [...s.pools.flatMap((p) => p.matches), ...s.brackets.flatMap((b) => b.matches)];
const bracket = (s: Snapshot, key: string) => {
  const b = s.brackets.find((x) => x.key === key);
  assert.ok(b, `tableau ${key}`);
  return b;
};
const fencerName = (s: Snapshot, key: string | null) => {
  const f = s.fencers.find((x) => x.key === key);
  return f ? `${f.lastName} ${f.firstName}` : null;
};

// Clés des 12 tireurs de la séquence individuelle (licence, LicenceNat, IdOrigine, puis ID).
const K = {
  1: 'lic:100001', 2: 'lic:100002', 3: 'lic:100003', 4: 'lic:100004', 5: 'lic:100005', 6: 'lic:100006',
  7: 'lic:100007', 8: 'lic:100008', 9: 'lic:FRA200009', 10: 'lic:X-0010', 11: 'id:11', 12: 'id:12',
} as const;

const indiv = (body: string, rootAttrs = '') => `<?xml version="1.0"?>
<CompetitionIndividuelle Arme="E" Sexe="M" Categorie="S" ${rootAttrs}>
<Tireurs>
<Tireur ID="1" Nom="UN" Prenom="A" Licence="L1"/>
<Tireur ID="2" Nom="DEUX" Prenom="B" Licence="L2"/>
<Tireur ID="3" Nom="TROIS" Prenom="C" Licence="L3"/>
</Tireurs>
<Phases>${body}</Phases>
</CompetitionIndividuelle>`;

// --- Décodage des octets ---

test('decodeXmlBytes : latin1 réel, UTF-8 déclaré latin1, BOM UTF-8 et UTF-16', () => {
  const latin1 = new Uint8Array([0x3c, 0x61, 0x20, 0x78, 0x3d, 0x22, 0xc9, 0x22, 0x2f, 0x3e]); // <a x="É"/>
  assert.equal(decodeXmlBytes(latin1), '<a x="É"/>');
  assert.equal(decodeXmlBytes(new Uint8Array(Buffer.from('<a x="É"/>', 'utf8'))), '<a x="É"/>');
  assert.equal(decodeXmlBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...Buffer.from('<a/>')])), '<a/>');
  assert.equal(decodeXmlBytes(new Uint8Array([0xff, 0xfe, ...Buffer.from('<é/>', 'utf16le')])), '<é/>');
  const be = Buffer.from('<é/>', 'utf16le').swap16();
  assert.equal(decodeXmlBytes(new Uint8Array([0xfe, 0xff, ...be])), '<é/>');
  // 0x92 : apostrophe typographique en Windows-1252.
  assert.equal(decodeXmlBytes(new Uint8Array([0x44, 0x92, 0x41])), 'D’A');
});

test('les fixtures ont bien les encodages annoncés', () => {
  const base = bytes('base-individuel.xml');
  assert.ok(base.includes(0xe9), 'octet latin1 « é »');
  assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(base));
  const tableau = decodeXmlBytes(bytes('individuel-tableau.xml'));
  assert.match(tableau, /encoding="iso-8859-1"/);
  assert.match(tableau, /Rémi/);
  const fini = bytes('individuel-fini.xml');
  assert.deepEqual([...fini.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
});

// --- Fichier 1 : base individuelle ---

test('base individuelle : tireurs, clés, accents latin1 et entités', () => {
  const s = load('base-individuel.xml');
  assert.equal(s.kind, 'individuel');
  assert.equal(s.title, 'CIRCUIT EX');
  assert.equal(s.weapon, 'E');
  assert.equal(s.gender, 'M');
  assert.equal(s.category, 'S');
  assert.equal(s.date, '2026-12-06');
  assert.deepEqual(s.fencers.map((f) => f.key), Object.values(K));
  assert.equal(fencerName(s, K[2]), 'MARTIN Rémi');
  assert.equal(fencerName(s, K[3]), 'BERNARD Étienne'); // &#201;
  assert.equal(fencerName(s, K[10]), "D'ALMEIDA Hugo"); // &apos;
  assert.equal(fencerName(s, K[11]), 'LEFÈVRE Gaël');
  assert.equal(s.fencers[1]!.club, "CERCLE D'ESCRIME EXEMPLE");
  assert.equal(s.fencers[0]!.nation, 'FRA');
  assert.equal(s.fencers[0]!.teamKey, null);
  assert.deepEqual(s.teams, []);
  assert.deepEqual(s.pools, []);
  assert.deepEqual(s.brackets, []);
  // Classement d'un fichier Base* : national, jamais final.
  assert.deepEqual(s.finalRanking, []);
});

// --- Fichier 2 : poules publiées ---

test('poules publiées : composition, pistes, heures, aucun match', () => {
  const s = load('individuel-poules.xml');
  assert.equal(s.title, 'Circuit exemple - Épée hommes seniors');
  assert.deepEqual(s.pools.map((p) => p.key), ['t1-p1', 't1-p2']);
  const [p1, p2] = s.pools;
  assert.equal(p1!.round, 1);
  assert.equal(p1!.number, 1);
  assert.equal(p1!.piste, '1');
  assert.equal(p2!.piste, '2');
  assert.deepEqual(p1!.schedule, { date: '2026-12-06', time: '09:30' });
  assert.deepEqual(p1!.participants, [K[1], K[4], K[5], K[8], K[9], K[12]]);
  assert.deepEqual(p2!.participants, [K[2], K[3], K[6], K[7], K[10], K[11]]);
  assert.equal(allMatches(s).length, 0);
  assert.equal(s.roundResults.length, 12);
  assert.ok(s.roundResults.every((r) => r.round === 1 && r.rank === null && r.status === null));
  assert.deepEqual(s.finalRanking, []);
});

// --- Fichier 3 : tableau en cours ---

test('tableau en cours : poules tirées, résultats de tour, exempts, quarts annoncés', () => {
  const s = load('individuel-tableau.xml');
  assert.equal(s.pools.length, 2);
  for (const p of s.pools) assert.equal(p.matches.length, 15);
  assert.ok(s.pools.flatMap((p) => p.matches).every((m) => m.winner !== null));

  const m = s.pools[0]!.matches.find((x) => x.sides.some((sd) => sd.participant === K[1]) && x.sides.some((sd) => sd.participant === K[4]))!;
  assert.equal(m.key, `t1-p1-${[K[1], K[4]].sort().join('-')}`);
  assert.equal(m.winner, K[1]);
  assert.deepEqual(m.sides[0], { participant: K[1], score: 5, status: 'V' });
  assert.equal(m.sides[1].status, 'D');

  const r = (id: keyof typeof K) => s.roundResults.find((x) => x.participant === K[id]);
  assert.deepEqual(r(2), { round: 1, participant: K[2], rank: 1, status: 'Q' });
  assert.deepEqual(r(11), { round: 1, participant: K[11], rank: 12, status: 'N' });

  assert.deepEqual(s.brackets.map((b) => b.key), ['A-A16', 'A-A8', 'A-A4', 'A-A2']);
  const a16 = bracket(s, 'A-A16');
  assert.equal(a16.size, 16);
  assert.equal(a16.suiteTitle, 'Tableau principal');
  assert.equal(a16.matches.length, 8);
  const bye = a16.matches[0]!;
  assert.equal(bye.key, 'A-A16-m1');
  assert.deepEqual(bye.sides[1], { participant: null, score: null, status: null });
  assert.equal(bye.winner, K[2], 'exempt non marqué : le participant seul passe');
  const upset = a16.matches[1]!;
  assert.equal(upset.winner, K[9]);
  assert.equal(upset.piste, '2');
  assert.deepEqual(upset.schedule, { date: '2026-12-06', time: '13:00' });

  const a8 = bracket(s, 'A-A8');
  assert.equal(a8.matches.length, 4);
  for (const q of a8.matches) {
    assert.equal(q.winner, null);
    assert.ok(q.sides.every((sd) => sd.participant !== null && sd.score === null && sd.status === null));
    assert.equal(q.schedule.time, '14:00');
  }
  assert.deepEqual(a8.matches[0]!.sides.map((sd) => sd.participant), [K[2], K[9]]);
  assert.equal(a8.matches[0]!.piste, '1');
  // Tableaux suivants vides : pas d'exempt hors premier tableau.
  assert.ok(bracket(s, 'A-A4').matches.every((x) => x.winner === null));
  assert.deepEqual(s.finalRanking, [], 'finale non jouée');
  assert.equal(finishedMatchCount(s), 30 + 8);
});

// --- Fichier 4 : compétition terminée ---

test('compétition terminée : finale, petite finale, classement final', () => {
  const s = load('individuel-fini.xml');
  assert.deepEqual(s.brackets.map((b) => b.key), ['A-A16', 'A-A8', 'A-A4', 'A-A2', 'B-B2']);
  const final = bracket(s, 'A-A2');
  assert.equal(final.size, 2);
  assert.equal(final.matches[0]!.winner, K[2]);
  const b2 = bracket(s, 'B-B2');
  assert.equal(b2.suiteTitle, 'Places 3-4');
  assert.equal(b2.matches[0]!.winner, K[4]);
  assert.deepEqual(s.finalRanking.slice(0, 4), [
    { participant: K[2], rank: 1 }, { participant: K[1], rank: 2 },
    { participant: K[4], rank: 3 }, { participant: K[3], rank: 4 },
  ]);
  assert.equal(s.finalRanking.length, 12);
  assert.deepEqual(s.finalRanking.map((x) => x.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test('clés stables entre les fichiers 2, 3 et 4', () => {
  const [s2, s3, s4] = ['individuel-poules.xml', 'individuel-tableau.xml', 'individuel-fini.xml'].map(load);
  assert.deepEqual(s2!.fencers, s3!.fencers);
  assert.deepEqual(s3!.fencers, s4!.fencers);
  assert.deepEqual(s2!.pools.map((p) => [p.key, p.participants]), s3!.pools.map((p) => [p.key, p.participants]));
  assert.deepEqual(s3!.pools.map((p) => p.matches.map((m) => m.key)), s4!.pools.map((p) => p.matches.map((m) => m.key)));
  const keys3 = allMatches(s3!).map((m) => m.key);
  const keys4 = new Set(allMatches(s4!).map((m) => m.key));
  assert.ok(keys3.every((k) => keys4.has(k)));
  // Les quarts annoncés dans 3 sont les mêmes matchs (mêmes participants) dans 4.
  const q3 = bracket(s3!, 'A-A8').matches, q4 = bracket(s4!, 'A-A8').matches;
  assert.deepEqual(q3.map((m) => m.sides.map((sd) => sd.participant)), q4.map((m) => m.sides.map((sd) => sd.participant)));
  assert.equal(new Set(keys3).size, keys3.length, 'clés uniques');
  // Même tireurs que la base d'inscriptions.
  assert.deepEqual(load('base-individuel.xml').fencers.map((f) => f.key), s2!.fencers.map((f) => f.key));
});

// --- Fichier 5 : équipes ---

test('équipes : équipes imbriquées, Equipe REF, assauts ignorés', () => {
  const s = load('equipes-tableau.xml');
  assert.equal(s.kind, 'equipes');
  assert.equal(s.title, 'Coupe exemple - Fleuret dames par équipes');
  assert.deepEqual(s.teams.map((t) => t.key), ['eq:CLUB EXEMPLE', "eq:CERCLE D'ESCRIME EXEMPLE", "eq:SALLE D'ARMES TEST", 'eq:ÉQUIPE DÉMO']);
  assert.equal(s.teams[3]!.name, 'ÉQUIPE DÉMO');
  assert.equal(s.teams[3]!.club, 'CLUB DÉMO');
  assert.equal(s.fencers.length, 12);
  assert.equal(s.fencers[0]!.teamKey, 'eq:CLUB EXEMPLE');
  assert.equal(s.fencers[11]!.teamKey, 'eq:ÉQUIPE DÉMO');
  const a4 = bracket(s, 'A-A4');
  assert.deepEqual(a4.matches.map((m) => m.sides.map((sd) => sd.participant)), [
    ['eq:CLUB EXEMPLE', 'eq:ÉQUIPE DÉMO'], ["eq:CERCLE D'ESCRIME EXEMPLE", "eq:SALLE D'ARMES TEST"],
  ]);
  assert.deepEqual(a4.matches.map((m) => m.sides.map((sd) => sd.score)), [[45, 38], [41, 45]]);
  assert.deepEqual(a4.matches.map((m) => m.winner), ['eq:CLUB EXEMPLE', "eq:SALLE D'ARMES TEST"]);
  const fin = bracket(s, 'A-A2').matches[0]!;
  assert.equal(fin.winner, null);
  assert.deepEqual(fin.schedule, { date: '2026-12-13', time: '15:00' });
  assert.deepEqual(s.finalRanking, []);
});

// --- Fichier 6 : base équipes d'extranet ---

test('base équipes d\'extranet : équipes déduites de l\'attribut Equipe, nom normalisé', () => {
  const s = load('base-equipes-extranet.xml');
  assert.equal(s.kind, 'equipes');
  assert.equal(s.title, 'Sabre hommes seniors');
  assert.deepEqual(s.teams.map((t) => t.key), ['eq:CLUB EXEMPLE', "eq:CERCLE D'ESCRIME EXEMPLE", 'eq:ÉQUIPE DÉMO']);
  assert.equal(s.teams[0]!.name, 'CLUB EXEMPLE');
  assert.deepEqual(s.fencers.map((f) => f.teamKey), [
    'eq:CLUB EXEMPLE', 'eq:CLUB EXEMPLE', 'eq:CLUB EXEMPLE',
    "eq:CERCLE D'ESCRIME EXEMPLE", "eq:CERCLE D'ESCRIME EXEMPLE", "eq:CERCLE D'ESCRIME EXEMPLE",
    'eq:ÉQUIPE DÉMO', 'eq:ÉQUIPE DÉMO',
  ]);
  assert.deepEqual(s.finalRanking, []);
});

// --- Règles ponctuelles (XML en ligne) ---

test('vainqueur : abandon, exclusion, forfait, statut en minuscules', () => {
  const s = parseFieXml(indiv(`<PhaseDeTableaux><SuiteDeTableaux ID="A"><Tableau ID="A4" Taille="4">
<Match ID="1"><Tireur REF="1" Score="3" Statut="A"/><Tireur REF="2" Score="4"/></Match>
<Match ID="2"><Tireur REF="1" Statut="F"/><Tireur REF="3"/></Match>
<Match ID="3"><Tireur REF="2" Score="2" Statut="E"/><Tireur REF="3" Score="5" Statut="E"/></Match>
<Match ID="4"><Tireur REF="2" Score="15" statut="v"/><Tireur REF="3" Score="9" STATUT="d"/></Match>
</Tableau></SuiteDeTableaux></PhaseDeTableaux>`));
  const ms = s.brackets[0]!.matches;
  assert.deepEqual(ms.map((m) => m.winner), ['lic:L2', 'lic:L3', null, 'lic:L2']);
  assert.deepEqual(ms[3]!.sides.map((sd) => sd.status), ['V', 'D']);
});

test('participant seul : exempt dans le premier tableau, adversaire attendu ensuite', () => {
  const s = parseFieXml(indiv(`<PhaseDeTableaux><SuiteDeTableaux ID="A">
<Tableau ID="A4" Taille="4"><Match ID="1"><Tireur REF="1"/><Tireur/></Match><Match ID="2"><Tireur/><Tireur REF="2" Statut="Q"/></Match></Tableau>
<Tableau ID="A2" Taille="2"><Match ID="1"><Tireur REF="1"/><Tireur/></Match></Tableau>
</SuiteDeTableaux></PhaseDeTableaux>`));
  const [a4, a2] = s.brackets;
  assert.deepEqual(a4!.matches.map((m) => m.winner), ['lic:L1', 'lic:L2']);
  assert.equal(a2!.matches[0]!.winner, null);
});

test('suite de classement : un perdant seul attend son adversaire, il n\'est pas exempt', () => {
  const s = parseFieXml(indiv(`<PhaseDeTableaux>
<SuiteDeTableaux ID="A"><Tableau ID="A4" Taille="4"><Match ID="1"><Tireur REF="1" Score="15" Statut="V"/><Tireur REF="2" Score="9" Statut="D"/></Match></Tableau></SuiteDeTableaux>
<SuiteDeTableaux ID="B" Titre="Places 3-4"><Tableau ID="B2" Taille="2"><Match ID="1"><Tireur REF="2"/><Tireur/></Match>
<Match ID="2"><Tireur REF="3" Statut="V"/><Tireur/></Match></Tableau></SuiteDeTableaux>
</PhaseDeTableaux>`));
  const b2 = s.brackets.find((b) => b.key === 'B-B2')!;
  assert.deepEqual(b2.matches.map((m) => m.winner), [null, 'lic:L3']);
  assert.equal(finishedMatchCount(s), 2);
});

test('attributs et éléments sans casse, attributs inconnus ignorés, REF inconnue', () => {
  const xml = `<competitionindividuelle arme="f" SEXE="F" categorie="M17" date="1.2.2027" Inconnu="x">
<tireurs><TIREUR id="1" nom="UN" prenom="A" licence=" L1 " Bidule="y"/></tireurs>
<Phases><TourDePoules><Poule ID="3" Heure="9h05"><Tireur REF="1"/><Tireur REF="99"/></Poule></TourDePoules></Phases>
</competitionindividuelle>`;
  const s = parseFieXml(xml);
  assert.equal(s.weapon, 'F');
  assert.equal(s.gender, 'F');
  assert.equal(s.title, 'Fleuret dames M17');
  assert.equal(s.date, '2027-02-01');
  assert.equal(s.fencers[0]!.key, 'lic:L1');
  assert.equal(s.pools[0]!.key, 't1-p3');
  assert.equal(s.pools[0]!.schedule.time, '09:05');
  assert.deepEqual(s.pools[0]!.participants, ['lic:L1', 'id:99']);
});

test('plusieurs tours de poules : clé de poule par tour', () => {
  const s = parseFieXml(indiv(`<TourDePoules><Poule ID="1"><Tireur REF="1"/></Poule></TourDePoules>
<TourDePoules><Tireur REF="1" RangFinal="1" Statut="Q"/><Poule ID="1"><Tireur REF="1"/></Poule></TourDePoules>`));
  assert.deepEqual(s.pools.map((p) => [p.key, p.round]), [['t1-p1', 1], ['t2-p1', 2]]);
  assert.deepEqual(s.roundResults, [{ round: 2, participant: 'lic:L1', rank: 1, status: 'Q' }]);
});

test('titre : TitreLong, sinon TitreCourt, sinon libellé construit', () => {
  const head = (a: string) => parseFieXml(`<BaseCompetitionIndividuelle ${a}/>`).title;
  assert.equal(head('TitreLong="Long" TitreCourt="Court"'), 'Long');
  assert.equal(head('TitreCourt="Court" Arme="E"'), 'Court');
  assert.equal(head('Arme="E" Sexe="F" Categorie="V"'), 'Épée dames vétérans');
  assert.equal(head(''), 'Compétition');
});

test('libellé arme, sexe, catégorie : catégorie abrégée ou en toutes lettres, inconnue gardée telle quelle', () => {
  assert.equal(competitionLabel('E', 'M', 'S'), 'Épée hommes seniors');
  assert.equal(competitionLabel('E', 'M', 'SENIOR'), 'Épée hommes seniors');
  assert.equal(competitionLabel('S', 'X', 'M17'), 'Sabre mixte M17');
  assert.equal(competitionLabel(null, null, null), '');
});

test('classement de tête ignoré tant que la finale n\'est pas jouée', () => {
  const xml = (statut: string) => `<CompetitionIndividuelle>
<Tireurs><Tireur ID="1" Licence="L1" Classement="2"/><Tireur ID="2" Licence="L2" Classement="1"/></Tireurs>
<Phases><PhaseDeTableaux><SuiteDeTableaux ID="A"><Tableau ID="A2" Taille="2">
<Match ID="1"><Tireur REF="1" ${statut}/><Tireur REF="2"/></Match></Tableau></SuiteDeTableaux></PhaseDeTableaux></Phases>
</CompetitionIndividuelle>`;
  assert.deepEqual(parseFieXml(xml('')).finalRanking, []);
  assert.deepEqual(parseFieXml(xml('Statut="D"')).finalRanking, []);
  assert.deepEqual(parseFieXml(xml('Statut="V"')).finalRanking, [{ participant: 'lic:L2', rank: 1 }, { participant: 'lic:L1', rank: 2 }]);
});

// --- Identité de l'épreuve et arbitres ---

test('identité : ID fédéral, organisateur et lieu ; null si absent, vide ou zéros', () => {
  const head = (a: string) => parseFieXml(`<CompetitionIndividuelle ${a}/>`);
  const s = head('ID=" 123 " Organisateur="  Club X  " Lieu="Salle Y"');
  assert.deepEqual([s.federationId, s.organizer, s.place], ['123', 'Club X', 'Salle Y']);
  for (const a of ['', 'ID="" Organisateur="" Lieu="  "', 'ID="0"', 'ID="0000"']) {
    const e = head(a);
    assert.deepEqual([e.federationId, e.organizer, e.place], [null, null, null], a);
  }
  assert.equal(head('ID="0100"').federationId, '0100');
});

test('arbitres de tête : clé par licence, sinon ID ; jamais de date de naissance', () => {
  const s = parseFieXml(`<CompetitionIndividuelle><Arbitres>
<Arbitre ID="1" Nom="UN" Prenom="A" Club="C1" Nation="FRA" Licence="L1" DateNaissance="01.01.1990"/>
<Arbitre ID="2" Nom="DEUX" Prenom="B" LicenceNat="L2"/>
<Arbitre ID="3" Nom="TROIS" Prenom="C" IdOrigine="L3"/>
<Arbitre ID="4" Nom="QUATRE" Prenom="D"/>
<Arbitre Nom="SANS ID"/>
</Arbitres></CompetitionIndividuelle>`);
  assert.deepEqual(s.referees, [
    { key: 'arb:L1', lastName: 'UN', firstName: 'A', club: 'C1', nation: 'FRA' },
    { key: 'arb:L2', lastName: 'DEUX', firstName: 'B', club: null, nation: null },
    { key: 'arb:L3', lastName: 'TROIS', firstName: 'C', club: null, nation: null },
    { key: 'arbid:4', lastName: 'QUATRE', firstName: 'D', club: null, nation: null },
  ]);
});

test('affectations d\'arbitres : REF vers la clé de tête, REF inconnue, Role P/A/V sinon null', () => {
  const s = parseFieXml(`<CompetitionIndividuelle>
<Tireurs><Tireur ID="1" Licence="L1"/><Tireur ID="2" Licence="L2"/></Tireurs>
<Arbitres><Arbitre ID="7" Licence="A7"/></Arbitres>
<Phases><TourDePoules><Poule ID="1"><Arbitre REF="7" Role="p"/><Arbitre REF="99" Role="A"/><Arbitre/><Tireur REF="1"/><Tireur REF="2"/></Poule></TourDePoules>
<PhaseDeTableaux><SuiteDeTableaux ID="A"><Tableau ID="A2" Taille="2">
<Match ID="1"><Arbitre REF="7" Role="V"/><Arbitre REF="7" Role="Arbitre"/><Tireur REF="1"/><Tireur REF="2"/></Match>
<Match ID="2"><Tireur REF="1"/><Tireur REF="2"/></Match>
</Tableau></SuiteDeTableaux></PhaseDeTableaux></Phases></CompetitionIndividuelle>`);
  assert.deepEqual(s.pools[0]!.referees, [{ referee: 'arb:A7', role: 'P' }, { referee: 'arbid:99', role: 'A' }]);
  const [m1, m2] = s.brackets[0]!.matches;
  assert.deepEqual(m1!.referees, [{ referee: 'arb:A7', role: 'V' }, { referee: 'arb:A7', role: null }]);
  assert.deepEqual(m2!.referees, []);
});

test('anciennes fixtures : arbitres de tête, Role « Arbitre » non reconnu, tableaux vides sans affectation', () => {
  const base = load('base-individuel.xml');
  assert.deepEqual(base.referees.map((r) => r.key), ['arbid:1', 'arbid:2', 'arbid:3', 'arbid:4']);
  assert.equal(base.federationId, '1');
  assert.equal(base.organizer, null);
  const s = load('individuel-poules.xml');
  assert.deepEqual(s.pools.map((p) => p.referees), [[{ referee: 'arbid:1', role: null }], [{ referee: 'arbid:3', role: null }]]);
  assert.ok(allMatches(load('individuel-tableau.xml')).every((m) => Array.isArray(m.referees)));
});

// --- Captures réelles anonymisées : BellePoule (12 étapes d'une même épreuve) ---

const BP = ['01-appel', '02-presents', '03-poules-arbitre-piste-heure', '04-poules-en-cours', '05-poules-finies-avant-classement',
  '06-poules-finies-avec-classement', '07-tableau', '08-tableau-pistes-arbitres-heure', '09-tableau-tour-suivant',
  '10-tableau-fini-avant-classement', '11-tableau-fini-avec-classement', '12-competition-finie'];
const bp = BP.map((n) => load(`bellepoule/${n}.cotcot`));
const bpAt = (step: number) => bp[step - 1]!;
const ARB = 'arb:900109';

test('BellePoule : identité de l\'épreuve, UTF-8, arbitre de tête', () => {
  for (const s of bp) {
    assert.equal(s.federationId, '900003');
    assert.equal(s.organizer, 'Club Organisateur Épée');
    assert.equal(s.place, 'Gymnase Exemple');
    assert.equal(s.title, 'Championnat départemental exemple');
    assert.equal(s.category, 'M13');
    assert.deepEqual(s.referees, [{ key: ARB, lastName: 'INDIA', firstName: 'Chloé', club: 'CLUB EXEMPLE E', nation: 'FRA' }]);
  }
  assert.equal(bpAt(1).fencers.length, 8);
  assert.ok(bpAt(1).fencers.some((f) => f.firstName === 'Élodie'));
});

test('BellePoule : clés stables sur les 12 captures', () => {
  const sorted = (xs: string[]) => [...xs].sort();
  const fencerKeys = sorted(bpAt(1).fencers.map((f) => f.key));
  // L'ID interne d'un tireur change entre l'appel (licence) et les poules (numéro) : la clé repose sur la licence.
  for (const s of bp) assert.deepEqual(sorted(s.fencers.map((f) => f.key)), fencerKeys);

  const poolShape = (s: Snapshot) => s.pools.map((p) => [p.key, p.participants, p.matches.map((m) => m.key), p.referees]);
  for (const s of bp.slice(3)) assert.deepEqual(poolShape(s), poolShape(bpAt(3)));
  assert.deepEqual(bpAt(3).pools.map((p) => p.key), ['t1-p1', 't1-p2']);

  const bracketKeys = (s: Snapshot) => s.brackets.flatMap((b) => b.matches.map((m) => m.key));
  assert.deepEqual(bracketKeys(bpAt(7)), ['0-A8-m1', '0-A8-m2', '0-A8-m3', '0-A8-m4', '0-A4-m1', '0-A4-m2', '0-A2-m1']);
  for (const s of bp.slice(7)) assert.deepEqual(bracketKeys(s), bracketKeys(bpAt(7)));

  // Un match garde sa clé une fois ses deux tireurs connus.
  const sidesByKey = (s: Snapshot) => new Map(allMatches(s).map((m) => [m.key, m.sides.map((sd) => sd.participant).join('|')]));
  const later = sidesByKey(bpAt(12));
  for (const s of bp) for (const [k, v] of sidesByKey(s)) if (v.split('|').every(Boolean)) assert.equal(later.get(k), v, k);
  for (const s of bp) {
    const keys = allMatches(s).map((m) => m.key);
    assert.equal(new Set(keys).size, keys.length, 'clés uniques');
  }
});

test('BellePoule : match non joué (Tireur REF sans Score) sans vainqueur, poule terminée ensuite', () => {
  const p3 = bpAt(3).pools;
  for (const m of p3.flatMap((p) => p.matches)) {
    assert.equal(m.winner, null);
    assert.ok(m.sides.every((sd) => sd.participant !== null && sd.score === null && sd.status === null));
  }
  const [q1, q2] = bpAt(4).pools;
  assert.ok(q1!.matches.every((m) => m.winner !== null), 'poule 1 finie');
  assert.ok(q2!.matches.every((m) => m.winner === null), 'poule 2 pas commencée');
  assert.equal(q2!.matches.length, 6);
  assert.ok(bpAt(5).pools.every((p) => p.matches.every((m) => m.winner !== null)));
});

test('BellePoule : Statut Q posé dès les poules, RangFinal seulement après classement', () => {
  for (const step of [3, 4, 5]) {
    const rr = bpAt(step).roundResults;
    assert.equal(rr.length, 7);
    assert.ok(rr.every((r) => r.round === 1 && r.status === 'Q' && r.rank === null), `capture ${step}`);
  }
  const ranks = bpAt(6).roundResults.map((r) => r.rank).sort((a, b) => a! - b!);
  assert.deepEqual(ranks, [1, 2, 3, 4, 5, 6, 7]);
});

test('BellePoule : arbitres de poule et de match sans Role, piste et heure', () => {
  const [p1, p2] = bpAt(3).pools;
  assert.deepEqual(p1!.referees, []);
  assert.deepEqual(p2!.referees, [{ referee: ARB, role: null }]);
  assert.equal(p2!.piste, '2');
  assert.deepEqual(p2!.schedule, { date: '2026-11-25', time: '21:45' });

  const m = (step: number, key: string) => allMatches(bpAt(step)).find((x) => x.key === key)!;
  assert.deepEqual(m(7, '0-A8-m2').referees, []);
  assert.equal(m(7, '0-A8-m2').piste, null);
  assert.deepEqual(m(8, '0-A8-m2').referees, [{ referee: ARB, role: null }]);
  assert.equal(m(8, '0-A8-m2').piste, '1');
  assert.deepEqual(m(8, '0-A8-m2').schedule, { date: '2026-11-25', time: '22:00' });
  assert.deepEqual(m(9, '0-A4-m1').referees, [{ referee: ARB, role: null }]);
  assert.equal(m(9, '0-A4-m1').winner, null);
  // Exempt du premier tableau : Statut V posé par BellePoule.
  assert.equal(m(7, '0-A8-m1').winner, m(7, '0-A8-m1').sides[0].participant);
});

test('BellePoule : classement final seulement dans la dernière capture', () => {
  for (const s of bp.slice(0, 11)) assert.deepEqual(s.finalRanking, []);
  const fin = bpAt(12);
  assert.equal(fin.finalRanking.length, 7);
  assert.equal(fin.finalRanking[0]!.participant, bracket(fin, '0-A2').matches[0]!.winner);
});

// --- Captures réelles anonymisées : Engarde ---

test('Engarde : inscription et résultats de la même épreuve partagent l\'ID fédéral', () => {
  const ins = load('engarde/inscription-hm15.xml');
  const hm = load('engarde/resultats-hm15.xml');
  const dm = load('engarde/resultats-dm15.xml');
  assert.equal(ins.federationId, '900001');
  assert.equal(hm.federationId, ins.federationId);
  assert.equal(dm.federationId, '900002');
  // Inscription : TitreLong avec espaces de tête, ni organisateur ni lieu.
  assert.match(decodeXmlBytes(bytes('engarde/inscription-hm15.xml')), /TitreLong="  Circuit exemple"/);
  assert.equal(ins.title, 'Circuit exemple');
  assert.deepEqual([ins.organizer, ins.place], [null, null]);
  assert.equal(hm.title, 'Circuit exemple M15 Hommes');
  assert.deepEqual([hm.organizer, hm.place], ['Club Organisateur Epee', 'Gymnase Exemple']);
  assert.deepEqual([dm.title, dm.gender, dm.category], ['Circuit exemple M15 Dames', 'F', 'M15']);
  // Même tireurs (licences) entre inscription et résultats.
  const keys = (s: Snapshot) => s.fencers.map((f) => f.key).sort();
  assert.ok(keys(ins).every((k) => keys(hm).includes(k)));
  // Fichiers en ISO-8859-1 réel.
  assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes('engarde/resultats-hm15.xml')));
  assert.ok(hm.referees.some((r) => r.firstName === 'Amélie'));
});

test('Engarde : arbitres de tête, de poule et de match avec Role', () => {
  const ins = load('engarde/inscription-hm15.xml');
  assert.deepEqual(ins.referees.map((r) => r.key), ['arb:900125', 'arb:900126', 'arb:900127', 'arb:900128', 'arb:900129']);

  const hm = load('engarde/resultats-hm15.xml');
  assert.equal(hm.referees.length, 10);
  assert.ok(hm.referees.some((r) => r.key === 'arbid:15'), 'arbitre sans licence : clé par ID');
  assert.ok(hm.referees.some((r) => r.key === 'arb:900127'), 'arbitre avec IdOrigine');
  assert.deepEqual(hm.pools.map((p) => p.referees), [
    [{ referee: 'arbid:12', role: 'P' }, { referee: 'arbid:20', role: 'A' }],
    [{ referee: 'arbid:15', role: 'P' }, { referee: 'arbid:13', role: 'A' }],
    [{ referee: 'arb:900127', role: 'P' }, { referee: 'arb:900125', role: 'A' }],
  ]);
  const semi = bracket(hm, 'SuiteTab_A-A4').matches[0]!;
  assert.deepEqual(semi.referees, [{ referee: 'arbid:22', role: 'P' }, { referee: 'arbid:21', role: 'A' }], 'REF absente de la tête');
  assert.equal(semi.piste, '1');
  const bye = bracket(hm, 'SuiteTab_A-A32').matches[0]!;
  assert.deepEqual(bye.referees, []);

  const dm = load('engarde/resultats-dm15.xml');
  assert.deepEqual(dm.pools[0]!.referees, [{ referee: 'arb:900126', role: 'P' }, { referee: 'arb:900129', role: 'A' }]);
  // Arbitre inscrit sur les deux épreuves : même clé.
  assert.ok(ins.referees.some((r) => r.key === 'arb:900126'));
  assert.equal(dm.finalRanking.length, 6);
});

// --- Plusieurs tours de poules (fichier construit) ---

test('plusieurs tours de poules : poules et classements par tour, puis tableau', () => {
  const s = load('plusieurs-tours.xml');
  assert.deepEqual([s.federationId, s.organizer, s.place], ['900004', 'Club Organisateur Fleuret', 'Salle Exemple']);
  assert.deepEqual(s.pools.map((p) => [p.key, p.round, p.number]), [['t1-p1', 1, 1], ['t1-p2', 1, 2], ['t2-p1', 2, 1]]);
  assert.deepEqual(s.pools.map((p) => p.matches.length), [3, 3, 6]);
  assert.ok(s.pools.every((p) => p.matches.every((m) => m.winner !== null)));
  const byRound = (round: number) => s.roundResults.filter((r) => r.round === round).map((r) => [r.participant, r.rank, r.status]);
  assert.deepEqual(byRound(1), [
    ['lic:910001', 1, 'Q'], ['lic:910004', 2, 'Q'], ['lic:910002', 3, 'Q'], ['lic:910005', 4, 'Q'], ['lic:910003', 5, 'N'], ['lic:910006', 6, 'N'],
  ]);
  assert.deepEqual(byRound(2), [['lic:910004', 1, 'Q'], ['lic:910001', 2, 'Q'], ['lic:910005', 3, 'Q'], ['lic:910002', 4, 'Q']]);
  assert.deepEqual(s.pools[2]!.referees, [{ referee: 'arb:910101', role: 'P' }, { referee: 'arbid:2', role: 'A' }]);
  const a4 = bracket(s, 'A-A4');
  assert.deepEqual(a4.matches[0]!.referees, [{ referee: 'arb:910101', role: 'P' }, { referee: 'arbid:2', role: 'V' }]);
  assert.deepEqual(a4.matches.map((m) => m.winner), [null, null]);
  assert.deepEqual(s.finalRanking, []);
});

// --- Sécurité et erreurs ---

test('DOCTYPE avec entités internes (billion laughs) : jamais expansées', () => {
  const lol = ['<!ENTITY lol "lol">'];
  for (let i = 1; i <= 9; i++) lol.push(`<!ENTITY lol${i} "${`&lol${i === 1 ? '' : i - 1};`.repeat(10)}">`);
  const xml = `<?xml version="1.0"?><!DOCTYPE BaseCompetitionIndividuelle [${lol.join('')}]>
<BaseCompetitionIndividuelle TitreLong="&lol9;"><Tireurs><Tireur ID="1" Nom="&lol9;" Prenom="&amp;&#233;&#xE9;&lt;"/></Tireurs></BaseCompetitionIndividuelle>`;
  let s: Snapshot | undefined;
  try {
    s = parseFieXml(xml);
  } catch (e) {
    assert.ok(e instanceof ImportFormatError, 'seule une ImportFormatError est admise');
    return;
  }
  assert.equal(s.title, '&lol9;');
  assert.equal(s.fencers[0]!.lastName, '&lol9;');
  assert.equal(s.fencers[0]!.firstName, '&éé<');
});

test('entité externe : refusée sans lecture de fichier', () => {
  const xml = `<?xml version="1.0"?><!DOCTYPE BaseCompetitionIndividuelle [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<BaseCompetitionIndividuelle TitreLong="&xxe;"/>`;
  try {
    const s = parseFieXml(xml);
    assert.equal(s.title, '&xxe;');
  } catch (e) {
    assert.ok(e instanceof ImportFormatError);
    assert.equal(e.code, 'invalid_xml');
  }
});

test('texte non XML et XML mal formé : invalid_xml', () => {
  for (const text of ['Ceci n\'est pas du XML', '', '<CompetitionIndividuelle><Tireurs></CompetitionIndividuelle>', '<CompetitionIndividuelle']) {
    assert.throws(() => parseFieXml(text), (e: unknown) => e instanceof ImportFormatError && e.code === 'invalid_xml', JSON.stringify(text));
  }
});

test('racine inconnue : unsupported_format', () => {
  assert.throws(() => parseFieXml('<?xml version="1.0"?><Classement><Tireur/></Classement>'),
    (e: unknown) => e instanceof ImportFormatError && e.code === 'unsupported_format' && /Classement/.test(e.message));
});
