# 0007. Messaging encryption: MLS groups of devices, with the server as a dumb delivery service

- Status: accepted (written after the code, to record choices already built)
- Date: 2026-11-21

## Context

Encrypted DMs, private groups and private channels must be unreadable to us and
to Cloudflare. Channels can have up to 200 members, people use more than one
device, and members come and go. We needed a protocol that handles groups, not
just pairs, and that someone else has already specified and reviewed.

We also run on Durable Objects, which are good at ordering things and bad at
anything that needs long-lived secrets.

## Decision

- **Protocol: MLS (RFC 9420)** through OpenMLS 0.9, wrapped in `crates/crypto`
  and compiled to WebAssembly for the browser. We do not write our own
  ratchets. Ciphersuite `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`, basic
  credentials, ratchet tree sent in the group.
- **Members are devices, not accounts.** A device's identity is
  `userId/deviceId` with its own signing key, made on the device. The server
  pins the public key per device and refuses a different one later.
- **One MLS group per encrypted conversation.** A DM, a private group and a
  private channel are each one group. A DM call uses a separate throwaway
  two-person group (see ADR 0004).
- **The server is a delivery service only.** One Durable Object per
  conversation (`workers/durable/src/conversation/`) accepts exactly one commit
  per epoch, keeps an append-only log of commits, welcomes and messages, and
  hands out key packages from D1. It holds no keys and cannot read the log.
  It checks who may change membership and rate limits, but clients check the
  MLS commits themselves.
- **Removal is enforced by the server first, then by cryptography.** When
  someone loses access (kick, ban, lost channel permission, revoked device),
  they are cut off from new items immediately and marked pending removal.
  Sends are refused with `rotation_required` until a remaining member commits
  the removal, so nothing is encrypted under keys the removed device holds.
- **Padding.** Plaintext is padded to 256 B, 1, 4, 16 or 64 KB before
  encryption, so ciphertext length reveals only the bucket.
- **Safety codes.** Two devices' identity keys give a 60-digit code to compare.
  The function exists; the web client does not show it yet.
- **Ids.** Conversation ids are 16 bytes derived from the user and an
  idempotency key, so a retry cannot create a second group.
- **Group state lives only on devices**, in the encrypted vault (ADR 0008).

## Consequences

- The server sees who is in each conversation, when messages go, and the size
  bucket. It cannot read content.
- Adding and removing members is a real cryptographic commit, so it costs a
  round trip and needs an online member. A device that joins an encrypted
  channel later waits for another member to add it.
- A new device starts with no history. Moving history is its own design
  (ADR 0006).
- There is no account-level identity key. The server could hand out a wrong
  device key when a key package is claimed. Safety codes are the defence, and
  the app does not show them yet. This is the top question for the outside
  review.
- A 200-member group makes commits bigger and slower than a DM. The limit is a
  guess to be tested.
- The Rust wrapper is small, but we depend on OpenMLS for correctness. It has
  not had an outside review of our usage yet, and we do not claim
  end-to-end encryption in public until it has.
- Rollback of a rejected commit, single-use key packages that run out, and
  state compatibility across versions are our responsibility, not MLS's.
