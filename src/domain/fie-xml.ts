import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { type Bracket, type BoutStatus, type Fencer, type Kind, type Match, type ParticipantKey, type Pool, type Referee,
  type RefereeAssignment, type RoundResult, type Side, type Snapshot, type Team, competitionLabel } from './competition.ts';

// Lecture d'un fichier XML FIE (spec v3.1, variantes Engarde / BellePoule / FencingTime) vers un Snapshot.
// Tolérant : attribut ou élément inconnu ignoré, absent = null, noms d'éléments et d'attributs sans casse.

export type ImportFormatErrorCode = 'invalid_xml' | 'unsupported_format';

export class ImportFormatError extends Error {
  readonly code: ImportFormatErrorCode;
  constructor(code: ImportFormatErrorCode, message: string) {
    super(message);
    this.name = 'ImportFormatError';
    this.code = code;
  }
}

const ROOTS: Record<string, { kind: Kind; base: boolean }> = {
  basecompetitionindividuelle: { kind: 'individuel', base: true },
  basecompetitionparequipes: { kind: 'equipes', base: true },
  competitionindividuelle: { kind: 'individuel', base: false },
  competitionparequipes: { kind: 'equipes', base: false },
};

const XML_ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

// Entités standard et numériques seulement : les entités déclarées dans un DOCTYPE ne sont jamais expansées.
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, e: string) => {
    if (e[0] !== '#') return XML_ENTITIES[e] ?? whole;
    const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
  });
}

// Tous les éléments en tableau ; processEntities désactivé, décodage fait par decodeEntities.
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  processEntities: false,
  htmlEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (_name: string, _jPath: unknown, _isLeaf: boolean, isAttribute: boolean) => !isAttribute,
  attributeValueProcessor: (_name: string, value: string) => decodeEntities(value),
});

type XNode = Record<string, unknown>;

function asNode(v: unknown): XNode {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as XNode) : {};
}

function findKey(node: XNode, name: string): string | undefined {
  const lower = name.toLowerCase();
  return Object.keys(node).find((k) => k.toLowerCase() === lower);
}

// Un élément vide (`<Tireur/>`) donne un nœud sans attribut.
function kids(node: XNode, name: string): XNode[] {
  const k = findKey(node, name);
  const v = k === undefined ? undefined : node[k];
  return Array.isArray(v) ? v.map(asNode) : [];
}

function kid(node: XNode, name: string): XNode {
  return kids(node, name)[0] ?? {};
}

function attr(node: XNode, name: string): string | null {
  const k = findKey(node, '@' + name);
  const v = k === undefined ? undefined : node[k];
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
}

function toInt(s: string | null): number | null {
  return s !== null && /^-?\d+$/.test(s) ? Number(s) : null;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

export function toIsoDate(s: string | null): string | null {
  if (s === null) return null;
  const fr = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const [y, m, d] = fr ? [fr[3], fr[2], fr[1]] : iso ? [iso[1], iso[2], iso[3]] : [];
  if (y === undefined || m === undefined || d === undefined) return null;
  const mm = Number(m), dd = Number(d);
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31 ? `${y}-${pad2(mm)}-${pad2(dd)}` : null;
}

export function toTime(s: string | null): string | null {
  const t = s === null ? null : /^(\d{1,2})[:hH.](\d{2})/.exec(s);
  if (!t) return null;
  const h = Number(t[1]), min = Number(t[2]);
  return h < 24 && min < 60 ? `${pad2(h)}:${pad2(min)}` : null;
}

export function normalizeTeamName(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toUpperCase();
}

function firstUpper<T extends string>(s: string | null, allowed: readonly T[]): T | null {
  const c = s?.[0]?.toUpperCase();
  return c !== undefined && (allowed as readonly string[]).includes(c) ? (c as T) : null;
}

export function parseFieXml(text: string): Snapshot {
  const xml = text.replace(/^﻿/, '');
  const valid = XMLValidator.validate(xml);
  if (valid !== true) {
    throw new ImportFormatError('invalid_xml', `Le fichier n'est pas un XML valide (ligne ${valid.err.line}, colonne ${valid.err.col}).`);
  }
  let doc: XNode;
  try {
    doc = asNode(parser.parse(xml));
  } catch {
    throw new ImportFormatError('invalid_xml', "Le fichier n'est pas un XML lisible (DOCTYPE ou entité externe non pris en charge).");
  }
  const rootName = Object.keys(doc).find((k) => !k.startsWith('#') && !k.startsWith('?'));
  if (rootName === undefined) throw new ImportFormatError('invalid_xml', "Le fichier ne contient aucun élément XML.");
  const format = ROOTS[rootName.toLowerCase()];
  if (format === undefined) {
    throw new ImportFormatError('unsupported_format', `Format non reconnu : élément racine « ${rootName} » (attendu : une compétition au format XML FIE).`);
  }
  const root = kid(doc, rootName);
  const { kind, base } = format;

  // Participants du bloc de tête ; les REF des phases renvoient à leurs ID.
  const fencers: Fencer[] = [];
  const fencerByKey = new Map<string, Fencer>();
  const fencerById = new Map<string, string>();
  const teams: Team[] = [];
  const teamKeys = new Set<string>();
  const teamById = new Map<string, string>();

  const addTeam = (name: string | null, id: string | null, club: string | null, nation: string | null): string | null => {
    const key = name !== null ? 'eq:' + normalizeTeamName(name) : id !== null ? 'eqid:' + id : null;
    if (key === null) return null;
    if (!teamKeys.has(key)) {
      teamKeys.add(key);
      teams.push({ key, name: name ?? id ?? '', club, nation });
    }
    if (id !== null) teamById.set(id, key);
    return key;
  };

  const addFencer = (n: XNode, teamKey: string | null): void => {
    const id = attr(n, 'ID');
    const licence = attr(n, 'Licence') ?? attr(n, 'LicenceNat') ?? attr(n, 'IdOrigine');
    const key = licence !== null ? 'lic:' + licence : id !== null ? 'id:' + id : null;
    if (key === null) return;
    if (id !== null) fencerById.set(id, key);
    const known = fencerByKey.get(key);
    if (known) {
      known.teamKey ??= teamKey;
      return;
    }
    const f: Fencer = {
      key,
      lastName: attr(n, 'Nom') ?? '',
      firstName: attr(n, 'Prenom') ?? '',
      club: attr(n, 'Club'),
      nation: attr(n, 'Nation'),
      teamKey,
    };
    fencerByKey.set(key, f);
    fencers.push(f);
  };

  const headTeams = kids(kid(root, 'Equipes'), 'Equipe');
  if (kind === 'equipes') {
    for (const e of headTeams) {
      const teamKey = addTeam(attr(e, 'Nom'), attr(e, 'ID'), attr(e, 'Club'), attr(e, 'Nation'));
      for (const t of kids(e, 'Tireur')) addFencer(t, teamKey);
    }
  }
  const headFencers = kids(kid(root, 'Tireurs'), 'Tireur');
  for (const t of headFencers) {
    let teamKey: string | null = null;
    const team = kind === 'equipes' ? attr(t, 'Equipe') : null;
    if (team !== null) {
      const byName = 'eq:' + normalizeTeamName(team);
      teamKey = teamKeys.has(byName) ? byName : (teamById.get(team) ?? addTeam(team, null, null, null));
    }
    addFencer(t, teamKey);
  }

  // Arbitres du bloc de tête ; les <Arbitre REF> des poules et matchs renvoient à leurs ID. Date de naissance jamais lue.
  const referees: Referee[] = [];
  const refereeKeys = new Set<string>();
  const refereeById = new Map<string, string>();
  for (const n of kids(kid(root, 'Arbitres'), 'Arbitre')) {
    const id = attr(n, 'ID');
    const licence = attr(n, 'Licence') ?? attr(n, 'LicenceNat') ?? attr(n, 'IdOrigine');
    const key = licence !== null ? 'arb:' + licence : id !== null ? 'arbid:' + id : null;
    if (key === null) continue;
    if (id !== null) refereeById.set(id, key);
    if (refereeKeys.has(key)) continue;
    refereeKeys.add(key);
    referees.push({ key, lastName: attr(n, 'Nom') ?? '', firstName: attr(n, 'Prenom') ?? '', club: attr(n, 'Club'), nation: attr(n, 'Nation') });
  }
  // Role : lettre seule P, A ou V ; toute autre valeur (« Arbitre »…) donne null.
  const assignmentsOf = (n: XNode): RefereeAssignment[] => kids(n, 'Arbitre').flatMap((a) => {
    const ref = attr(a, 'REF');
    const role = attr(a, 'Role')?.toUpperCase();
    return ref === null ? [] : [{ referee: refereeById.get(ref) ?? 'arbid:' + ref, role: role === 'P' || role === 'A' || role === 'V' ? role : null }];
  });

  // Dans les phases, un participant est un <Tireur REF> en individuel, un <Equipe REF> en équipes.
  const participantTag = kind === 'equipes' ? 'Equipe' : 'Tireur';
  const participantOf = (n: XNode): ParticipantKey | null => {
    const ref = attr(n, 'REF');
    if (ref === null) return null;
    return kind === 'equipes' ? (teamById.get(ref) ?? 'eqid:' + ref) : (fencerById.get(ref) ?? 'id:' + ref);
  };

  // exemptAllowed : premier tableau de la première suite, où un participant seul est un exempt. Ailleurs (suites de classement
  // alimentées par les perdants), il attend son adversaire.
  const buildMatch = (m: XNode, key: (sides: [Side, Side]) => string, exemptAllowed: boolean): Match => {
    const nodes = kids(m, participantTag);
    const raw = [nodes[0] ?? {}, nodes[1] ?? {}].map((n) => ({
      side: { participant: participantOf(n), score: toInt(attr(n, 'Score')), status: firstUpper<BoutStatus>(attr(n, 'Statut'), ['V', 'D', 'A', 'E', 'F']) },
      marked: firstUpper(attr(n, 'Statut'), ['V', 'Q']) !== null,
    }));
    const a = raw[0]!, b = raw[1]!;
    const sides: [Side, Side] = [a.side, b.side];
    return {
      key: key(sides),
      piste: attr(m, 'Piste'),
      schedule: { date: toIsoDate(attr(m, 'Date')), time: toTime(attr(m, 'Heure')) },
      sides,
      winner: winnerOf(a, b, exemptAllowed),
      referees: assignmentsOf(m),
    };
  };

  const phases = kid(root, 'Phases');
  const pools: Pool[] = [];
  const roundResults: RoundResult[] = [];
  kids(phases, 'TourDePoules').forEach((tour, ti) => {
    const round = ti + 1;
    for (const n of kids(tour, participantTag)) {
      const participant = participantOf(n);
      if (participant === null) continue;
      roundResults.push({ round, participant, rank: toInt(attr(n, 'RangFinal')), status: firstUpper(attr(n, 'Statut'), ['Q', 'N', 'A', 'E', 'X']) });
    }
    kids(tour, 'Poule').forEach((p, pi) => {
      const id = attr(p, 'ID') ?? String(pi + 1);
      const key = `t${round}-p${id}`;
      const members = kids(p, participantTag)
        .map((n, i) => ({ participant: participantOf(n), order: toInt(attr(n, 'NoDansLaPoule')) ?? 1000 + i }))
        .filter((x): x is { participant: string; order: number } => x.participant !== null)
        .sort((x, y) => x.order - y.order);
      pools.push({
        key,
        round,
        number: toInt(id) ?? pi + 1,
        piste: attr(p, 'Piste'),
        schedule: { date: toIsoDate(attr(p, 'Date')), time: toTime(attr(p, 'Heure')) },
        participants: members.map((x) => x.participant),
        // L'ID de match de poule varie selon le logiciel : la clé repose sur la paire de participants.
        matches: kids(p, 'Match').map((m, mi) =>
          buildMatch(m, ([s1, s2]) =>
            s1.participant !== null && s2.participant !== null
              ? `${key}-${[s1.participant, s2.participant].sort().join('-')}`
              : `${key}-m${attr(m, 'ID') ?? mi + 1}`, false)),
        referees: assignmentsOf(p),
      });
    });
  });

  const brackets: Bracket[] = [];
  const tableauPhases = kids(phases, 'PhaseDeTableaux');
  let mainFinal: Bracket | undefined;
  tableauPhases.forEach((phase, phi) => {
    kids(phase, 'SuiteDeTableaux').forEach((suite, si) => {
      const suiteId = attr(suite, 'ID') ?? String(si + 1);
      kids(suite, 'Tableau').forEach((tab, ti) => {
        const tabId = attr(tab, 'ID') ?? String(ti + 1);
        const key = `${suiteId}-${tabId}`;
        const matchNodes = kids(tab, 'Match');
        const bracket: Bracket = {
          key,
          suiteTitle: attr(suite, 'Titre'),
          size: toInt(attr(tab, 'Taille')) ?? toInt(/\d+$/.exec(tabId)?.[0] ?? null) ?? matchNodes.length * 2,
          matches: matchNodes.map((m, mi) => buildMatch(m, () => `${key}-m${attr(m, 'ID') ?? mi + 1}`, si === 0 && ti === 0)),
        };
        brackets.push(bracket);
        // Tableau principal : première suite de la dernière phase de tableaux.
        if (phi === tableauPhases.length - 1 && si === 0 && bracket.size === 2) mainFinal = bracket;
      });
    });
  });

  // Classement de tête : national dans un fichier Base*, final dans un déroulé une fois la finale jouée.
  const finished = !base && mainFinal !== undefined && mainFinal.matches.some((m) => m.winner !== null);
  const finalRanking: Snapshot['finalRanking'] = [];
  if (finished) {
    const ranked = kind === 'equipes'
      ? headTeams.map((e) => ({ participant: teamById.get(attr(e, 'ID') ?? '') ?? null, rank: toInt(attr(e, 'Classement')) }))
      : headFencers.map((t) => ({ participant: fencerById.get(attr(t, 'ID') ?? '') ?? null, rank: toInt(attr(t, 'Classement')) }));
    for (const r of ranked) if (r.participant !== null && r.rank !== null && r.rank > 0) finalRanking.push({ participant: r.participant, rank: r.rank });
    finalRanking.sort((x, y) => x.rank - y.rank || (x.participant < y.participant ? -1 : 1));
  }

  const weapon = firstUpper(attr(root, 'Arme'), ['E', 'F', 'S']);
  const gender = firstUpper(attr(root, 'Sexe'), ['M', 'F', 'X']);
  const category = attr(root, 'Categorie');
  const built = competitionLabel(weapon, gender, category);
  const federationId = attr(root, 'ID');

  return {
    kind,
    isBase: base,
    title: attr(root, 'TitreLong') ?? attr(root, 'TitreCourt') ?? (built || 'Compétition'),
    federationId: federationId === null || /^0+$/.test(federationId) ? null : federationId,
    organizer: attr(root, 'Organisateur'),
    place: attr(root, 'Lieu'),
    weapon,
    gender,
    category,
    date: toIsoDate(attr(root, 'Date') ?? attr(root, 'DateDebut')),
    fencers,
    teams: kind === 'equipes' ? teams : [],
    referees,
    pools,
    roundResults,
    brackets,
    finalRanking,
  };
}

type RawSide = { side: Side; marked: boolean };

// Exempt non marqué par le logiciel : le participant seul passe (premier tableau de la première suite uniquement).
function winnerOf(a: RawSide, b: RawSide, exemptAllowed: boolean): ParticipantKey | null {
  const pa = a.side.participant, pb = b.side.participant;
  if (pa !== null && pb !== null) {
    if (a.side.status === 'V') return pa;
    if (b.side.status === 'V') return pb;
    const out = (s: Side) => s.status === 'A' || s.status === 'E' || s.status === 'F';
    if (out(a.side) && !out(b.side)) return pb;
    if (out(b.side) && !out(a.side)) return pa;
    return null;
  }
  const alone = pa !== null ? a : pb !== null ? b : null;
  if (alone === null) return null;
  return alone.marked || exemptAllowed ? alone.side.participant : null;
}
