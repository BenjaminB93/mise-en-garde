-- Vocabulaire : un « meet » (compétition, dans l'interface) regroupe des « competitions » (épreuves : une arme, un sexe, une catégorie).
-- Données de test effacées : épreuves, imports, événements et suivis recréés ci-dessous.
DROP TABLE follows;
DROP TABLE events;
DROP TABLE imports;
DROP TABLE competitions;
DELETE FROM devices WHERE token_hash NOT IN (SELECT device_hash FROM push_subscriptions);

-- Regroupement d'épreuves : même organisateur, dates à 5 jours au plus les unes des autres. Lien public /c/<slug>.
-- organizer_key : organisateur normalisé (sans accents, casse ni espaces superflus) ; NULL tant qu'aucun fichier ne l'a fourni.
-- title_key : titre normalisé du premier fichier, regroupe les fichiers sans organisateur ; le titre affiché est renommable.
-- salt : clés publiques des tireurs et arbitres = HMAC(salt, clé interne), communes à toutes les épreuves du regroupement.
CREATE TABLE meets (
  id            INTEGER PRIMARY KEY,
  owner_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug          TEXT    NOT NULL UNIQUE,
  salt          TEXT    NOT NULL,
  title         TEXT    NOT NULL,
  title_key     TEXT    NOT NULL,
  organizer     TEXT,
  organizer_key TEXT,
  place         TEXT,
  start_date    TEXT,                                 -- 'YYYY-MM-DD' : plus ancienne date de ses épreuves
  created_at    TEXT    NOT NULL
);
CREATE INDEX meets_owner ON meets(owner_id, organizer_key, start_date);

-- Ancien lien d'un regroupement absorbé par une fusion : reste valide.
CREATE TABLE meet_aliases (
  slug    TEXT    PRIMARY KEY,
  meet_id INTEGER NOT NULL REFERENCES meets(id) ON DELETE CASCADE
) WITHOUT ROWID;

-- Épreuve : lien public /e/<slug>, née d'un import. identity_key : retrouve l'épreuve d'un import à l'autre (ID fédéral +
-- arme/sexe/catégorie, sinon titre + date + arme/sexe/catégorie). placed_manually : déplacée à la main, plus jamais regroupée automatiquement.
-- snapshot : dernier import normalisé (JSON du type Snapshot de src/domain/competition.ts).
CREATE TABLE competitions (
  id              INTEGER PRIMARY KEY,
  owner_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meet_id         INTEGER NOT NULL REFERENCES meets(id) ON DELETE CASCADE,
  slug            TEXT    NOT NULL UNIQUE,
  title           TEXT    NOT NULL,
  identity_key    TEXT    NOT NULL,
  placed_manually INTEGER NOT NULL DEFAULT 0 CHECK (placed_manually IN (0, 1)),
  snapshot        TEXT    NOT NULL,
  imported_at     TEXT    NOT NULL,
  closed_at       TEXT,                               -- clôturée : plus d'import, purge des suivis ensuite
  created_at      TEXT    NOT NULL
);
CREATE INDEX competitions_owner ON competitions(owner_id);
CREATE UNIQUE INDEX competitions_identity ON competitions(owner_id, identity_key);
CREATE INDEX competitions_meet ON competitions(meet_id);

-- Historique des imports (sans le fichier) : récapitulatif affiché à l'organisateur.
CREATE TABLE imports (
  id               INTEGER PRIMARY KEY,
  competition_id   INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  imported_at      TEXT    NOT NULL,
  file_name        TEXT,
  finished_matches INTEGER NOT NULL,
  new_events       INTEGER NOT NULL
);
CREATE INDEX imports_competition ON imports(competition_id);

-- Événements déjà émis (clé de src/domain/events.ts) : jamais réémis. Sert aussi de fil d'actualité public.
CREATE TABLE events (
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  key            TEXT    NOT NULL,
  type           TEXT    NOT NULL,
  participants   TEXT    NOT NULL,                    -- JSON : clés de participants ou d'arbitres
  title          TEXT    NOT NULL,
  body           TEXT    NOT NULL,
  created_at     TEXT    NOT NULL,
  PRIMARY KEY (competition_id, key)
) WITHOUT ROWID;
CREATE INDEX events_recent ON events(competition_id, created_at);

-- Suivis au niveau du regroupement : un tireur, un club ou un arbitre suivi l'est dans toutes les épreuves du regroupement,
-- que la case ait été cochée depuis le lien du regroupement ou celui d'une épreuve.
CREATE TABLE follows (
  device_hash TEXT    NOT NULL REFERENCES devices(token_hash) ON DELETE CASCADE,
  meet_id     INTEGER NOT NULL REFERENCES meets(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL CHECK (kind IN ('participant', 'club', 'referee')),
  value       TEXT    NOT NULL,                        -- clé interne (tireur, équipe, arbitre) ou nom de club tel que dans le fichier
  created_at  TEXT    NOT NULL,
  PRIMARY KEY (device_hash, meet_id, kind, value)
) WITHOUT ROWID;
CREATE INDEX follows_meet ON follows(meet_id, kind, value);
