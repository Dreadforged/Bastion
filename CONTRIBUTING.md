# Contributing to Bastion

Thanks for helping. Bastion is early, so the best contributions right now are
bug reports, fixes, tests and clearer docs.

## Set up

Follow [docs/getting-started.md](docs/getting-started.md) to install the tools
and run Bastion on your own computer. For development you will mostly use:

```
npm run dev:api     # the server, on http://127.0.0.1:8787
npm run dev:web     # the web app, on http://localhost:5173
npm run typecheck
npm test
cargo test --workspace
```

## Before you open a pull request

- Run `npm run typecheck`, `npm test` and `cargo test --workspace`, and make
  sure they pass.
- Keep a change focused on one thing. Small pull requests get reviewed faster.
- Add or update a test when you change behaviour.
- Write comments and docs in plain language. Say why, not only what.
- Do not commit secrets, keys, personal data or real account ids. Secrets are
  set with `wrangler secret put` and never live in files.

## Commit messages

Short and plain, one line, saying what changed. For example:
`fix the invite code check for expired invites`.

## Changes that need extra care

Changes to the encryption code (`crates/crypto`, `apps/web/src/lib/e2ee.ts`,
`apps/web/src/voice`), the permission check, sign-in and sessions get a closer
review. Please explain your reasoning in the pull request. Design decisions are
recorded in [docs/adr](docs/adr).

## Security problems

Do not open a public issue for a vulnerability. See [SECURITY.md](SECURITY.md).

## License

By contributing you agree your work is released under the project's
[AGPL-3.0](LICENSE) license.
