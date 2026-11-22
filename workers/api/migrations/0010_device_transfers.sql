-- Moving message history to a new device. Every value is opaque to the server:
-- public keys, a hash and encrypted history. A row lives for 15 minutes at most
-- and is deleted when the new device has fetched the history. Nothing here is
-- the history itself in readable form.
CREATE TABLE device_transfers (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  new_device_id TEXT NOT NULL REFERENCES devices (id) ON DELETE CASCADE,
  commitment    TEXT NOT NULL,         -- base64 SHA-256 of the new device's public key
  old_device_id TEXT REFERENCES devices (id) ON DELETE CASCADE,
  old_public    TEXT,                  -- base64 ECDH public key of the old device
  new_public    TEXT,                  -- base64 ECDH public key of the new device
  ciphertext    TEXT,                  -- base64 encrypted history
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL
);
CREATE INDEX device_transfers_user ON device_transfers (user_id);
CREATE INDEX device_transfers_expiry ON device_transfers (expires_at);
