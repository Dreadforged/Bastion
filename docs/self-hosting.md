# Self-hosting Bastion

This guide is for running your own Bastion for other people. If you only want
to try it on your own computer, use [getting-started.md](getting-started.md)
instead.

> **Honest status.** Bastion is pre-alpha. The pieces below are written and
> tested separately, but the full steps in this guide have not been run
> end to end on a fresh account. Expect to hit rough edges, and do not host
> anything people depend on yet. If a step is wrong, please open an issue.

You will be comfortable with this guide if you can follow a recipe with
terminal commands and are willing to create a few accounts. You do not need to
write code.

## What you are setting up

Bastion has two halves.

- **The server** runs on Cloudflare's developer platform: a Worker for the web
  API, Durable Objects for live chat, a D1 database for accounts, and R2 for
  uploaded files. See [ADR 0001](adr/0001-cloudflare-workers-and-durable-objects.md)
  for why.
- **The web app** is a set of static files you publish (for example on Cloudflare
  Pages) that people open in their browser.

Optional extras:

- **Voice and screen share** need your own LiveKit server.
- **Sign-in email** needs an email sending service (the code supports Resend).
- **File uploads** need an R2 bucket and a few extra settings.

You can start with just the server and the web app and add the extras later.

## What you need

- A Cloudflare account. Check Cloudflare's current pricing page for which
  features (Durable Objects, D1, R2) your plan includes and what they cost.
- A domain name you control, so people have an address to visit. Passkeys (the
  sign-in method) are tied to this domain and will not work on a throwaway
  address you change later.
- Everything from [getting-started.md](getting-started.md), step 1.
- For voice: a small server to rent, plus a domain name for it.
- For email: an account with an email sending service and a domain you can add
  DNS records to.

## Step 1. Get the code and log in to Cloudflare

Follow steps 1 to 3 of [getting-started.md](getting-started.md) to install the
tools and run the one-time setup. Then log in to Cloudflare from the terminal:

```
cd workers/api
npx wrangler login
```

A browser window opens so you can approve it.

## Step 2. Create the database and file bucket

```
npx wrangler d1 create bastion
npx wrangler r2 bucket create bastion-files
```

The first command prints a `database_id`. Copy it.

## Step 3. Fill in `workers/api/wrangler.toml`

Open `workers/api/wrangler.toml` in a text editor. The top section is for
running on your own computer; leave it alone. The `[env.production]` section is
the one for the internet. (The `[env.staging]` section is the same thing, for a
practice copy, and you can ignore or delete it.)

In the production section:

- Replace the all-zero `database_id` with the one you just copied, and set
  `database_name` to match.
- Set `bucket_name` to your R2 bucket's name.
- Under `[env.production.vars]`, add your own values:

```toml
[env.production.vars]
ENVIRONMENT = "production"
RP_ID = "chat.example.org"          # your domain, no https://
RP_NAME = "My Community Chat"       # the name shown in the passkey prompt
APP_ORIGIN = "https://chat.example.org"   # the address of the web app
```

## Step 4. Create the tables

```
npx wrangler d1 migrations apply DB --env production --remote
```

## Step 5. Publish the server

From the Bastion folder:

```
npm run deploy:production -w @bastion/api
```

Wrangler prints the address of your Worker. To use your own domain, add it
under the Worker's settings in the Cloudflare dashboard.

## Step 6. Publish the web app

Build it (the encryption code must be built first, which step 3 of
getting-started already did):

```
npm run build -w @bastion/web
```

If your API lives on a different address from the web app, set `VITE_API_URL`
to the API's address before building. Then publish the `apps/web/dist` folder,
for example:

```
cd apps/web
npx wrangler pages project create my-bastion-web
npx wrangler pages deploy dist --project-name my-bastion-web
```

The build also writes a strict security-header file. It reads these optional
settings from the environment at build time. Set the ones you use before
running the build:

| Setting | When you need it |
| --- | --- |
| `WEB_API_ORIGIN` | The API is on a different domain from the web app |
| `WEB_FILES_ORIGIN` | You turned on file uploads (the same value as `FILES_ORIGIN` below) |
| `WEB_UPLOAD_ORIGIN` | You turned on file uploads (the R2 upload address) |
| `WEB_LIVEKIT_URL` | You turned on voice |

## Optional: sign-in email

Without email, people cannot get sign-up and add-device links. Set these on
the production Worker:

| Setting | Type | What it is |
| --- | --- | --- |
| `EMAIL_FROM` | Variable (in `wrangler.toml`) | The sender address, on a domain your email service has verified |
| `EMAIL_API_KEY` | Secret | Your email service API key, ideally restricted to sending |

Secrets are never written in files. Set one like this and paste the value when
asked:

```
npx wrangler secret put EMAIL_API_KEY --env production
```

## Optional: file uploads

| Setting | Type | What it is |
| --- | --- | --- |
| `FILES_ORIGIN` | Variable | The address files are served from. Must be a **different domain** from the app and the API |
| `R2_ACCOUNT_ID` | Variable | Your Cloudflare account id |
| `R2_BUCKET_NAME` | Variable | Your bucket name |
| `R2_ACCESS_KEY_ID` | Secret | R2 API key (create under R2 in the dashboard) |
| `R2_SECRET_ACCESS_KEY` | Secret | The matching secret |
| `FILE_URL_SECRET` | Secret | A long random string you make up. It signs download links |
| `SCANNER` | Variable | Public images are only accepted if an abuse scanner is set: `hashlist`, `http`, or both. Unset keeps public uploads off |
| `SCANNER_URL`, `SCANNER_TOKEN` | Variable, Secret | For the `http` scanner. The URL must be https |

Encrypted files (in DMs and encrypted channels) are scrambled on the sender's
device before upload, so the server only ever holds data it cannot read.

If you allow people to upload public images, you are responsible for what they
upload. Get legal advice for where you operate, including any duty to report
illegal content, before you open it to the public.

## Optional: voice and screen share

Voice runs on your own [LiveKit](https://livekit.io) server.
[livekit-hardening.md](ops/livekit-hardening.md) explains how to set one up
safely, and `ops/livekit/setup.sh` automates it on a fresh Ubuntu server.
[livekit-local.md](ops/livekit-local.md) shows how to try voice on your own
computer first. Then set:

| Setting | Type | What it is |
| --- | --- | --- |
| `LIVEKIT_URL` | Variable | The `wss://` address of your LiveKit server |
| `LIVEKIT_API_KEY` | Secret | LiveKit API key |
| `LIVEKIT_API_SECRET` | Secret | LiveKit API secret |

## Optional: admin (staff) page

Bastion has an admin page at `/staff` for moderators and server owners. It is
off unless you protect it with Cloudflare Access and set
`STAFF_ACCESS_TEAM_DOMAIN` and `STAFF_ACCESS_AUDIENCE`. `STAFF_EMAILS` adds an
optional list of allowed emails. Leave all three unset and the page answers
"not found".

## Keeping it safe

- Never put secrets in `wrangler.toml` or commit them. Use `wrangler secret put`.
- Back up your D1 database on a schedule (`wrangler d1 export`). Durable Objects
  have built-in point-in-time recovery but no export, so if your Cloudflare
  account is lost, so is chat history. Message contents are end-to-end
  encrypted anyway.
- Keep your copy updated. Read [SECURITY.md](../SECURITY.md) for how to report
  problems, and [threat-model.md](threat-model.md) for what Bastion does and does
  not protect against.
- The **local test accounts** picker is only for your own computer. It is
  compiled out of the production build and must never be turned on for the
  internet.
