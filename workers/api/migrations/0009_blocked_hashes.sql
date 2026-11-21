-- SHA-256 of public images that were blocked, so an identical copy is refused
-- on upload. Filled automatically when a scanner reports a match, and by staff
-- for removed items. Holds only a hash and a short reference: no file, no user.
CREATE TABLE blocked_hashes (
  sha256     TEXT PRIMARY KEY,   -- lowercase hex, of the stripped bytes
  reference  TEXT,               -- scanner or staff note, never shown to users
  created_at INTEGER NOT NULL    -- unix ms
);
