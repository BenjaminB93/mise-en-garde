// Modèle normalisé d'une compétition d'escrime, indépendant du format d'import (XML FIE) et du logiciel qui l'a produit.
// Un import produit un Snapshot complet ; l'état d'une compétition est le dernier Snapshot importé.

export type Kind = 'individuel' | 'equipes';

// Clé stable d'un participant d'un import à l'autre (tireur en individuel, équipe en équipes).
// Tireur : `lic:<licence>` si la licence est présente, sinon `id:<ID du fichier>`. Équipe : `eq:<nom normalisé>`, sinon `eqid:<ID>`.
export type ParticipantKey = string;

export type Fencer = {
  key: string;              // même règle que ParticipantKey d'un tireur
  lastName: string;
  firstName: string;
  club: string | null;
  nation: string | null;
  teamKey: ParticipantKey | null; // équipes : équipe du tireur
};

export type Team = {
  key: ParticipantKey;
  name: string;
  club: string | null;
  nation: string | null;
};

// Date et heure locales du lieu de compétition, sans fuseau : 'YYYY-MM-DD' et 'HH:MM'.
export type LocalSchedule = { date: string | null; time: string | null };

// V victoire, D défaite, A abandon, E exclusion, F forfait (non présenté) ; null : pas encore tiré.
export type BoutStatus = 'V' | 'D' | 'A' | 'E' | 'F';

export type Side = {
  participant: ParticipantKey | null; // null : exempt ou adversaire pas encore connu
  score: number | null;
  status: BoutStatus | null;
};

// Arbitre. Clé stable d'un import à l'autre : `arb:<licence>` (Licence, LicenceNat ou IdOrigine), sinon `arbid:<ID du fichier>`.
export type RefereeKey = string;

export type Referee = {
  key: RefereeKey;
  lastName: string;
  firstName: string;
  club: string | null;
  nation: string | null;
};

// Affectation d'un arbitre à une poule ou un match. Role : P principal, A deuxième arbitre, V vidéo ; null si non précisé.
export type RefereeAssignment = { referee: RefereeKey; role: 'P' | 'A' | 'V' | null };

export type Match = {
  key: string;              // stable d'un import à l'autre, unique dans le Snapshot
  piste: string | null;
  schedule: LocalSchedule;
  sides: [Side, Side];
  winner: ParticipantKey | null; // null tant que le match n'est pas fini
  referees: RefereeAssignment[];
};

export type Pool = {
  key: string;              // `t<n° du tour>-p<n° de poule>`
  round: number;            // 1, 2… (tours de poules)
  number: number;
  piste: string | null;
  schedule: LocalSchedule;
  participants: ParticipantKey[]; // ordre de la poule (NoDansLaPoule)
  matches: Match[];
  referees: RefereeAssignment[];
};

// Résultat d'un participant à l'issue d'un tour de poules.
// Q qualifié, N non qualifié (éliminé), A abandon, E exclu, X exempté du tour ; null : tour en cours.
export type RoundResult = {
  round: number;
  participant: ParticipantKey;
  rank: number | null;
  status: 'Q' | 'N' | 'A' | 'E' | 'X' | null;
};

export type Bracket = {
  key: string;              // `<ID de la suite>-<ID du tableau>`, ex. `A-A32`
  suiteTitle: string | null; // ex. « Tableau principal », « Places 5 à 8 »
  size: number;             // 64, 32… (Taille) ; 2 = finale
  matches: Match[];
};

export type Snapshot = {
  kind: Kind;
  isBase?: boolean;          // optionnel : true uniquement lorsque le parser lit un élément racine Base*
  title: string;            // TitreLong, sinon TitreCourt, sinon libellé construit
  federationId: string | null; // attribut ID de la racine (numéro de l'épreuve à la fédération) ; null si absent ou « 0 »
  organizer: string | null; // Organisateur (absent des fichiers d'inscription de l'extranet)
  place: string | null;     // Lieu
  weapon: 'E' | 'F' | 'S' | null;
  gender: 'M' | 'F' | 'X' | null;
  category: string | null;  // tel quel (`S`, `SENIOR`, `M17`…)
  date: string | null;      // 'YYYY-MM-DD'
  fencers: Fencer[];
  teams: Team[];            // vide en individuel
  referees: Referee[];
  pools: Pool[];
  roundResults: RoundResult[];
  brackets: Bracket[];      // dans l'ordre du fichier
  finalRanking: { participant: ParticipantKey; rank: number }[]; // vide tant que la compétition n'est pas finie
};

// Nombre de matchs terminés : sert à repérer un fichier plus ancien que l'état courant.
export function finishedMatchCount(s: Snapshot): number {
  let n = 0;
  for (const p of s.pools) for (const m of p.matches) if (m.winner !== null) n++;
  for (const b of s.brackets) for (const m of b.matches) if (m.winner !== null) n++;
  return n;
}

const WEAPONS: Record<string, string> = { E: 'Épée', F: 'Fleuret', S: 'Sabre' };
const GENDERS: Record<string, string> = { M: 'hommes', F: 'dames', X: 'mixte' };
const CATEGORIES: Record<string, string> = {
  S: 'seniors', SENIOR: 'seniors', SENIORS: 'seniors', J: 'juniors', JUNIOR: 'juniors', JUNIORS: 'juniors',
  C: 'cadets', CADET: 'cadets', CADETS: 'cadets', V: 'vétérans', VETERAN: 'vétérans', VETERANS: 'vétérans',
};

// « Épée hommes seniors » ; catégorie inconnue gardée telle quelle (`M17`) ; vide si rien n'est connu.
export function competitionLabel(weapon: Snapshot['weapon'], gender: Snapshot['gender'], category: string | null): string {
  return [weapon && WEAPONS[weapon], gender && GENDERS[gender], category && (CATEGORIES[category.toUpperCase()] ?? category)]
    .filter(Boolean).join(' ');
}
