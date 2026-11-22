# 0006. Message history on a new device: keep it per device, move it device to device

- Status: accepted
- Date: 2026-11-21

## Context

Messages are end-to-end encrypted and the server only holds ciphertext. A new
device cannot read messages from before it joined (MLS, by design), and nothing
on the server can restore them. Alpha users who add a phone or a second browser
see empty chats.

## Decision

History lives on each device. Three steps, in this order:

1. **Keep more locally.** A device keeps 5,000 messages per conversation and
   20,000 sent messages (was 1,000 and 5,000) and asks the browser for
   persistent storage so it is not evicted when disk runs low. The saved bundle
   is rewritten whole on each save, so these stay moderate. Going much higher
   needs the log in its own paged store.
2. **Say so.** A device that starts with no saved history on an account that has
   other devices shows a banner: older messages are not here.
3. **Device to device transfer.** With the person at both devices, the old
   device sends its readable messages to the new one.
   - The devices agree a key with ECDH (P-256) and encrypt with AES-GCM
     (key from HKDF), through the server as a relay.
   - The new device commits to its public key (a hash) before it sees the old
     device's key and reveals it afterwards. A server in the middle cannot
     choose keys that give matching codes, so comparing a six digit check code
     on both screens catches interference. The old device sends nothing until
     the person confirms the codes match.
   - Only readable messages move. MLS group state is never copied, since that
     would clone the old device's keys.
   - The server holds public keys, a hash and the encrypted history in
     `device_transfers` for 15 minutes at most, and deletes the row when the new
     device has fetched it. Capped at about 1 MB of ciphertext (gzip first); if
     the history is bigger, the oldest messages are left out.

Not built: an encrypted backup with a recovery key. It needs outside
cryptographic review first. Also stated trade-offs: "clear history on this
device" and per-conversation disappearing messages mean history can be gone on
purpose, and a device that is lost and never moved across takes its history with
it.

## Consequences

- No server-side copy of anyone's messages, which matches the privacy promises.
- A person with one device and no backup loses history if that device is lost.
- The old device has to be online and open (it checks every ~20 seconds) while
  the new one asks.
- Requests cost one indexed read per signed-in device every ~20 seconds, only on
  accounts with more than one device.
