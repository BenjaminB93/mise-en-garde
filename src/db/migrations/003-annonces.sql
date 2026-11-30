-- Annonce libre de l'organisateur à une compétition (regroupement) : envoyée en notification à tous les appareils qui y suivent
-- quelque chose, affichée en tête de ses pages publiques.
CREATE TABLE announcements (
  id         INTEGER PRIMARY KEY,
  meet_id    INTEGER NOT NULL REFERENCES meets(id) ON DELETE CASCADE,
  title      TEXT    NOT NULL,
  body       TEXT    NOT NULL,
  created_at TEXT    NOT NULL
);
CREATE INDEX announcements_meet ON announcements(meet_id, created_at);
