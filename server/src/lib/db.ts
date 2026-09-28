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

/**
 * TLS to Postgres.
 *
 * Two things make this trickier than it looks:
 *
 *   - pg 8.14+ treats `sslmode=require` in the URL as `verify-full`, and that
 *     wins over any ssl object passed here. The mode is stripped from the
 *     string so the explicit configuration below is what actually applies.
 *
 *   - Supabase's pooler presents a chain Node's bundled CAs do not verify, so
 *     strict verification fails with "self-signed certificate in certificate
 *     chain" unless the project's CA is supplied. Download it from
 *     Dashboard -> Project Settings -> Database -> SSL Configuration and put
 *     the PEM in DATABASE_SSL_CA.
 *
 * The fallback is deliberately asymmetric: development may proceed unverified
 * with a warning, production may not. Silently accepting an unverified
 * certificate in production would leave every query open to interception while
 * looking encrypted.
 */
function sslOptions(): pg.ClientConfig["ssl"] {
  if (env.DATABASE_SSL_CA) {
    return { ca: env.DATABASE_SSL_CA, rejectUnauthorized: true };
  }
  if (env.isProduction) {
    // No CA supplied: verify against the system store and fail loudly if the
    // chain is untrusted, rather than downgrading.
    return { rejectUnauthorized: true };
  }
  return { rejectUnauthorized: false };
}

if (!env.DATABASE_SSL_CA && !env.isProduction) {
  console.warn(
    "[db] TLS certificate verification is DISABLED (development only). " +
      "Set DATABASE_SSL_CA to the project's CA certificate to verify the chain.",
  );
}

export const pool = new pg.Pool({
  // See sslOptions: the URL's sslmode would otherwise override the ssl object.
  connectionString: env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ""),
  max: env.DATABASE_POOL_MAX,
  idleTimeoutMillis: 30_000,
  // 10s is too tight for a pooler on another continent. The TCP handshake,
  // TLS negotiation and Supavisor's own upstream connect are all in this
  // budget, and a transient blip should not present as a hard failure.
  connectionTimeoutMillis: 30_000,
  query_timeout: env.DATABASE_STATEMENT_TIMEOUT_MS + 5_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  allowExitOnIdle: false,
  application_name: "rentroll-api",
  ssl: sslOptions(),
});

pool.on("error", (error) => {
  // An idle client failing is not tied to any request; without this handler
  // node treats it as an unhandled 'error' event and exits the process.
  console.error({ err: error }, "idle postgres client error");
});

export type Queryable = Pick<pg.PoolClient, "query">;

/**
 * Checks a client out of the pool WITH an error listener attached.
 *
 * THE BUG THIS EXISTS TO PREVENT — observed, not theoretical. `pool.on("error")`
 * above covers clients sitting IDLE in the pool. node-postgres removes that
 * listener the moment a client is checked out, so from `pool.connect()` until
 * `release()` the client has no error handler at all.
 *
 * If the socket then drops — a pooler recycling a connection, a network blip,
 * Supabase closing an idle backend — the Client emits `error` with nothing
 * listening. Node treats an unhandled `error` event as an uncaught exception,
 * and the process exits. A transient database hiccup therefore took down the
 * entire API, mid-request, for every user at once:
 *
 *   FATAL: uncaught exception — Connection terminated unexpectedly
 *   shutting down {"signal":"uncaughtException"}
 *
 * Attaching a listener for the duration of the checkout downgrades that from a
 * process kill to what it should always have been: the in-flight query
 * rejecting, this one request failing, and the pool discarding the bad client.
 *
 * The listener deliberately does almost nothing. Whatever query was awaiting on
 * this client rejects with the same error and is translated normally by the
 * caller; this handler exists so the event has somewhere to go.
 */
async function checkout(): Promise<pg.PoolClient> {
  const client = await pool.connect();

  client.on("error", (error) => {
    // Logged, not rethrown. Rethrowing here would put the exception back on the
    // event loop with no request to attribute it to, which is the crash again.
    console.error({ err: error }, "postgres client error while checked out");
  });

  return client;
}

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
  const settings: Array<[string, string]> = [
    ["rentroll.request_id", context.requestId ?? ""],
    ["rentroll.ip_address", context.ipAddress ?? ""],
    ["rentroll.user_agent", truncate(context.userAgent, 400) ?? ""],
    ["rentroll.organisation_id", context.organisationId ?? ""],
    ["rentroll.actor_user_id", context.userId ?? ""],
    context.userId
      ? ["request.jwt.claims", JSON.stringify({ sub: context.userId, role: "authenticated" })]
      : ["rentroll.actor_kind", "public"],
  ];

  /**
   * ONE ROUND TRIP, NOT SIX.
   *
   * These used to be issued one statement at a time. Each was its own round
   * trip, and on a pooler in another region the round trip — not the query —
   * is the dominant cost of every request in the product:
   * scripts/measure-latency.mjs measured 762ms of context setup against 195ms
   * for the same six settings batched.
   *
   * set_config is an ordinary function, so a select can call it once per
   * setting and the whole thing costs one exchange. The settings are
   * independent, so the order the planner evaluates them in does not matter.
   */
  const params: string[] = [];
  const calls = settings.map(([key, value], index) => {
    params.push(key, value);
    return `set_config($${index * 2 + 1}, $${index * 2 + 2}, true)`;
  });

  await client.query(`select ${calls.join(", ")}`, params);
}

/**
 * Opens the transaction and applies its guard rails in a single exchange.
 *
 * These carry no parameters, so they go as one simple query rather than four
 * extended-protocol ones. `set local` is scoped to the transaction `begin`
 * just opened, which is why they belong together.
 *
 * The lock timeout exists so a read never waits behind a long write; failing
 * fast and retrying is better than holding a connection hostage.
 */
async function beginTransaction(client: Queryable, readOnly: boolean): Promise<void> {
  await client.query(
    `begin${readOnly ? " read only" : ""};
     set local statement_timeout = ${env.DATABASE_STATEMENT_TIMEOUT_MS};
     set local lock_timeout = 5000;
     set local idle_in_transaction_session_timeout = 30000;`,
  );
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
  const client = await checkout();
  let unusable = false;
  try {
    await beginTransaction(client, false);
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
      unusable = true;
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
      unusable = true;
    }
    // Ours comes off before the pool re-attaches its idle listener, or a
    // long-lived client accumulates one handler per checkout.
    client.removeAllListeners("error");
    client.release(unusable);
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

  const client = await checkout();
  let unusable = false;
  try {
    await beginTransaction(client, false);
    await applyContext(client, context);

    const result = await fn(client);

    await client.query("commit");
    return result;
  } catch (error) {
    try {
      await client.query("rollback");
    } catch {
      /* discarded below */
      unusable = true;
    }
    throw translatePgError(error);
  } finally {
    // Ours comes off before the pool re-attaches its idle listener, or a
    // long-lived client accumulates one handler per checkout.
    client.removeAllListeners("error");
    client.release(unusable);
  }
}

/** Read-only convenience over withUser. Marks the transaction read-only so a
 *  stray write in a query path fails loudly rather than committing. */
export async function readAsUser<T>(
  context: RequestContext,
  fn: (client: Queryable) => Promise<T>,
): Promise<T> {
  const client = await checkout();
  let unusable = false;
  try {
    await beginTransaction(client, true);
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
      unusable = true;
    }
    throw translatePgError(error);
  } finally {
    try {
      await client.query("reset role");
    } catch {
      /* discarded */
      unusable = true;
    }
    // Ours comes off before the pool re-attaches its idle listener, or a
    // long-lived client accumulates one handler per checkout.
    client.removeAllListeners("error");
    client.release(unusable);
  }
}

// --------------------------------------------------------------- lifecycle

/**
 * Confirms the database is reachable and new enough, with bounded retries.
 *
 * Retrying matters on a container host. A single transient failure at boot —
 * a DNS blip, the pooler restarting, a deploy racing the database coming back —
 * would otherwise exit the process, and the platform would restart it into the
 * same blip, producing a crash loop out of a problem that resolves itself in
 * seconds.
 *
 * It is deliberately bounded: a genuinely wrong DATABASE_URL must still fail
 * fast and loudly rather than retry forever behind a healthy-looking container.
 */
export async function verifyConnection(attempts = 5): Promise<void> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const client = await checkout();
      try {
        const { rows } = await client.query<{ ok: boolean }>(
          "select (current_setting('server_version_num')::int >= 140000) as ok",
        );
        if (!rows[0]?.ok) {
          // A version mismatch is not transient; retrying cannot help.
          throw new Error("Postgres 14 or newer is required.");
        }
        return;
      } finally {
        client.removeAllListeners("error");
        client.release();
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Postgres 14")) throw error;
      lastError = error;
      if (attempt < attempts) {
        const backoffMs = Math.min(1000 * 2 ** (attempt - 1), 8000);
        console.warn(
          `[db] connection attempt ${attempt}/${attempts} failed, retrying in ${backoffMs}ms`,
        );
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }
  }

  throw lastError;
}

export async function closePool(): Promise<void> {
  await pool.end();
}
