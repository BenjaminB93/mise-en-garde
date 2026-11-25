// @ts-check
// Lecture d'une page publique pour l'affichage (sans DOM) : mise en forme, participants, arbitres, suivis, poules, tableaux.
// Clés de participants et d'arbitres opaques, identiques dans toutes les épreuves d'une compétition. Les libellés métier
// (titres de poule et de tableau, poule terminée, motifs, rôles d'arbitre, clubs d'une équipe, arme/sexe/catégorie, classements de tour)
// viennent de l'API.

/**
 * @typedef {{ key: string, lastName: string, firstName: string, club: string | null, nation: string | null, teamKey: string | null }} Fencer
 * @typedef {{ key: string, name: string, club: string | null, nation: string | null, clubs: string[] }} Team
 * @typedef {{ key: string, lastName: string, firstName: string, club: string | null, nation: string | null }} Referee
 * @typedef {{ referee: string, role: 'P' | 'A' | 'V' | null, roleText: string | null }} Assignment
 * @typedef {{ date: string | null, time: string | null }} Schedule
 * @typedef {{ participant: string | null, score: number | null, status: string | null }} Side
 * @typedef {{ key: string, piste: string | null, schedule: Schedule, sides: [Side, Side], winner: string | null, issue: string | null, referees: Assignment[] }} Match
 * @typedef {{ key: string, round: number, number: number, title: string, done: boolean, piste: string | null, schedule: Schedule, participants: string[],
 *   matches: Match[], referees: Assignment[] }} Pool title : « Tour 2, poule 1 » ; done : poule terminée
 * @typedef {{ participant: string, rank: number | null, wins: number, bouts: number, touchesGiven: number, touchesReceived: number, index: number }} RankingRow
 * @typedef {{ round: number, title: string, complete: boolean, rows: RankingRow[] }} RoundRanking rang null tant que le tour n'est pas terminé
 * @typedef {{ key: string, suiteTitle: string | null, size: number, title: string, matches: Match[] }} Bracket
 * @typedef {{ kind: 'individuel' | 'equipes', title: string, weapon: string | null, gender: string | null, category: string | null, date: string | null,
 *   fencers: Fencer[], teams: Team[], referees: Referee[], pools: Pool[], roundRankings: RoundRanking[],
 *   brackets: Bracket[], finalRanking: { participant: string, rank: number }[] }} Snapshot
 * @typedef {{ slug: string, title: string, kind: string, weapon: string | null, gender: string | null, category: string | null, label: string,
 *   date: string | null, closed: boolean, importedAt: string, view: Snapshot }} PublicCompetition
 * @typedef {{ slug: string, title: string, organizer: string | null, place: string | null, startDate: string | null }} PublicMeet
 * @typedef {{ participants: string[], clubs: string[], referees: string[] }} Followed
 * @typedef {{ key: string, name: string, club: string | null, clubs: string[], members: Fencer[] }} Participant
 * @typedef {{ list: Participant[], byKey: Map<string, Participant> }} ParticipantIndex
 */

/** 'YYYY-MM-DD' → composants, sinon null. @param {string | null | undefined} iso */
function ymd(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : null;
}

/** « samedi 23 novembre 2026 ». @param {string | null | undefined} iso */
export function longDate(iso) {
  const d = ymd(iso);
  return d ? d.toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : '';
}

/** « sam. 23 nov. ». @param {string | null | undefined} iso */
export function shortDate(iso) {
  const d = ymd(iso);
  return d ? d.toLocaleDateString('fr-FR', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }) : '';
}

/** 'HH:MM' → « 9 h 30 », « 14 h ». @param {string | null | undefined} t */
export function hourText(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
  if (!m) return '';
  const h = String(Number(m[1]));
  return m[2] === '00' ? h + ' h' : h + ' h ' + m[2];
}

/** Ligne descriptive : « Épée hommes seniors · par équipes · samedi 23 novembre 2026 ». @param {{ kind: string | null, label: string, date: string | null }} c */
export function describe(c) {
  return [c.label, c.kind === 'equipes' ? 'par équipes' : '', longDate(c.date)].filter(Boolean).join(' · ');
}

/** Horodatage ISO (import, événement) : « 14 h 05 » le jour même, sinon « 23 nov. à 14 h 05 ». @param {string | null | undefined} iso @param {Date} [now] */
export function stampText(iso, now = new Date()) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = hourText(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  if (d.toDateString() === now.toDateString()) return time;
  return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) + ' à ' + time;
}

/**
 * Lieu et horaire d'une poule ou d'un match : « piste 3 · 9 h 30 ». La date n'apparaît que si elle diffère du jour de l'épreuve.
 * @param {string | null} piste @param {Schedule} schedule @param {string | null} [dayOf] date de l'épreuve
 */
export function whereWhen(piste, schedule, dayOf) {
  const parts = [];
  if (piste) parts.push('piste ' + piste);
  if (schedule.date && schedule.date !== dayOf) parts.push(shortDate(schedule.date));
  if (schedule.time) parts.push(hourText(schedule.time));
  return parts.join(' · ');
}

/** « 1er », « 2e ». @param {number} n */
export const ordinal = (n) => (n === 1 ? '1er' : n + 'e');

/** @param {Fencer} f */
export const fencerName = (f) => [f.lastName, f.firstName].filter(Boolean).join(' ');

/** Comparaison sans casse ni accents. @param {string} s */
export const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const byName = /** @param {Participant} a @param {Participant} b */ (a, b) => a.name.localeCompare(b.name, 'fr');

/**
 * Participants suivables : tireurs en individuel, équipes (avec leurs tireurs) en équipes. clubs : club du tireur,
 * ou clubs de l'équipe fournis par l'API.
 * @param {Snapshot} view @returns {ParticipantIndex}
 */
export function indexParticipants(view) {
  /** @type {Participant[]} */
  let list;
  if (view.kind === 'equipes') {
    list = view.teams.map((t) => {
      const members = view.fencers.filter((f) => f.teamKey === t.key);
      return { key: t.key, name: t.name, club: t.club, clubs: t.clubs, members };
    });
  } else {
    list = view.fencers.map((f) => ({ key: f.key, name: fencerName(f), club: f.club, clubs: f.club ? [f.club] : [], members: [] }));
  }
  list.sort(byName);
  return { list, byKey: new Map(list.map((p) => [p.key, p])) };
}

/** Nom affiché d'une clé de participant. @param {ParticipantIndex} idx @param {string | null} key */
export function nameOf(idx, key) {
  if (key === null) return '';
  const p = idx.byKey.get(key);
  return p ? p.name : '?';
}

/** Clubs présents, triés, avec leur nombre de participants. @param {ParticipantIndex} idx @returns {{ name: string, count: number }[]} */
export function clubList(idx) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const p of idx.list) for (const c of p.clubs) counts.set(c, (counts.get(c) || 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

/** Recherche (nom, club, tireurs d'une équipe) et filtre par club (null : tous). @param {Participant[]} list @param {string} query @param {string | null} club */
export function filterParticipants(list, query, club) {
  const q = fold(query.trim());
  return list.filter((p) => (club === null || p.clubs.includes(club))
    && (!q || [p.name, ...p.clubs, ...p.members.map(fencerName)].some((s) => fold(s).includes(q))));
}

/** Participants suivis, directement ou par leur club. @param {ParticipantIndex} idx @param {Followed} followed @returns {Set<string>} */
export function followedSet(idx, followed) {
  const keys = new Set(followed.participants.filter((k) => idx.byKey.has(k)));
  const clubs = new Set(followed.clubs);
  if (clubs.size) for (const p of idx.list) if (p.clubs.some((c) => clubs.has(c))) keys.add(p.key);
  return keys;
}

/** Suivi d'un participant, d'un club ou d'un arbitre ajouté ou retiré (ensemble trié, sans doublon). @param {Followed} f @param {keyof Followed} kind @param {string} value @param {boolean} on @returns {Followed} */
export function toggleFollow(f, kind, value, on) {
  const set = new Set(f[kind]);
  if (on) set.add(value); else set.delete(value);
  return { ...f, [kind]: [...set].sort() };
}

/** Suivis reçus de l'API, listes absentes remplacées par des listes vides. @param {Partial<Followed> | null | undefined} f @returns {Followed} */
export const normFollowed = (f) => ({ participants: f?.participants || [], clubs: f?.clubs || [], referees: f?.referees || [] });

/** @param {Followed} f */
export const followCount = (f) => f.participants.length + f.clubs.length + f.referees.length;

/** @param {string[]} a @param {string[]} b */
const sameList = (a, b) => [...a].sort().join('\n') === [...b].sort().join('\n');

/** @param {Followed} a @param {Followed} b */
export const sameFollowed = (a, b) => sameList(a.participants, b.participants) && sameList(a.clubs, b.clubs) && sameList(a.referees, b.referees);

/** « NOM Prénom », « ? » si les deux manquent. @param {Pick<Referee, 'lastName' | 'firstName'>} r */
export const refereeName = (r) => [r.lastName, r.firstName].filter(Boolean).join(' ') || '?';

/** Arbitres d'une épreuve triés par nom. @param {Snapshot} view */
export const sortedReferees = (view) => [...view.referees].sort((a, b) => refereeName(a).localeCompare(refereeName(b), 'fr'));

/** « DUPONT Jean, MARTIN Paul (deuxième arbitre) ». @param {Snapshot} view @param {Assignment[]} list */
export function refereesText(view, list) {
  return list.map((a) => {
    const r = view.referees.find((x) => x.key === a.referee);
    return (r ? refereeName(r) : '?') + (a.roleText ? ' (' + a.roleText + ')' : '');
  }).join(', ');
}

/**
 * @typedef {{ key: string, title: string, piste: string | null, schedule: Schedule, roleText: string | null, done: boolean }} RefereeDuty
 */

/**
 * Affectations d'un arbitre dans une épreuve (poules et matchs de tableau « Tableau de 16 : A contre B »), triées par horaire.
 * done : poule terminée (selon l'API), match fini.
 * @param {Snapshot} view @param {ParticipantIndex} idx @param {string} key @returns {RefereeDuty[]}
 */
export function refereeDuties(view, idx, key) {
  /** @type {RefereeDuty[]} */
  const out = [];
  for (const p of view.pools) {
    const a = p.referees.find((x) => x.referee === key);
    if (!a) continue;
    out.push({ key: p.key, title: p.title, piste: p.piste, schedule: p.schedule, roleText: a.roleText, done: p.done });
  }
  for (const b of view.brackets) {
    for (const m of b.matches) {
      const a = m.referees.find((x) => x.referee === key);
      if (!a) continue;
      const [s0, s1] = m.sides;
      const who = s0.participant !== null && s1.participant !== null ? ' : ' + nameOf(idx, s0.participant) + ' contre ' + nameOf(idx, s1.participant) : '';
      out.push({ key: m.key, title: b.title + who, piste: m.piste, schedule: m.schedule, roleText: a.roleText, done: m.winner !== null });
    }
  }
  return out.sort((x, y) => (sortStamp(x.schedule) < sortStamp(y.schedule) ? -1 : sortStamp(x.schedule) > sortStamp(y.schedule) ? 1 : 0));
}

/**
 * Bilan d'une poule par participant (matchs finis seulement) : victoires, matchs, touches données et reçues.
 * @param {Pool} pool @returns {{ key: string, v: number, m: number, td: number, tr: number }[]}
 */
export function poolTable(pool) {
  const rows = pool.participants.map((key) => ({ key, v: 0, m: 0, td: 0, tr: 0 }));
  const at = new Map(rows.map((r) => [r.key, r]));
  for (const m of pool.matches) {
    if (m.winner === null) continue;
    for (const [i, side] of m.sides.entries()) {
      const r = side.participant === null ? undefined : at.get(side.participant);
      if (!r) continue;
      const other = m.sides[1 - i];
      r.m++;
      if (m.winner === side.participant) r.v++;
      if (side.score !== null && other && other.score !== null) { r.td += side.score; r.tr += other.score; }
    }
  }
  return rows;
}

/** Identifiant de la suite d'un tableau (clé `<suite>-<tableau>`). @param {Bracket} b */
const suiteOf = (b) => b.key.split('-')[0] || '';

/** Suites de tableaux dans l'ordre du fichier. @param {Bracket[]} brackets @returns {{ id: string, title: string | null, brackets: Bracket[] }[]} */
export function suites(brackets) {
  /** @type {{ id: string, title: string | null, brackets: Bracket[] }[]} */
  const out = [];
  for (const b of brackets) {
    const id = suiteOf(b);
    let s = out.find((x) => x.id === id);
    if (!s) out.push(s = { id, title: b.suiteTitle, brackets: [] });
    s.brackets.push(b);
  }
  return out;
}

/** Tableau à ouvrir par défaut : le dernier qui a un match entre deux participants connus, sinon le premier. @param {Bracket[]} brackets */
export function currentBracketKey(brackets) {
  let key = brackets[0] ? brackets[0].key : null;
  for (const b of brackets) if (b.matches.some((m) => m.sides[0].participant !== null && m.sides[1].participant !== null)) key = b.key;
  return key;
}

/** Score vu d'un côté (« 15-12 ») ; vide si un score manque. @param {Match} m @param {number} i */
export function scoreFrom(m, i) {
  const a = m.sides[i], b = m.sides[1 - i];
  return a && b && a.score !== null && b.score !== null ? a.score + '-' + b.score : '';
}

/** @param {Schedule} s */
const sortStamp = (s) => (s.date || '9999-99-99') + 'T' + (s.time || '99:99');

/**
 * Situation d'un participant : dernière poule, rang retenu après son tour (« Classement après les poules », 5), prochain match de
 * tableau, résultats de tableau, classement final.
 * @param {Snapshot} view @param {string} key
 */
export function situation(view, key) {
  const pools = view.pools.filter((p) => p.participants.includes(key));
  const pool = pools.length ? pools[pools.length - 1] : null;
  const row = pool ? poolTable(pool).find((r) => r.key === key) || null : null;
  /** @type {{ title: string, rank: number } | null} */
  let roundRank = null;
  for (const r of view.roundRankings) {
    if (pool && r.round !== pool.round) continue;
    const own = r.rows.find((x) => x.participant === key);
    if (own && own.rank !== null) roundRank = { title: r.title, rank: own.rank };
  }
  /** @type {{ bracket: Bracket, match: Match, opponent: string | null } | null} */
  let next = null;
  /** @type {{ title: string, won: boolean, opponent: string, score: string, issue: string }[]} */
  const results = [];
  for (const b of view.brackets) {
    for (const m of b.matches) {
      const i = m.sides.findIndex((s) => s.participant === key);
      if (i < 0) continue;
      const opponent = m.sides[1 - i]?.participant ?? null;
      if (m.winner === null) {
        if (!next || sortStamp(m.schedule) < sortStamp(next.match.schedule)) next = { bracket: b, match: m, opponent };
      } else if (opponent !== null) {
        results.push({ title: b.title, won: m.winner === key, opponent, score: scoreFrom(m, i), issue: m.issue || '' });
      }
    }
  }
  const final = view.finalRanking.find((r) => r.participant === key);
  return { pool, row, roundRank, next, results, rank: final ? final.rank : null };
}

/** Ordre de « Mes tireurs » : prochain match connu d'abord (par horaire), puis par nom. @param {Snapshot} view @param {Participant[]} list */
export function sortForAgenda(view, list) {
  const items = list.map((p) => ({ p, s: situation(view, p.key) }));
  const stamp = (/** @type {ReturnType<typeof situation>} */ s) => (s.next && s.next.opponent !== null ? sortStamp(s.next.match.schedule) : '~');
  return items.sort((a, b) => (stamp(a.s) < stamp(b.s) ? -1 : stamp(a.s) > stamp(b.s) ? 1 : byName(a.p, b.p)));
}
