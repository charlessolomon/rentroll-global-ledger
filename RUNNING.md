# Running Rentroll locally

Two processes. Start the API first — the frontend calls it on every screen.

## Prerequisites

- **Node 22+** and **bun** (`npm install -g bun`)
- Both `.env` files, already present and gitignored:
  - `server/.env` — database URL, Supabase keys
  - `.env` — `VITE_` variables for the browser

## 1. Backend — port 3001

```bash
cd server
npm install          # first time only
npm run dev
```

Confirm it is up:

```bash
curl http://localhost:3001/health/live     # {"status":"ok",...}
curl http://localhost:3001/health/ready    # also checks the database
```

`/health/live` deliberately touches nothing, so a database blip cannot cause a
restart loop. `/health/ready` is the one that proves the database is reachable.

## 2. Frontend — port 8080

```bash
bun install          # first time only
bun run dev
```

Open **http://localhost:8080**. First boot takes ~45s while Vite optimises
dependencies; later starts are seconds.

> **Port 8080, not 3000 or 5173.** This project's Vite preset sets it. If you
> change it, add the new origin to `CORS_ALLOWED_ORIGINS` in `server/.env` or
> every API call fails as a CORS error with a perfectly healthy API behind it.

## Signing in

Real Supabase accounts against the live project — the full auth path, not a
bypass. Password for all of them:

```
RentrollDemo!2026
```

| Email | Role | What it demonstrates |
|---|---|---|
| `adaeze@ashgroveestates.ng` | Admin | Everything; also a member of a second organisation, so the organisation switcher is live |
| `segun@ashgroveestates.ng` | Agent, **scoped** | Sees only 2 of 4 properties everywhere — lists, arrears totals, dashboard counts |
| `marissa@ashgroveestates.com` | Finance | Can void payments and send statements; cannot edit properties |
| `tolu.adebayo@example.com` | Owner | US-based owner of a Lagos property — the core customer |
| `chika.umeh@example.com` | Tenant | Sees only their own tenancy |

Signing in as **Segun** is the quickest way to see access control working: the
same screens show strictly less, and the arrears total drops from
`NGN 3,900,000 + USD 4,600` to `NGN 3,900,000` because the US properties are
outside his scope.

## Resetting the demo data

```bash
cd server && npm run seed
```

Idempotent — it replaces the demo rows rather than duplicating them, and ends
with a ledger consistency check that fails loudly if allocations and charge
balances disagree.

> Use `npm run seed`, not `psql -f supabase/seed.sql`. psql ships with a full
> Postgres install that nothing else here needs, so it is usually absent; the
> script uses the `pg` client the API already depends on. The file is sent as
> one statement inside its own transaction, so a failure leaves nothing behind.

**The organisations and users are upserted, not deleted.** They cannot be
deleted: `audit_entries.organisation_id` is `ON DELETE RESTRICT` and
`audit_entries` is append-only, so once a demo organisation has been written to,
deleting it is restricted by its audit rows and deleting those rows is rejected
by the trigger. That is the audit trail working as designed, so the seed bends
around it. Each reseed therefore leaves the audit trail intact and growing,
which is the honest record.

## AI features

Every AI feature in this product runs on the `ai` Supabase Edge Function. The
API service holds no model credential and contains no model client — the only
code that reaches Anthropic is `supabase/functions/ai/index.ts`.

That is deliberate. The API container is redeployed on every push and its
environment is readable by anything that can see the service config; keeping the
key in Supabase's secret store means the API can be compromised without the
model credential going with it, and there is exactly one place to rotate.

The call path is:

```
browser -> API (gathers facts from SQL, checks permission)
        -> Edge Function (holds the key, re-checks membership + toggle)
        -> Claude
```

Facts are gathered by the API, in SQL, in `numeric`. The Edge Function receives
figures and is told not to do arithmetic — which is what makes the number in a
draft the number in the ledger.

### Configuring it

```bash
supabase secrets set ANTHROPIC_API_KEY=sk-ant-... --project-ref <ref>
supabase functions deploy ai --project-ref <ref>
```

Without the secret the function returns 503 with an explanatory message rather
than failing opaquely. Deployment can also be done over the Management API,
which accepts newer `sbp_v0_` tokens that the CLI currently rejects:

```bash
curl -X POST -H "Authorization: Bearer $SUPABASE_PAT" \
  "https://api.supabase.com/v1/projects/<ref>/functions/deploy?slug=ai" \
  -F 'metadata={"entrypoint_path":"index.ts","name":"ai","verify_jwt":true}' \
  -F "file=@supabase/functions/ai/index.ts;type=application/typescript" \
  -F "file=@supabase/functions/ai/prompts.ts;type=application/typescript"
```

## Tests

```bash
cd server && npm test      # 201 RLS / ledger / audit / access / payments / identity / config tests
cd server && npm run smoke # 139 end-to-end checks against a RUNNING API
npm test                   # (repo root) 25 rent-timeline and CSV tests
```

`npm test` covers all four access-control layers, the ledger invariants and
audit immutability, straight against the database — because the bug that made
them necessary (a `FOR ALL` policy silently granting SELECT) is invisible to a
mock.

`npm run smoke` needs the API up (`npm run dev`) and goes in through the front
door: it signs in through GoTrue with the demo passwords and calls the HTTP API
the browser calls, so JWKS verification, the auth plugin, RLS, permissions and
the response schemas are all exercised together. The assertions that matter are
the access ones — Adaeze and Segun hit identical URLs and must get different row
counts.

## Database changes

Never edit an applied migration. Add a new file, then:

```bash
cd server
npm run verify:migrations     # runs PENDING migrations in a transaction, ROLLS BACK
```

That executes every statement against the real database and reverts, so broken
SQL fails on a throwaway transaction rather than half-applying to your schema.

> **One case it structurally cannot validate: a new enum value used by a later
> migration.** Postgres refuses to use an enum value in the transaction that
> added it, and `verify:migrations` runs every pending migration in ONE
> transaction — so a pair like "0017 adds `message.view`, 0018 uses it" always
> fails there with `unsafe use of new value`. That is not a broken migration.
> Apply such a pair as two separate transactions, one file each, which is what
> the real migration runner does anyway:
>
> ```bash
> node --env-file=.env scripts/seed.mjs ../supabase/migrations/<file>.sql
> ```
>
> **Not `npm run seed <file>`.** That script already hardcodes
> `../supabase/seed.sql`, so npm appends your path as a second argument that
> `seed.mjs` never reads — it silently re-runs the whole demo seed instead of
> your migration, and reports success.

Once it passes:

```bash
supabase db push --db-url "<DATABASE_URL from server/.env>"
```

> **`verify:migrations` passing is not the same as applied.** It replays pending
> files and rolls them back. Check what the database actually holds with the
> "Nothing pending" line it prints — if it lists files instead, they are still
> unapplied. On 2026-09-17, `0026_written_off_outstanding` had been verified,
> committed and never applied, so written-off charges were still being counted
> as outstanding in every arrears total.
>
> If you apply a file by hand with `seed.mjs`, record it in
> `supabase_migrations.schema_migrations` **only after** the apply succeeds.
> `seed.mjs` prints the failing SQL and exits non-zero on error; chaining the
> record step with `&&` after a command piped through `tail` hides that exit
> code and records a migration that never ran.

## Building the frontend

Two targets. The default is unchanged and is what Lovable builds.

```bash
npm run build          # server-rendered, packaged by nitro -> .output/
npm run build:static   # single-page app, plain files        -> dist/client/
```

`build:static` is for Apache or any other host that runs no Node process. It
turns on TanStack Start's SPA mode and turns **nitro off**, and both halves are
required. With nitro left on, the prerenderer imports `dist/server/server.js`
while nitro writes `.output/server/index.mjs`; prerendering then fails and **the
build still exits 0** having emitted every asset and no `index.html` at all —
so the mistake shows up as a site where every URL 404s, not as a failed build.
`nitro: { preset: "static" }` is not the fix either; it builds an SSR
environment whose entry is the prerendered HTML and dies with "input should not
be an html file when building for SSR".

**`VITE_API_URL` is compiled in, not read at runtime.** Build with the API's
real address or the deployed app calls localhost:

```bash
VITE_API_URL=https://<your-render-service>.onrender.com npm run build:static
```

Upload the **contents** of `dist/client/` to the document root. `.htaccess` is
kept in `public/`, so every build copies it out and it cannot be forgotten; it
rewrites unknown paths to `index.html` (without it, every route 404s on
refresh), caches hashed assets for a year while forcing `index.html` to
revalidate, and redirects to HTTPS via `X-Forwarded-Proto` — testing `HTTPS`
instead loops forever behind a proxy that terminates TLS upstream.

The static build gives up server-rendered link previews: a crawler fetching
`/apply/<property>` gets the shell, so an application link pasted into WhatsApp
shows a generic card rather than the unit. Nothing else changes — the app calls
no TanStack server functions, so every byte of data already came from the API.

## Deploying the API

Use the Blueprint (Render -> New -> Blueprint), not a hand-made web service.
`render.yaml` declares **two** services and both are needed: the API and the
hourly `rentroll-notifications` cron. Created by hand you get the API only, and
the reminder ladder then schedules rows forever and never sends one — silently.

If you do create it by hand, the settings that matter are:

| Field | Value |
|---|---|
| Root Directory | `server` |
| Build Command | `npm ci --include=dev && npm run build` |
| Start Command | `npm start` |
| Health Check Path | `/health/live` |
| Region | Frankfurt (the database is in eu-west-2) |

**`--include=dev` is required, not defensive.** `NODE_ENV=production` is set on
the service and npm reads it, so a bare `npm ci` omits devDependencies — where
`typescript` and `@types/node` live. The build compiles TypeScript and needs
both.

The resulting failure does not name its cause. Without `@types/node`, tsc
reports `Cannot find name 'TextEncoder'` and `Cannot find module 'fastify' or
its corresponding type declarations` — for a dependency that *is* installed,
because it is fastify's declarations that cannot compile without Node's. It
reads as a broken dependency tree rather than a missing build flag.

**Never use `npm run dev` as the start command.** It is
`tsx watch --env-file=.env src/index.ts`: `.env` is gitignored so no such file
exists on Render, and Node exits with ENOENT when `--env-file` points at a
missing file — the service dies before it listens. `npm start` runs the
compiled `dist/index.js`.

## Checking a production configuration before deploying

```bash
cd server && node --env-file=.env scripts/check-production-env.mjs \
  --origin https://rostoncapital.com
```

Runs the real schema from `env.ts` with `NODE_ENV` forced to `production` and
reports exactly what the service would decide, without connecting to anything
and without printing any secret's value. Several rules apply only in production
— an email transport becomes mandatory, a wildcard CORS origin and a symmetric
JWT secret are rejected outright — so a `.env` that works locally can still fail
at boot on Render, where the feedback loop is a failed deploy.

## Before deploying

- `DATABASE_SSL_CA` must be set (Dashboard → Project Settings → Database → SSL
  Configuration). Production refuses to start without it rather than connecting
  unverified.
- Use the **session** pooler (port 5432), never the transaction pooler (6543).
  Each request issues `SET LOCAL ROLE`, and transaction pooling can hand the
  same backend to another client mid-flight.
- An email transport must be configured, along with `NOTIFICATION_EMAIL_FROM`:
  either `RESEND_API_KEY`, or `SMTP_HOST`/`SMTP_USER`/`SMTP_PASSWORD`.
  Production refuses to start without one, because the mock provider reports
  every message as delivered and sends nothing — which would make the
  notification record untrue. Prefer Resend: SMTP cannot tell you whether a
  message arrived, only that a relay accepted it.
- `SECRETS_ENCRYPTION_KEY` must be set if agencies are to collect rent online.
  Gateway credentials are encrypted before storage and there is no plaintext
  fallback, so without it the connection screen refuses to save anything.
- Apply the blueprint as a whole. `render.yaml` declares **two** services: the
  web API and the `rentroll-notifications` cron. Without the cron the reminder
  ladder is scheduled and never sent, and the queue grows silently.

## The notification worker

```bash
cd server
npm run job:notifications           # schedule, then drain
npm run job:notifications schedule  # queue only, send nothing
npm run job:notifications drain     # send what is queued
```

Runs hourly in production as a Render cron (`node dist/jobs/run.js`), and
deliberately not as a timer inside the API: two API instances behind a load
balancer would each fire it, and "why did that tenant get four reminders" is a
bad way to discover you have scaled horizontally.

Both halves are safe to repeat. Scheduling is idempotent against the table's
uniqueness constraint; draining claims each row with `for update skip locked`
before sending. A missed hour is caught up by the next run, not lost.

**WhatsApp needs an approved template.** A rent reminder is business-initiated,
and Meta refuses free-form business-initiated messages outside a 24-hour window
opened by the tenant's own reply (Twilio error 63016). Get a template approved,
then set `TWILIO_WHATSAPP_CONTENT_SID`. Approval takes days and is a business
process — no code change makes it unnecessary. SMS has no such restriction.
