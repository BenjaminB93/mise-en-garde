-- Clé de dépôt : permet à un programme (script qui relaie les fichiers reçus par FTP…) d'importer des fichiers au nom d'un
-- organisateur, sans session, par POST /api/ingest. Ne donne accès à rien d'autre. Créée et révoquée par l'organisateur.
CREATE TABLE api_keys (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT    NOT NULL UNIQUE,                 -- SHA-256 de la clé, jamais la clé en clair
  label        TEXT    NOT NULL,
  created_at   TEXT    NOT NULL,
  last_used_at TEXT
);
CREATE INDEX api_keys_user ON api_keys(user_id);
