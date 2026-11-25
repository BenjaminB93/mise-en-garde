import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Snapshot } from '../src/domain/competition.ts';
import {
  chooseMeet, competitionTitle, identityKey, MEET_WINDOW_DAYS, meetTitle, meetTitleKey, organizerKey, stillFits, type MeetCandidate,
} from '../src/domain/meets.ts';

function snapshot(o: Partial<Snapshot> = {}): Snapshot {
  return {
    kind: 'individuel', title: 'Circuit exemple M15 Hommes', federationId: null, organizer: 'Club Exemple', place: null,
    weapon: 'E', gender: 'M', category: 'M15', date: '2026-11-28',
    fencers: [], teams: [], referees: [], pools: [], roundResults: [], brackets: [], finalRanking: [],
    ...o,
  };
}

function candidate(id: number, organizer: string | null, start: string | null, title = 'Circuit exemple', end = start): MeetCandidate {
  return { id, organizerKey: organizerKey(organizer), titleKey: meetTitleKey(snapshot({ title })), start, end };
}

test('organizerKey : accents, casse, espaces et ponctuation ignorés', () => {
  const key = organizerKey('Club Organisateur Épée');
  assert.equal(key, 'club organisateur epee');
  for (const variant of ['Club Organisateur Epee', 'CLUB ORGANISATEUR ÉPÉE', '  club   organisateur\tepee ', 'Club-Organisateur, Épée.', 'club_organisateur/epee']) {
    assert.equal(organizerKey(variant), key, variant);
  }
});

test('organizerKey : null ou vide → null', () => {
  assert.equal(organizerKey(null), null);
  assert.equal(organizerKey(''), null);
  assert.equal(organizerKey('  -- . '), null);
});

test('identityKey avec ID fédéral : ID + arme, sexe, catégorie en majuscules', () => {
  assert.equal(identityKey(snapshot({ federationId: '1234', category: ' m15 ' })), 'fed:1234:EM:M15');
  // Le titre et la date n'entrent pas dans la clé : inscription et résultats d'une même épreuve se retrouvent.
  assert.equal(
    identityKey(snapshot({ federationId: '1234', title: '  Circuit exemple', date: null })),
    identityKey(snapshot({ federationId: '1234', title: 'Circuit exemple M15 Hommes' })),
  );
  assert.notEqual(identityKey(snapshot({ federationId: '1234', gender: 'F' })), identityKey(snapshot({ federationId: '1234' })));
});

test('identityKey sans ID fédéral : titre normalisé + date + arme, sexe, catégorie', () => {
  assert.equal(identityKey(snapshot({ title: 'Circuit Exemple — M15 Hommes' })), 't:circuit exemple m15 hommes:2026-11-28:EM:M15');
  assert.equal(identityKey(snapshot({ weapon: null, gender: null, category: null, date: null })), 't:circuit exemple m15 hommes:::');
});

test('meetTitle : mots finaux de catégorie retirés', () => {
  assert.equal(meetTitle(snapshot({ title: 'Circuit exemple M15 Hommes' })), 'Circuit exemple');
  assert.equal(meetTitle(snapshot({ title: 'Circuit exemple M15 Dames', gender: 'F' })), 'Circuit exemple');
  assert.equal(meetTitle(snapshot({ title: '  Circuit   exemple ' })), 'Circuit exemple');
  assert.equal(meetTitle(snapshot({ title: 'Championnat départemental exemple' })), 'Championnat départemental exemple');
  assert.equal(meetTitle(snapshot({ title: 'Tournoi exemple - Épée Vétérans V2 Mixte', gender: 'X', category: 'V2' })), 'Tournoi exemple');
  assert.equal(meetTitle(snapshot({ title: 'Tournoi exemple FD', category: 'FD' })), 'Tournoi exemple');
  // Seuls les mots finaux sont retirés.
  assert.equal(meetTitle(snapshot({ title: 'M15 de exemple' })), 'M15 de exemple');
});

test('meetTitle : titre complet si tout est catégorie', () => {
  assert.equal(meetTitle(snapshot({ title: 'Épée Dames Seniors', gender: 'F', category: 'S' })), 'Épée Dames Seniors');
  assert.equal(meetTitle(snapshot({ title: ' M15  Hommes ' })), 'M15 Hommes');
});

test('competitionTitle : libellé construit, sinon titre', () => {
  assert.equal(competitionTitle(snapshot()), 'Épée hommes M15');
  assert.equal(competitionTitle(snapshot({ weapon: null, gender: null, category: null })), 'Circuit exemple M15 Hommes');
});

test('chooseMeet : fenêtre de 5 jours autour du début', () => {
  assert.equal(MEET_WINDOW_DAYS, 5);
  const s = (date: string) => snapshot({ date, organizer: 'CLUB  exemple.' });
  const meets = [candidate(1, 'Club Exemple', '2026-11-28')];
  assert.equal(chooseMeet(meets, s('2026-12-02')), 1);  // 4 j
  assert.equal(chooseMeet(meets, s('2026-12-03')), 1);  // 5 j
  assert.equal(chooseMeet(meets, s('2026-11-23')), 1);  // 5 j avant
  assert.equal(chooseMeet(meets, s('2026-12-04')), null); // 6 j
  assert.equal(chooseMeet(meets, s('2026-12-05')), null); // 7 j
});

test('chooseMeet : à 5 jours au plus de toutes les dates du regroupement', () => {
  const meets = [candidate(1, 'Club Exemple', '2026-11-25', 'Circuit exemple', '2026-11-28')];
  assert.equal(chooseMeet(meets, snapshot({ date: '2026-11-30' })), 1);  // 5 j du début, 2 j de la fin
  assert.equal(chooseMeet(meets, snapshot({ date: '2026-11-22' })), null); // 3 j du début, 6 j de la fin
  assert.equal(chooseMeet(meets, snapshot({ date: '2026-12-01' })), null); // 6 j du début
});

test('chooseMeet : organisateur différent ou date absente → null', () => {
  const meets = [candidate(1, 'Club Exemple', '2026-11-28'), candidate(2, null, '2026-11-28')];
  assert.equal(chooseMeet(meets, snapshot({ organizer: 'Autre club' })), null);
  assert.equal(chooseMeet(meets, snapshot({ date: null })), null);
  assert.equal(chooseMeet([candidate(3, 'Club Exemple', null)], snapshot()), null);
});

test('chooseMeet : le plus proche, puis le plus petit id', () => {
  const meets = [
    candidate(5, 'Club Exemple', '2026-11-24'),
    candidate(4, 'Club Exemple', '2026-11-30'),
    candidate(3, 'Club Exemple', '2026-11-26'),
  ];
  assert.equal(chooseMeet(meets, snapshot({ date: '2026-11-29' })), 4);
  assert.equal(chooseMeet(meets, snapshot({ date: '2026-11-28' })), 3); // 26 et 30 à 2 jours
});

test('chooseMeet sans organisateur : même titre et même date, regroupement sans organisateur', () => {
  const s = snapshot({ organizer: null, title: '  Circuit exemple', date: '2026-11-28' });
  assert.equal(chooseMeet([candidate(1, 'Club Exemple', '2026-11-28')], s), null);
  assert.equal(chooseMeet([candidate(2, null, '2026-11-29')], s), null);
  assert.equal(chooseMeet([candidate(3, null, '2026-11-28', 'Autre circuit')], s), null);
  assert.equal(chooseMeet([candidate(7, null, '2026-11-28', 'CIRCUIT Exemple'), candidate(6, null, '2026-11-28')], s), 6);
  // Fichier d'inscription d'une autre épreuve de la même journée : titre suffixé, même regroupement.
  assert.equal(chooseMeet([candidate(6, null, '2026-11-28')], snapshot({ organizer: null, title: 'Circuit exemple M15 Dames', gender: 'F' })), 6);
});

test('stillFits : même organisateur et fenêtre des autres épreuves ; fichier sans organisateur : reste', () => {
  const meet = { organizerKey: organizerKey('Club Exemple') };
  const at = (start: string, end = start) => ({ start, end });
  assert.equal(stillFits(meet, at('2026-11-23'), snapshot({ organizer: 'CLUB exemple.' })), true); // 5 j
  assert.equal(stillFits(meet, at('2026-11-22'), snapshot()), false); // 6 j
  assert.equal(stillFits(meet, at('2026-11-24', '2026-12-04'), snapshot()), false, '6 j de la dernière date');
  assert.equal(stillFits(meet, null, snapshot({ date: '2027-03-01' })), true, 'seule dans son regroupement');
  assert.equal(stillFits(meet, at('2026-11-28'), snapshot({ organizer: 'Autre club' })), false);
  assert.equal(stillFits({ organizerKey: null }, at('2026-11-28'), snapshot()), false, 'regroupement sans organisateur, fichier avec');
  assert.equal(stillFits(meet, at('2026-01-01'), snapshot({ organizer: null })), true);
  assert.equal(stillFits(meet, at('2026-01-01'), snapshot({ date: null })), true);
});

test('chooseMeet puis stillFits : un regroupement formé reste stable aux réimports', () => {
  // A le 10, B le 15 (5 j), C le 05 : refusé (10 j de B), il n'étire pas le regroupement au-delà de la fenêtre.
  const meets = [candidate(1, 'Club Exemple', '2027-01-10', 'Circuit exemple', '2027-01-15')];
  assert.equal(chooseMeet(meets, snapshot({ date: '2027-01-05' })), null);
  assert.equal(stillFits({ organizerKey: organizerKey('Club Exemple') }, at2('2027-01-10'), snapshot({ date: '2027-01-15' })), true);
});

const at2 = (start: string) => ({ start, end: start });
