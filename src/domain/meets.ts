// Regroupement des épreuves (competitions) en compétitions (meets) : identité d'une épreuve d'un import à l'autre,
// titre du regroupement et choix du regroupement d'accueil d'une épreuve importée.

import { competitionLabel, type Snapshot } from './competition.ts';

// Écart maximal, en jours, entre la date d'une épreuve et chaque date de son regroupement.
export const MEET_WINDOW_DAYS = 5;

const CATEGORY_ALIASES: Record<string, string> = {
  M7: 'M7', POUSSINS: 'M7', POUSSIN: 'M7',
  M9: 'M9', PUPILLES: 'M9', PUPILLE: 'M9',
  M11: 'M11', BENJAMINS: 'M11', BENJAMIN: 'M11',
  M13: 'M13',
  M14: 'M14',
  M15: 'M15', MINIMES: 'M15', MINIME: 'M15',
  M17: 'M17', CADETS: 'M17', CADET: 'M17',
  M20: 'M20', JUNIORS: 'M20', JUNIOR: 'M20',
  M23: 'M23', ESPOIRS: 'M23', ESPOIR: 'M23',
  SENIOR: 'SENIOR', SENIORS: 'SENIOR', S: 'SENIOR',
  VETERAN: 'VETERAN', VETERANS: 'VETERAN', V: 'VETERAN',
  V1: 'V1', V2: 'V2', V3: 'V3', V4: 'V4',
};

// Sans diacritiques, minuscules, toute suite de caractères non alphanumériques réduite à un espace.
function normalizeText(raw: string): string {
  return raw.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// « Club Organisateur  Épée. » → « club organisateur epee » ; null si vide.
export function organizerKey(raw: string | null): string | null {
  if (raw === null) return null;
  const key = normalizeText(raw);
  return key === '' ? null : key;
}

function normalizedCategory(category: string | null): string {
  if (!category) return '';
  const clean = category
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // retire les accents (Sénior -> SENIOR)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');      // retire espaces, tirets, parenthèses
  return CATEGORY_ALIASES[clean] ?? clean;
}

// Avec ID fédéral : `fed:<ID>:<arme><sexe>:<catégorie>` ; sinon `t:<titre normalisé>:<date>:<arme><sexe>:<catégorie>`.
export function identityKey(s: Snapshot): string {
  const tail = `${s.weapon ?? ''}${s.gender ?? ''}:${normalizedCategory(s.category)}`;
  if (s.federationId) return `fed:${s.federationId}:${tail}`;
  return `t:${normalizeText(s.title)}:${s.date ?? ''}:${tail}`;
}

// Mots (normalisés) d'arme, de sexe ou de catégorie retirés de la fin d'un titre.
const CATEGORY_WORDS = new Set([
  'epee', 'fleuret', 'sabre', 'hommes', 'homme', 'dames', 'dame', 'masculin', 'masculins',
  'feminin', 'feminine', 'feminins', 'feminines', 'mixte', 'h', 'd',
]);
const CATEGORY_PATTERN = /^(m\d+|u\d+|seniors?|juniors?|cadets?|minimes?|benjamins?|pupilles?|poussins?|veterans?|v\d)$/;

// Titre du regroupement : TitreLong sans ses mots finaux d'arme, de sexe ou de catégorie.
// « Circuit exemple M15 Hommes » → « Circuit exemple » ; titre complet si tout disparaît.
export function meetTitle(s: Snapshot): string {
  const own = new Set(
    [competitionLabel(s.weapon, s.gender, s.category), s.category ?? '']
      .flatMap((part) => normalizeText(part).split(' '))
      .filter((w) => w !== ''),
  );
  const words = s.title.trim().split(/\s+/).filter((w) => w !== '');
  let end = words.length;
  while (end > 0) {
    const w = normalizeText(words[end - 1]!);
    if (w !== '' && !CATEGORY_WORDS.has(w) && !CATEGORY_PATTERN.test(w) && !own.has(w)) break;
    end--;
  }
  return (end === 0 ? words : words.slice(0, end)).join(' ');
}

// Clé de regroupement des fichiers sans organisateur : meetTitle normalisé, posée à la création du regroupement.
export function meetTitleKey(s: Snapshot): string {
  return normalizeText(meetTitle(s));
}

// Libellé d'une épreuve dans son regroupement : « Épée hommes M15 », sinon le titre du fichier.
export function competitionTitle(s: Snapshot): string {
  return competitionLabel(s.weapon, s.gender, s.category) || s.title;
}

// start, end : plus ancienne et plus récente date des épreuves d'un regroupement.
export type DateSpan = { start: string | null; end: string | null };
export type MeetCandidate = DateSpan & { id: number; organizerKey: string | null; titleKey: string };

function dayNumber(date: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000;
}

// Écart en jours entre la date et le début du regroupement si elle est à MEET_WINDOW_DAYS jours au plus de son début ET de sa fin
// (toutes les dates d'un regroupement tiennent ainsi dans la fenêtre, quel que soit l'ordre des imports) ; sinon null.
// Date illisible : 0 (rien ne contredit le regroupement).
function windowGap(date: string, span: DateSpan): number | null {
  if (span.start === null) return null;
  const [day, start, end] = [dayNumber(date), dayNumber(span.start), dayNumber(span.end ?? span.start)];
  if (day === null || start === null || end === null) return 0;
  const gap = Math.abs(day - start);
  return gap <= MEET_WINDOW_DAYS && Math.abs(day - end) <= MEET_WINDOW_DAYS ? gap : null;
}

// Une épreuve déjà regroupée y reste-t-elle après un nouvel import ? others : dates des autres épreuves du regroupement
// (null si elle y est seule). Fichier sans organisateur : elle reste (rien ne contredit le regroupement).
export function stillFits(meet: { organizerKey: string | null }, others: DateSpan | null, s: Snapshot): boolean {
  const org = organizerKey(s.organizer);
  if (org === null) return true;
  if (meet.organizerKey !== org) return false;
  if (others === null || others.start === null || s.date === null) return true;
  return windowGap(s.date, others) !== null;
}

// Regroupement d'accueil d'une épreuve, null s'il faut en créer un.
// Avec organisateur : même organisateur normalisé, date à MEET_WINDOW_DAYS jours au plus de toutes ses dates ; le plus proche
// de son début, puis le plus petit id.
// Sans organisateur (fichier d'inscription) : regroupement sans organisateur, de même clé de titre et de même date de début.
export function chooseMeet(candidates: MeetCandidate[], s: Snapshot): number | null {
  if (s.date === null) return null;
  const org = organizerKey(s.organizer);
  if (org !== null) {
    if (dayNumber(s.date) === null) return null;
    let best: { id: number; gap: number } | null = null;
    for (const c of candidates) {
      if (c.organizerKey !== org) continue;
      const gap = windowGap(s.date, c);
      if (gap === null) continue;
      if (best === null || gap < best.gap || (gap === best.gap && c.id < best.id)) best = { id: c.id, gap };
    }
    return best?.id ?? null;
  }
  const titleKey = meetTitleKey(s);
  let best: number | null = null;
  for (const c of candidates) {
    if (c.organizerKey !== null || c.start !== s.date || c.titleKey !== titleKey) continue;
    if (best === null || c.id < best) best = c.id;
  }
  return best;
}
