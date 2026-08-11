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

## Tests

```bash
cd server && npm test      # 18 RLS / ledger / audit tests, real database
cd server && npm run smoke # 39 end-to-end checks against a RUNNING API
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
Once it passes:

```bash
supabase db push --db-url "<DATABASE_URL from server/.env>"
```

## Before deploying

- `DATABASE_SSL_CA` must be set (Dashboard → Project Settings → Database → SSL
  Configuration). Production refuses to start without it rather than connecting
  unverified.
- Use the **session** pooler (port 5432), never the transaction pooler (6543).
  Each request issues `SET LOCAL ROLE`, and transaction pooling can hand the
  same backend to another client mid-flight.
