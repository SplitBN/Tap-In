# Tap In backend

Cloudflare Worker + D1 (free tier). Holds the durable copy of each user's data (local-first sync) and sends push reminders.

- `src/index.ts`: auth (invite → device token + recovery key, pairing codes), `/sync/push`, `/sync/pull`, push subscription routes
- `src/reminders.ts`: cron every minute → supplement and weigh-in reminders via Web Push (RFC 8291/8292)
- `schema.sql`: D1 schema. Records are stored as JSON per user/table/id, so app features never need a server migration.

## One-time setup (≈10 minutes)

```bash
cd server
npm install
npx wrangler login                       # opens the browser: sign in / sign up to Cloudflare (free)
npx wrangler d1 create tap-in            # copy the database_id it prints into wrangler.toml
npm run db:init                          # create the tables in the remote D1
node scripts/vapid.mjs                   # prints a VAPID key pair for push
npx wrangler secret put VAPID_PUBLIC_KEY   # paste the public key
npx wrangler secret put VAPID_PRIVATE_KEY  # paste the private key
npx wrangler secret put BOOTSTRAP_INVITE   # any long random string: your own first sign-up code
npm run deploy                           # prints https://tap-in.<your-subdomain>.workers.dev
```

Then set `DEFAULT_API` in `src/lib/sync.ts` (app) to that URL, push, and in the app: Settings → Back up & sync → New account → your bootstrap invite.

Secrets (`VAPID_PRIVATE_KEY`, `BOOTSTRAP_INVITE`) live only in Cloudflare (`wrangler secret`) and in a local `.dev.vars` for `wrangler dev` — never in the repo (the repo is public).

## MCP: connect an outside AI (Claude, Claude Duet, your own assistant)

`src/mcp/` turns the server into a remote MCP server at `https://<worker>/mcp`, so any MCP client can use Tap In without the app open. Rule of the app: everything the user can see or do, the agent can too. Changes apply at once (no approval cards); the in-app agent's never-allowed commands (backup export/import, wipes, agent permissions) stay blocked.

- **Sign-in**: OAuth 2.1 with dynamic client registration and PKCE (`/.well-known/oauth-*`, `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`). The consent page asks for a pairing code from the app (Settings → Connect an AI app → Get a code). Access tokens last an hour; refresh tokens 60 days and rotate. Settings → Connect an AI app lists connections and disconnects them (`/mcp/connections`).
- **Tools**: `tap_in_guide` (rules, core command schemas, full command list, settings, Tap In's notes about the user, local time), `describe_commands`, `run_query` (read), `run_actions` (change, with `$0.id` references between actions). Same command layer as the in-app agent (`src/lib/agent/commands.ts`).
- **How it runs**: one `UserData` Durable Object per user keeps an in-memory copy of their database (fake-indexeddb + the app's own Dexie schema and commands), filled from `records`, refreshed before every call and written back after it, just like another synced device. Commands run in the user's time zone (picked up from the browser on the consent page; `src/mcp/prelude.ts`). A cold copy of two years of data loads in ~2 s; calls take 0.02–1.5 s.
- **Deploy** (once, after pulling this): `npm install && npm run db:init && npm run deploy` (adds the OAuth tables and the `UserData` Durable Object). The app's root `npm install` must have run too: the Worker bundles `../src`.
- **Tests**: `npm run test:tz` (time zone shim) and, against `wrangler dev` on a fresh local database, `npm run test:mcp` (OAuth + MCP end to end).

## Local development

```bash
npm run db:init:local
printf 'BOOTSTRAP_INVITE="DEV-INVITE-123"\n' > .dev.vars
npx wrangler dev --port 8787             # app: Settings → Server: http://localhost:8787
```

## Security notes

- No passwords: device tokens (256-bit), recovery keys (192-bit) and pairing codes (50-bit, 10-minute, single use) are random, so a fast SHA-256 is enough and fits the free tier's CPU budget. Only hashes are stored.
- Sign-up requires an invite; each invite works once.
- CORS allows only `ALLOWED_ORIGINS`.
- Sync is last-write-wins per record using the client's `updatedAt`. Retries are idempotent.
