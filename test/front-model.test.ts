// Logique d'affichage du front (public/app/model.js) sur les fichiers d'exemple passés par le parseur.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { publicSnapshot } from '../src/domain/audience.ts';
import { parseFieXml } from '../src/domain/fie-xml.ts';
import { decodeXmlBytes } from '../src/domain/text-decoding.ts';

// Modules JS du front, sans déclarations de types : import dynamique (type any).
const load = (p: string): Promise<any> => import(new URL(p, import.meta.url).href);
const M = await load('../public/app/model.js');
const { importText, meetDates } = await load('../public/app/admin.js');

// Vue telle que l'API la renvoie (libellés calculés), clés laissées en clair.
const fixture = (name: string) => publicSnapshot(parseFieXml(decodeXmlBytes(readFileSync(new URL('./fixtures/fie/' + name, import.meta.url)))), (k) => k);

test('libellés : description, heures, lieu', () => {
  assert.equal(M.describe({ kind: 'individuel', label: 'Épée hommes seniors', date: '2026-11-21' }), 'Épée hommes seniors · samedi 21 novembre 2026');
  assert.equal(M.describe({ kind: 'equipes', label: 'Fleuret dames M17', date: null }), 'Fleuret dames M17 · par équipes');
  assert.equal(M.describe({ kind: null, label: '', date: null }), '');
  assert.equal(M.hourText('09:30'), '9 h 30');
  assert.equal(M.hourText('14:00'), '14 h');
  assert.equal(M.whereWhen('3', { date: '2026-11-21', time: '14:30' }, '2026-11-21'), 'piste 3 · 14 h 30');
  assert.equal(M.whereWhen(null, { date: '2026-11-22', time: null }, '2026-11-21'), 'dim. 22 nov.');
  assert.equal(M.ordinal(1), '1er');
  assert.equal(M.ordinal(3), '3e');
});

test('participants : tireurs triés en individuel, équipes avec leurs tireurs et leurs clubs', () => {
  const ind = M.indexParticipants(fixture('individuel-tableau.xml'));
  assert.equal(ind.list.length, 12);
  const names = ind.list.map((p: any) => p.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'fr')));
  const eq = M.indexParticipants(fixture('equipes-tableau.xml'));
  assert.equal(eq.list.length, 4);
  for (const t of eq.list) {
    assert.equal(t.members.length, 3);
    assert.ok(t.clubs.length >= 1);
  }
});

test('suivis : un club suivi entraîne ses participants ; recherche sans casse ni accents', () => {
  const idx = M.indexParticipants(fixture('individuel-tableau.xml'));
  const club = M.clubList(idx)[0];
  const mine = M.followedSet(idx, { participants: ['inconnue'], clubs: [club.name] });
  assert.equal(mine.size, club.count);
  assert.ok(!mine.has('inconnue'));
  const someone = idx.list[0];
  const q = someone.name.toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').slice(0, 4);
  assert.ok(M.filterParticipants(idx.list, q, null).includes(someone));
  assert.deepEqual(M.filterParticipants(idx.list, '', club.name).length, club.count);
  const f1 = M.toggleFollow({ participants: [], clubs: [] }, 'participants', 'b', true);
  const f2 = M.toggleFollow(M.toggleFollow(f1, 'participants', 'a', true), 'participants', 'b', false);
  assert.deepEqual(f2, { participants: ['a'], clubs: [] });
  const r = M.toggleFollow(M.normFollowed({ participants: ['a'] }), 'referees', 'arb', true);
  assert.deepEqual(r, { participants: ['a'], clubs: [], referees: ['arb'] });
  assert.equal(M.followCount(r), 2);
  assert.ok(!M.sameFollowed(r, M.normFollowed({ participants: ['a'] })));
  assert.ok(M.sameFollowed({ participants: ['a', 'b'], clubs: [], referees: [] }, { participants: ['b', 'a'], clubs: [], referees: [] }));
});

test('poules : bilan V/M et indice cohérents', () => {
  const view = fixture('individuel-tableau.xml');
  for (const pool of view.pools) {
    const rows = M.poolTable(pool);
    const finished = pool.matches.filter((m) => m.winner !== null).length;
    assert.equal(rows.reduce((n: number, r: any) => n + r.v, 0), finished);
    assert.equal(rows.reduce((n: number, r: any) => n + r.m, 0), finished * 2);
    assert.equal(rows.reduce((n: number, r: any) => n + r.td - r.tr, 0), 0);
  }
});

test('tableaux : titres, suite secondaire, tableau ouvert par défaut', () => {
  const fini = fixture('individuel-fini.xml');
  const title = (key: string) => fini.brackets.find((b) => b.key === key)?.title;
  assert.equal(title('A-A16'), 'Tableau de 16');
  assert.equal(title('A-A4'), 'Demi-finale');
  assert.equal(title('A-A2'), 'Finale');
  assert.equal(title('B-B2'), 'Places 3-4 – Finale');
  assert.deepEqual(M.suites(fini.brackets).map((s: any) => s.id), ['A', 'B']);
  assert.equal(M.currentBracketKey(fixture('individuel-tableau.xml').brackets), 'A-A8');
});

test('situation d’un tireur : prochain match annoncé, exempt sans résultat, classement final', () => {
  const view = fixture('individuel-tableau.xml');
  const idx = M.indexParticipants(view);
  const withNext = idx.list.map((p: any) => M.situation(view, p.key)).filter((s: any) => s.next && s.next.opponent !== null);
  assert.ok(withNext.length > 0);
  for (const s of withNext) assert.equal(s.next.bracket.size, 8);
  const exempt = view.brackets[0]!.matches.find((m) => m.sides[1].participant === null)!;
  const s = M.situation(view, exempt.sides[0].participant);
  assert.ok(!s.results.some((r: any) => r.title === 'Tableau de 16'));
  assert.ok(s.pool !== null && s.row.m > 0);
  const fini = fixture('individuel-fini.xml');
  const first = fini.finalRanking.find((r) => r.rank === 1)!;
  assert.equal(M.situation(fini, first.participant).rank, 1);
  const agenda = M.sortForAgenda(view, idx.list);
  assert.ok(agenda[0].s.next && agenda[0].s.next.opponent !== null, 'prochain match connu en tête');
});


test('arbitres : noms, rôles fournis par l’API, affectations aux poules et aux matchs', () => {
  const view = fixture('plusieurs-tours.xml');
  const idx = M.indexParticipants(view);
  assert.equal(view.referees.length, 2);
  const sorted = M.sortedReferees(view).map(M.refereeName);
  assert.deepEqual(sorted, [...sorted].sort((a: string, b: string) => a.localeCompare(b, 'fr')));
  assert.equal(M.refereeName({ lastName: '', firstName: '' }), '?');
  const tour2 = view.pools.find((p) => p.round === 2)!;
  const text = M.refereesText(view, tour2.referees);
  assert.match(text, /, .+ \(deuxième arbitre\)$/);
  const duties = M.refereeDuties(view, idx, 'arbid:2');
  assert.equal(duties.length, 4);
  assert.deepEqual(duties.map((d: any) => d.roleText ?? '').sort(), ['', '', 'arbitre vidéo', 'deuxième arbitre']);
  const titles = duties.map((d: any) => d.title);
  assert.ok(titles.some((t: string) => /^Tour 1, poule \d+$/.test(t)) && titles.some((t: string) => /^Tour 2, poule \d+$/.test(t)));
  assert.ok(titles.some((t: string) => / : .+ contre .+/.test(t)), 'match de tableau avec ses deux tireurs');
  assert.deepEqual(duties.map((d: any) => /contre/.test(d.title) ? !d.done : d.done), [true, true, true, true], 'poules finies, matchs de tableau à venir');
  assert.deepEqual(M.refereeDuties(view, idx, 'inconnu'), []);
});

test('classement de tour : fourni par l’API, un par tour', () => {
  const view = fixture('plusieurs-tours.xml');
  assert.deepEqual(view.roundRankings.map((r: any) => r.round), [1, 2]);
  const bp = fixture('bellepoule/06-poules-finies-avec-classement.cotcot');
  const rows = bp.roundRankings[0]!.rows;
  assert.equal(rows[0]?.rank, 1);
});

test('récapitulatif d’import et dates d’une compétition', () => {
  const r = { action: 'created', meet: { id: 1, slug: 'm', title: 'Circuit exemple' }, competition: { id: 2, slug: 'e', title: 'Épée hommes M15' },
    summary: { kind: 'individuel', title: 'x', participants: 18, pools: 3, brackets: 1, finishedMatches: 0, newEvents: 12, notifiedDevices: 3 } };
  assert.equal(importText(r), 'Épée hommes M15 — créée dans Circuit exemple : 18 tireurs, 12 nouveaux événements, 3 appareils notifiés.');
  assert.equal(importText({ ...r, action: 'updated', summary: { ...r.summary, kind: 'equipes', participants: 1, newEvents: 1, notifiedDevices: 0 } }),
    'Épée hommes M15 — mise à jour dans Circuit exemple : 1 équipe, 1 nouvel événement, 0 appareil notifié.');
  const meet = (startDate: string | null, dates: (string | null)[]) => ({ startDate, competitions: dates.map((date) => ({ date })) });
  assert.equal(meetDates(meet('2026-11-21', ['2026-11-21', null])), 'samedi 21 novembre 2026');
  assert.equal(meetDates(meet('2026-11-21', ['2026-11-22'])), 'sam. 21 nov. au dimanche 22 novembre 2026');
  assert.equal(meetDates(meet(null, [null])), '');
});
