import type { Bracket, LocalSchedule, Match, ParticipantKey, RoundResult, Side, Snapshot } from './competition.ts';

// Événements notifiables d'une compétition, dérivés d'un Snapshot seul (pas d'un diff entre deux imports).
// Chaque événement a une clé stable : le serveur garde les clés déjà émises et n'envoie que les nouvelles.
// Réimporter le même fichier ne produit donc rien ; un import manqué ne perd rien.
// La clé ne contient que ce qui doit renotifier (piste, date, heure d'une convocation) ; le texte peut évoluer sans renotifier.

export type CompetitionEvent = {
  key: string;                      // stable, unique dans la compétition
  type: 'poule' | 'fin-poules' | 'match' | 'resultat' | 'classement';
  participants: ParticipantKey[];   // participants concernés : leurs suiveurs reçoivent la notification
  title: string;                    // titre de la notification, ex. « DUPONT Jean »
  body: string;                     // texte, ex. « Poule 4, piste 3, 9 h 30 »
};

export function deriveEvents(snapshot: Snapshot): CompetitionEvent[] {
  const label = labeler(snapshot);
  const events: CompetitionEvent[] = [];
  const seen = new Set<string>();
  const push = (e: CompetitionEvent): void => {
    if (seen.has(e.key)) return;
    seen.add(e.key);
    events.push(e);
  };

  const severalRounds = new Set(snapshot.pools.map((p) => p.round)).size > 1
    || new Set(snapshot.roundResults.map((r) => r.round)).size > 1;

  for (const pool of snapshot.pools) {
    const where = [
      severalRounds ? `Tour ${pool.round}` : null,
      `poule ${pool.number}`,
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
        body: capitalize(where),
      });
    }
  }

  for (const r of snapshot.roundResults) {
    if (r.status === null || !poolDone(snapshot, r)) continue;
    push({
      key: `fin-poules:${r.round}:${r.participant}`,
      type: 'fin-poules',
      participants: [r.participant],
      title: label(r.participant),
      body: roundResultBody(snapshot, r, severalRounds),
    });
  }

  for (const bracket of snapshot.brackets) {
    const title = bracketTitle(snapshot, bracket);
    for (const m of bracket.matches) {
      const [a, b] = m.sides;
      if (a.participant === null || b.participant === null) continue; // exempt ou adversaire inconnu
      const participants = [a.participant, b.participant];
      if (m.winner === null) {
        const where = [m.piste !== null ? `piste ${m.piste}` : null, dayIfOther(snapshot, m.schedule), m.schedule.time !== null ? formatTime(m.schedule.time) : null];
        push({
          key: `match:${m.key}:${placeKey(m.piste, m.schedule)}`,
          type: 'match',
          participants,
          title,
          body: [`${label(a.participant)} contre ${label(b.participant)}`, ...where].filter((s) => s !== null).join(', '),
        });
      } else {
        push({ key: `resultat:${m.key}`, type: 'resultat', participants, title, body: resultBody(m, label) });
      }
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

const STAGE: Record<CompetitionEvent['type'], number> = { poule: 0, 'fin-poules': 1, match: 2, resultat: 2, classement: 3 };

// Rang de chaque événement dans le fil d'actualité (plus grand = plus haut) : étape la plus avancée d'abord, ordre de dérivation
// dans une étape (classement final du 1er au dernier).
export function feedRanks(events: readonly CompetitionEvent[]): number[] {
  const n = events.length;
  return events.map((e, i) => STAGE[e.type] * n + (n - 1 - i));
}

// Un statut de fin de tour n'est retenu que si la poule du participant est complète (tous les matchs joués) :
// un export pris pendant les poules peut porter un rang provisoire. Sans poule connue (exempté, logiciel sans matchs), le statut suffit.
function poolDone(snapshot: Snapshot, r: RoundResult): boolean {
  const pool = snapshot.pools.find((p) => p.round === r.round && p.participants.includes(r.participant));
  if (pool === undefined || pool.matches.length === 0) return true;
  const n = pool.participants.length;
  return pool.matches.length >= (n * (n - 1)) / 2 && pool.matches.every((m) => m.winner !== null);
}

// « le 19/01 » quand la date diffère du jour de la compétition (épreuve sur plusieurs jours), sinon rien.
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

// Partie de clé qui renotifie quand le lieu ou l'horaire change ; inconnu = vide.
function placeKey(piste: string | null, s: LocalSchedule): string {
  return `${piste ?? ''}:${s.date ?? ''}:${s.time ?? ''}`;
}

function roundResultBody(snapshot: Snapshot, r: RoundResult, severalRounds: boolean): string {
  let wins = 0;
  let losses = 0;
  for (const pool of snapshot.pools) {
    if (pool.round !== r.round) continue;
    for (const m of pool.matches) {
      if (m.winner === null || !m.sides.some((s) => s.participant === r.participant)) continue;
      if (m.winner === r.participant) wins++;
      else losses++;
    }
  }
  const parts = [
    wins + losses > 0 ? `${wins} V / ${losses} D` : null,
    r.rank !== null ? `classé ${ordinal(r.rank)}` : null,
    roundStatusText(r.status),
  ].filter((s) => s !== null);
  return `${severalRounds ? `Fin du tour ${r.round} de poules` : 'Fin des poules'} : ${parts.join(', ')}`;
}

const ROUND_STATUS: Record<NonNullable<RoundResult['status']>, string> = {
  Q: 'qualifié', N: 'éliminé', A: 'abandon', E: 'exclusion', X: 'exempté',
};

// Libellé du résultat d'un tour de poules (« qualifié »…), null pendant le tour.
export function roundStatusText(status: RoundResult['status']): string | null {
  return status !== null ? ROUND_STATUS[status] : null;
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

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
