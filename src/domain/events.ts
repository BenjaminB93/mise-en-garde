import type { Bracket, LocalSchedule, Match, ParticipantKey, Pool, Referee, RefereeAssignment, Side, Snapshot } from './competition.ts';
import { poolComplete, poolTitle, roundDone, roundRankingTitle } from './rankings.ts';

// Événements notifiables d'une épreuve, dérivés d'un Snapshot seul (pas d'un diff entre deux imports).
// Chaque événement a une clé stable : le serveur garde les clés déjà émises et n'envoie que les nouvelles.
// Réimporter le même fichier ne produit donc rien ; un import manqué ne perd rien.
// La clé ne contient que ce qui doit renotifier (piste, date, heure d'une convocation) ; le texte peut évoluer sans renotifier.

export type CompetitionEvent = {
  key: string;                      // stable, unique dans l'épreuve
  type: 'poule' | 'poule-terminee' | 'classement-poules' | 'match' | 'resultat' | 'classement' | 'arbitre';
  participants: string[];           // participants (ParticipantKey) ou arbitres (RefereeKey) concernés : leurs suiveurs reçoivent la notification
  title: string;                    // titre de la notification, ex. « DUPONT Jean »
  body: string;                     // texte, ex. « Poule 4, piste 3, 9 h 30 »
};

export function deriveEvents(snapshot: Snapshot): CompetitionEvent[] {
  const label = labeler(snapshot);
  const referee = refereeLabeler(snapshot);
  const events: CompetitionEvent[] = [];
  const seen = new Set<string>();
  const push = (e: CompetitionEvent): void => {
    if (seen.has(e.key)) return;
    seen.add(e.key);
    events.push(e);
  };
  const pushReferees = (target: { key: string; piste: string | null; schedule: LocalSchedule; referees: RefereeAssignment[] }, body: string): void => {
    for (const a of target.referees) {
      const role = roleText(a.role);
      push({
        key: `arbitre:${target.key}:${a.referee}:${placeKey(target.piste, target.schedule)}`,
        type: 'arbitre',
        participants: [a.referee],
        title: `Arbitre : ${referee(a.referee)}`,
        body: role !== null ? `${body} (${role})` : body,
      });
    }
  };

  for (const pool of snapshot.pools) {
    const name = poolTitle(snapshot, pool);
    const where = [
      name,
      pool.piste !== null ? `piste ${pool.piste}` : null,
      dayIfOther(snapshot, pool.schedule),
      pool.schedule.time !== null ? formatTime(pool.schedule.time) : null,
    ].filter((s) => s !== null).join(', ');
    for (const p of pool.participants) {
      push({
        key: `poule:${pool.key}:${p}:${placeKey(pool.piste, pool.schedule)}`,
        type: 'poule',
        participants: [p],
        title: label(p),
        body: where,
      });
    }
    if (!poolComplete(pool)) {
      pushReferees(pool, where);
    } else {
      for (const p of pool.participants) {
        push({
          key: `poule-terminee:${pool.key}:${p}`,
          type: 'poule-terminee',
          participants: [p],
          title: label(p),
          body: `${name} terminée : ${winsLosses(pool, p)}`,
        });
      }
    }
  }

  for (const r of snapshot.roundResults) {
    if (r.rank === null || !roundDone(snapshot, r.round)) continue;
    push({
      key: `classement-poules:${r.round}:${r.participant}`,
      type: 'classement-poules',
      participants: [r.participant],
      title: label(r.participant),
      body: `${roundRankingTitle(snapshot, r.round)} : ${ordinal(r.rank)}`,
    });
  }

  for (const bracket of snapshot.brackets) {
    const title = bracketTitle(snapshot, bracket);
    for (const m of bracket.matches) {
      const [a, b] = m.sides;
      if (a.participant === null || b.participant === null) continue; // exempt ou adversaire inconnu
      const participants = [a.participant, b.participant];
      if (m.winner !== null) {
        push({ key: `resultat:${m.key}`, type: 'resultat', participants, title, body: resultBody(m, label) });
        continue;
      }
      const where = [m.piste !== null ? `piste ${m.piste}` : null, dayIfOther(snapshot, m.schedule), m.schedule.time !== null ? formatTime(m.schedule.time) : null];
      const body = [`${label(a.participant)} contre ${label(b.participant)}`, ...where].filter((s) => s !== null).join(', ');
      // Sans piste ni heure, rien d'utile à annoncer aux tireurs ; l'arbitre est prévenu dès son affectation.
      if (m.piste !== null || m.schedule.time !== null) {
        push({ key: `match:${m.key}:${placeKey(m.piste, m.schedule)}`, type: 'match', participants, title, body });
      }
      pushReferees(m, `${title} : ${body}`);
    }
  }

  for (const f of snapshot.finalRanking) {
    push({
      key: `classement:${f.participant}`,
      type: 'classement',
      participants: [f.participant],
      title: label(f.participant),
      body: `Classement final : ${ordinal(f.rank)}`,
    });
  }

  return events;
}

const STAGE: Record<CompetitionEvent['type'], number> = {
  poule: 0, 'poule-terminee': 1, 'classement-poules': 2, match: 3, resultat: 3, arbitre: 3, classement: 4,
};

// Rang de chaque événement dans le fil d'actualité (plus grand = plus haut) : étape la plus avancée d'abord, ordre de dérivation
// dans une étape (classement final du 1er au dernier).
export function feedRanks(events: readonly CompetitionEvent[]): number[] {
  const n = events.length;
  return events.map((e, i) => STAGE[e.type] * n + (n - 1 - i));
}

function winsLosses(pool: Pool, participant: ParticipantKey): string {
  let wins = 0;
  let losses = 0;
  for (const m of pool.matches) {
    if (!m.sides.some((s) => s.participant === participant)) continue;
    if (m.winner === participant) wins++;
    else losses++;
  }
  return `${wins} V / ${losses} D`;
}

// « le 19/01 » quand la date diffère du jour de l'épreuve (épreuve sur plusieurs jours), sinon rien.
function dayIfOther(snapshot: Snapshot, s: LocalSchedule): string | null {
  if (s.date === null || s.date === snapshot.date) return null;
  const [, mm, dd] = s.date.split('-');
  return `le ${dd}/${mm}`;
}

function labeler(snapshot: Snapshot): (key: ParticipantKey) => string {
  const names = new Map<string, string>();
  for (const t of snapshot.teams) names.set(t.key, t.name);
  for (const f of snapshot.fencers) names.set(f.key, `${f.lastName} ${f.firstName}`.trim());
  return (key) => names.get(key) || '?';
}

// « DUPONT Jean ».
export function refereeLabel(r: Pick<Referee, 'lastName' | 'firstName'>): string {
  return `${r.lastName} ${r.firstName}`.trim() || '?';
}

function refereeLabeler(snapshot: Snapshot): (key: string) => string {
  const names = new Map(snapshot.referees.map((r) => [r.key, refereeLabel(r)]));
  return (key) => names.get(key) ?? '?';
}

const ROLE: Record<NonNullable<RefereeAssignment['role']>, string | null> = { P: null, A: 'deuxième arbitre', V: 'arbitre vidéo' };

// Rôle d'un arbitre affecté, null pour l'arbitre principal ou un rôle non précisé.
export function roleText(role: RefereeAssignment['role']): string | null {
  return role !== null ? ROLE[role] : null;
}

// Partie de clé qui renotifie quand le lieu ou l'horaire change ; inconnu = vide.
function placeKey(piste: string | null, s: LocalSchedule): string {
  return `${piste ?? ''}:${s.date ?? ''}:${s.time ?? ''}`;
}

// « Finale », « Demi-finale », « Tableau de 16 » ; hors suite principale (celle du premier tableau), préfixé du titre de la suite.
export function bracketTitle(snapshot: Snapshot, b: Bracket): string {
  const round = b.size === 2 ? 'Finale' : b.size === 4 ? 'Demi-finale' : `Tableau de ${b.size}`;
  const main = b.suiteTitle === null || b.suiteTitle === (snapshot.brackets[0]?.suiteTitle ?? null) || /principal/i.test(b.suiteTitle);
  return main ? round : `${b.suiteTitle} – ${round}`;
}

const LOSS_REASON: Partial<Record<NonNullable<Side['status']>, string>> = { A: 'abandon', E: 'exclusion', F: 'forfait' };

// Motif de fin anormale du perdant d'un match fini (abandon, exclusion, forfait), sinon null.
export function lossReason(m: Match): string | null {
  if (m.winner === null) return null;
  const loser = m.sides.find((s) => s.participant !== null && s.participant !== m.winner);
  return loser?.status ? (LOSS_REASON[loser.status] ?? null) : null;
}

function resultBody(m: Match, label: (k: ParticipantKey) => string): string {
  const [a, b] = m.sides;
  const [w, l] = m.winner === b.participant ? [b, a] : [a, b];
  let text = `${label(w.participant ?? '')} bat ${label(l.participant ?? '')}`;
  if (w.score !== null && l.score !== null) text += ` ${w.score}-${l.score}`;
  const reason = lossReason(m);
  return reason !== null ? `${text} (${reason})` : text;
}

// 'HH:MM' → « 9 h 30 », « 14 h ».
function formatTime(t: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t);
  if (m === null) return t;
  const h = Number(m[1]);
  return m[2] === '00' ? `${h} h` : `${h} h ${m[2]}`;
}

function ordinal(n: number): string {
  return n === 1 ? '1er' : `${n}e`;
}
