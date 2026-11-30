# 0008. Device state vault: AES-GCM in IndexedDB with a non-extractable key

- Status: accepted (written after the code, to record choices already built)
- Date: 2026-11-21

## Context

With MLS (ADR 0007) the group secrets and the readable message history exist
only on the device. If the browser forgets them, the person loses their
history and their place in every encrypted group. They must survive reloads
and, on a private device, sign-out. They also must not sit on disk in the
clear, and must never be silently overwritten by a blank state.

## Decision

- **What is stored.** One blob per device: the MLS state (signing key,
  identity, group state) plus the readable message log, sent payloads and sync
  cursors, in a versioned bundle.
- **Where.** IndexedDB database `bastion-e2ee`, in `apps/web/src/lib/vault.ts`.
  Never localStorage, never plain text.
- **How.** AES-GCM with a fresh random 12-byte IV per save and the device id as
  associated data. The key is a 256-bit AES `CryptoKey` created as
  non-extractable and kept in the same database, so page code can use it but
  cannot read its bytes.
- **When saved.** Before each send and after each epoch change or receive, so a
  crash cannot reuse a message key.
- **When erased.** Only on an explicit "sign out and erase", account deletion,
  or sign-out on a device marked shared. Plain sign-out, an expired session or
  a forced sign-out never erases. A device marked private keeps its vault and
  reopens it when the same account signs in with the same passkey.
- **Never overwrite what failed to load.** If loading fails, the app starts
  nothing and writes nothing. "Start fresh" first copies the old record and its
  key to a backup slot. Queued saves are flushed before an erase so a late save
  cannot bring erased state back.
- **Eviction.** The app asks the browser for persistent storage, knowing the
  browser may refuse.
- **Caps.** 1,000 readable messages per conversation and 5,000 sent payloads,
  which also limits what a thief of the vault gets.

## Consequences

- **It protects the file, not the origin.** The key sits beside the data, so
  anyone with a copied profile that includes the key object may read it
  (browser behaviour for non-extractable keys differs), and any script running
  in our origin can ask the browser to decrypt. A tight Content-Security-Policy
  and dependency control matter more than the encryption itself. The comment at
  the top of `vault.ts` says a copied profile is "useless without the key";
  that is stronger than we can promise and should be softened.
- Wrapping the key with something the person supplies (passkey PRF extension or
  a passphrase) would fix the copied-profile case. Not built, not decided.
- Private versus shared device is one flag in localStorage that a person can
  get wrong. A wrong choice on a shared computer leaves history behind.
- History is per browser profile. Clearing site data, an evicted store or a new
  device loses it. Moving it to a new device is ADR 0006.
- A revoked device keeps its vault on disk. It cannot sign in so the app will
  not open it, and it is removed from the groups, but it keeps what it already
  had.
- Starting fresh under the same device id will probably be refused by the
  server's pinned-key check, so it likely needs a new device registration.
  Unverified.
