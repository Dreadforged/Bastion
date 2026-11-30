# Bastion

Bastion is an open source, privacy-first chat and community platform by
Dreadforged Studios. You can run it yourself, for your friends, your club or
your community. Messages are end-to-end encrypted with MLS: the server only
relays ciphertext and cannot read your direct messages or encrypted channels.

> Status: pre-alpha. Accounts, servers, text, moderation, encrypted DMs and
> channels, voice, files, and a web client are written and tested in isolation.
> It has not been run in front of real users, and the encryption code has not
> had its outside review yet. Do not rely on it for anything private.

## Where to start

| I want to... | Read this |
| --- | --- |
| Try Bastion on my own computer, no technical background needed | [docs/getting-started.md](docs/getting-started.md) |
| Run Bastion for other people on the internet | [docs/self-hosting.md](docs/self-hosting.md) |
| Help build it | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Report a security problem | [SECURITY.md](SECURITY.md) |
| Understand how it is protected | [docs/threat-model.md](docs/threat-model.md) |

## What is in this repository

```
workers/
  api/        Worker entry: HTTP routes, WebSocket upgrades, wrangler.toml
  durable/    Durable Objects: UserSession, Server, Conversation (WebSocket Hibernation)
  shared/     Types, zod schemas, ULIDs and the permissions bitmask (client + server)
crates/
  crypto/     bastion-crypto: Rust encryption core (OpenMLS, compiled to WASM)
apps/
  web/        React + TypeScript + Vite client
  desktop/    Tauri shell around the web client. Stub.
ops/
  livekit/    Script for setting up a voice server
docs/
  getting-started.md   Run it on your own computer, step by step
  self-hosting.md      Run it for other people
  local-testing.md     What to click and check once it is running
  threat-model.md
  adr/                 Architecture decision records
```

## Stack

- Server: TypeScript on Cloudflare Workers, Durable Objects for realtime state.
- Storage: D1 for accounts, R2 for files.
- Validation: zod schemas shared by client and server.
- Encryption: Rust (OpenMLS) compiled to WASM.
- Voice: self-hosted LiveKit media servers (end-to-end encrypted frames).

## Quick start for developers

You need Node 20 or newer, a stable Rust toolchain and `wasm-pack`.
[docs/getting-started.md](docs/getting-started.md) explains each one.

```bash
npm install
npm run build:wasm -w @bastion/web    # builds the encryption code; chat will not load without it
(cd workers/api && npx wrangler d1 migrations apply DB --local)   # creates the local database
npm run dev:api   # wrangler dev on the API worker (leave running)
npm run dev:web   # Vite dev server on http://localhost:5173 (second window)
```

Checks:

```bash
npm run typecheck
npm test
cargo test --workspace
```

## License

[AGPL-3.0](LICENSE).
