-- Rendre owner_id nullable sur meets et competitions, et garantir l'unicité globale de identity_key.
PRAGMA foreign_keys = OFF;

-- 1. Table meets : owner_id devient nullable
CREATE TABLE meets_new (
  id            INTEGER PRIMARY KEY,
  owner_id      INTEGER REFERENCES users(id) ON DELETE CASCADE,
  slug          TEXT    NOT NULL UNIQUE,
  salt          TEXT    NOT NULL,
  title         TEXT    NOT NULL,
  title_key     TEXT    NOT NULL,
  organizer     TEXT,
  organizer_key TEXT,
  place         TEXT,
  start_date    TEXT,
  created_at    TEXT    NOT NULL
);
INSERT INTO meets_new SELECT * FROM meets;
DROP TABLE meets;
ALTER TABLE meets_new RENAME TO meets;
CREATE INDEX meets_owner ON meets(owner_id);

-- 2. Table competitions : owner_id nullable, identity_key unique globalement
CREATE TABLE competitions_new (
  id              INTEGER PRIMARY KEY,
  owner_id        INTEGER REFERENCES users(id) ON DELETE CASCADE,
  meet_id         INTEGER NOT NULL REFERENCES meets(id) ON DELETE CASCADE,
  slug            TEXT    NOT NULL UNIQUE,
  title           TEXT    NOT NULL,
  identity_key    TEXT    NOT NULL UNIQUE,
  placed_manually INTEGER NOT NULL DEFAULT 0,
  snapshot        TEXT    NOT NULL,
  imported_at     TEXT    NOT NULL,
  closed_at       TEXT,
  created_at      TEXT    NOT NULL
);
INSERT INTO competitions_new SELECT * FROM competitions;
DROP TABLE competitions;
ALTER TABLE competitions_new RENAME TO competitions;
CREATE INDEX competitions_owner ON competitions(owner_id);
CREATE INDEX competitions_meet ON competitions(meet_id);

PRAGMA foreign_keys = ON;
