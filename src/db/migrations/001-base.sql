-- Instants en ISO 8601 UTC ('YYYY-MM-DDTHH:MM:SS.sssZ'). Jetons stockés en SHA-256 (hex), jamais en clair.

-- Organisateur(s) : comptes créés en ligne de commande (npm run create-admin), pas d'inscription publique.
CREATE TABLE users (
  id         INTEGER PRIMARY KEY,
  username   TEXT    NOT NULL,
  username_key TEXT  NOT NULL UNIQUE,                 -- NFC + minuscules, calculé par l'appli
  pw_hash    TEXT    NOT NULL,                        -- scrypt
  created_at TEXT    NOT NULL
);

CREATE TABLE sessions (
  token_hash   TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT    NOT NULL,
  expires_at   TEXT    NOT NULL,
  last_seen_at TEXT    NOT NULL
) WITHOUT ROWID;
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expires ON sessions(expires_at);

-- slug : partie secrète du lien public (/c/<slug>), aléatoire, impossible à deviner.
-- snapshot : dernier import normalisé (JSON du type Snapshot de src/domain/competition.ts), NULL avant le premier import.
CREATE TABLE competitions (
  id          INTEGER PRIMARY KEY,
  owner_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slug        TEXT    NOT NULL UNIQUE,
  salt        TEXT    NOT NULL,                       -- aléatoire : clés publiques des participants = HMAC(salt, clé interne), la licence n'est jamais exposée
  title       TEXT    NOT NULL,
  snapshot    TEXT,
  imported_at TEXT,
  closed_at   TEXT,                                   -- clôturée : plus d'import, purge des spectateurs ensuite
  created_at  TEXT    NOT NULL
);
CREATE INDEX competitions_owner ON competitions(owner_id);

-- Historique des imports (sans le fichier) : récapitulatif affiché à l'organisateur.
CREATE TABLE imports (
  id             INTEGER PRIMARY KEY,
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  imported_at    TEXT    NOT NULL,
  file_name      TEXT,
  finished_matches INTEGER NOT NULL,
  new_events     INTEGER NOT NULL
);
CREATE INDEX imports_competition ON imports(competition_id);

-- Événements déjà émis (clé de src/domain/events.ts) : jamais réémis. Sert aussi de fil d'actualité public.
CREATE TABLE events (
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  key            TEXT    NOT NULL,
  type           TEXT    NOT NULL,
  participants   TEXT    NOT NULL,                    -- JSON : ParticipantKey[]
  title          TEXT    NOT NULL,
  body           TEXT    NOT NULL,
  created_at     TEXT    NOT NULL,
  PRIMARY KEY (competition_id, key)
) WITHOUT ROWID;
CREATE INDEX events_recent ON events(competition_id, created_at);

-- Spectateur anonyme : un appareil, identifié par un jeton (cookie). Aucune donnée personnelle.
CREATE TABLE devices (
  token_hash   TEXT PRIMARY KEY,
  created_at   TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
) WITHOUT ROWID;

-- Abonnement Web Push d'un appareil (endpoint fourni par le navigateur, unique par appareil).
CREATE TABLE push_subscriptions (
  endpoint     TEXT PRIMARY KEY,
  device_hash  TEXT NOT NULL REFERENCES devices(token_hash) ON DELETE CASCADE,
  p256dh       TEXT NOT NULL,
  auth         TEXT NOT NULL,
  created_at   TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX push_subscriptions_device ON push_subscriptions(device_hash);

-- Ce que suit un appareil dans une compétition : un participant (tireur ou équipe) ou tout un club.
CREATE TABLE follows (
  device_hash    TEXT    NOT NULL REFERENCES devices(token_hash) ON DELETE CASCADE,
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  kind           TEXT    NOT NULL CHECK (kind IN ('participant', 'club')),
  value          TEXT    NOT NULL,                    -- ParticipantKey, ou nom de club tel que dans le fichier
  created_at     TEXT    NOT NULL,
  PRIMARY KEY (device_hash, competition_id, kind, value)
) WITHOUT ROWID;
CREATE INDEX follows_competition ON follows(competition_id, kind, value);
