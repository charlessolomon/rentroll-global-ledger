import pg from "pg";
import { env } from "../env.js";
import { translatePgError } from "./errors.js";

/**
 * DATABASE ACCESS
 *
 * The service holds a connection whose login role can bypass RLS. It almost
 * never uses that power.
 *
 * Every request that acts on behalf of a person runs inside a transaction that
 * first DOWNGRADES the role to `authenticated` and declares the caller's
 * identity in `request.jwt.claims`. From that point `auth.uid()` resolves, the
 * role no longer holds BYPASSRLS, and every policy written in 0006 applies to
 * the API exactly as it applies to a browser talking to PostgREST directly.
 *
 * This is the difference between defence in depth and the appearance of it. A
 * service that connects as service_role and "checks permissions in TypeScript"
 * has one layer, and a single missing check exposes every tenant. Here a
 * missing check in TypeScript still meets a policy in Postgres.
 *
 * `withElevated` deliberately skips the downgrade. It exists for the handful of
 * operations that genuinely precede a membership — creating an organisation
 * during onboarding, and reading a public application form by slug. Its call
 * sites are individually justified and should stay countable on one hand.
 */

// --------------------------------------------------------------- type parsing

// DATE (1082) must stay a plain 'YYYY-MM-DD' string. Left to pg's default it
// becomes a JS Date at local midnight, and a rent due date of 2026-08-01 read
// in Lagos or Houston can render as the previous day. Every date in this
// domain is a calendar date, never an instant.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

// NUMERIC (1700) stays a string, which is pg's default and is correct here.
// Parsing it to a JS number would reintroduce binary floating point into the
// ledger — the exact thing numeric(20,4) exists to prevent. Money crosses this
// boundary as a decimal string and is only ever formatted, never summed, in
// JavaScript.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (value) => value);

// INT8 (20) likewise stays a string; audit_entries.id exceeds Number.MAX_SAFE_INTEGER
// long before the table does anything interesting.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => value);

// --------------------------------------------------------------- pool

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_MAX,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
  allowExitOnIdle: false,
  application_name: "rentroll-api",
  ...(env.isProduction ? { ssl: { rejectUnauthorized: true } } : {}),
});

pool.on("error", (error) => {
  // An idle client failing is not tied to any request; without this handler
  // node treats it as an unhandled 'error' event and exits the process.
  console.error({ err: error }, "idle postgres client error");
});

export type Queryable = Pick<pg.PoolClient, "query">;

// --------------------------------------------------------------- request context

export interface RequestContext {
  /** The authenticated person. Null only on public, unauthenticated routes. */
  userId: string | null;
  /**
   * The organisation this request declared it is operating in. Policies pin to
   * it, which is what stops two organisations being merged into one view.
   */
  organisationId?: string | null;
  requestId?: string | undefined;
  ipAddress?: string | undefined;
  userAgent?: string | undefined;
}

/**
 * Custom GUCs are set through set_config with a bound parameter rather than
 * interpolated into a SET statement. `SET x = '...'` takes a literal, not a
 * placeholder, so building it by hand would mean string concatenation into SQL
 * with values that originate in a request header.
 */
async function applyContext(client: Queryable, context: RequestContext): Promise<void> {
  const settings: Array<[string, string | null]> = [
    ["rentroll.request_id", context.requestId ?? null],
    ["rentroll.ip_address", context.ipAddress ?? null],
    ["rentroll.user_agent", truncate(context.userAgent, 400)],
    ["rentroll.organisation_id", context.organisationId ?? null],
    ["rentroll.actor_user_id", context.userId],
  ];

  for (const [key, value] of settings) {
    await client.query("select set_config($1, $2, true)", [key, value ?? ""]);
  }

  if (context.userId) {
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: context.userId, role: "authenticated" }),
    ]);
  } else {
    await client.query("select set_config('rentroll.actor_kind', 'public', true)");
  }

  await client.query(`set local statement_timeout = ${env.DATABASE_STATEMENT_TIMEOUT_MS}`);
  // Reads must never wait behind a long write; better to fail fast and retry.
  await client.query("set local lock_timeout = 5000");
  await client.query("set local idle_in_transaction_session_timeout = 30000");
}

function truncate(value: string | undefined, max: number): string | null {
  if (!value) return null;
  return value.length > max ? value.slice(0, max) : value;
}

// --------------------------------------------------------------- transactions

/**
 * Runs `fn` as the caller, with RLS in force.
 *
 * The order matters and is not arbitrary: the request context is set BEFORE
 * the role is downgraded, because `set_config` on a custom GUC is unrestricted
 * but the surrounding statements are clearer when the identity is already in
 * place when policies begin to evaluate.
 */
export async function withUser<T>(
  context: RequestContext,
  fn: (client: Queryable) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await applyContext(client, context);
    await client.query("set local role authenticated");

    const result = await fn(client);

    await client.query("commit");
    return result;
  } catch (error) {
    try {
      await client.query("rollback");
    } catch {
      // The connection is already unusable; the release below discards it.
    }
    throw translatePgError(error);
  } finally {
    // SET LOCAL unwinds at transaction end, but an aborted connection returned
    // to the pool with a role still applied would be a cross-request leak.
    // Resetting explicitly costs nothing and removes the possibility.
    try {
      await client.query("reset role");
    } catch {
      /* connection is being discarded anyway */
    }
    client.release();
  }
}

/**
 * Runs `fn` WITHOUT downgrading the role: RLS does not apply.
 *
 * Every call site must be justified in a comment. Legitimate uses are
 * operations that cannot be expressed as a member acting within an
 * organisation, because no membership exists yet or the caller is anonymous.
 */
export async function withElevated<T>(
  context: RequestContext,
  fn: (client: Queryable) => Promise<T>,
  reason: string,
): Promise<T> {
  if (!reason) {
    throw new Error("withElevated requires a written reason.");
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await applyContext(client, context);

    const result = await fn(client);

    await client.query("commit");
    return result;
  } catch (error) {
    try {
      await client.query("rollback");
    } catch {
      /* discarded below */
    }
    throw translatePgError(error);
  } finally {
    client.release();
  }
}

/** Read-only convenience over withUser. Marks the transaction read-only so a
 *  stray write in a query path fails loudly rather than committing. */
export async function readAsUser<T>(
  context: RequestContext,
  fn: (client: Queryable) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin read only");
    await applyContext(client, context);
    await client.query("set local role authenticated");

    const result = await fn(client);

    await client.query("commit");
    return result;
  } catch (error) {
    try {
      await client.query("rollback");
    } catch {
      /* discarded below */
    }
    throw translatePgError(error);
  } finally {
    try {
      await client.query("reset role");
    } catch {
      /* discarded */
    }
    client.release();
  }
}

// --------------------------------------------------------------- lifecycle

export async function verifyConnection(): Promise<void> {
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ ok: boolean }>(
      "select (current_setting('server_version_num')::int >= 140000) as ok",
    );
    if (!rows[0]?.ok) {
      throw new Error("Postgres 14 or newer is required.");
    }
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  await pool.end();
}
