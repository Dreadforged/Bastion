-- Names. Every account can pick a username (unique, never searchable) and a display name.
-- No row means the person has not chosen either yet; the app falls back to a short id.
-- Per-server nicknames live in the Server object, not here.
CREATE TABLE profiles (
  user_id      TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  username     TEXT NOT NULL COLLATE NOCASE,
  display_name TEXT,
  updated_at   INTEGER NOT NULL
);

CREATE UNIQUE INDEX profiles_username ON profiles (username COLLATE NOCASE);
