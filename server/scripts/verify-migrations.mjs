/**
 * Executes every migration inside ONE transaction and rolls it back.
 *
 * Postgres has transactional DDL, so this genuinely runs each CREATE TABLE,
 * exclusion constraint, trigger and policy — surfacing real errors — while
 * guaranteeing the database is untouched when it finishes. It is the only way
 * to validate migrations against the true target (same Postgres version, same
 * extensions, same auth schema) without risking a partial apply.
 *
 *   node verify-migrations.mjs <migrations-dir>
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const dir = process.argv[2];
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}

const all = readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

/**
 * Only PENDING migrations are replayed. Re-running an applied one fails on
 * "type already exists" — which says nothing about whether the new migration
 * is valid, and would train everyone to ignore this tool's output.
 *
 * The version is the leading timestamp, which is how the CLI records it.
 */
async function pendingOnly(client) {
  try {
    const { rows } = await client.query(
      "select version from supabase_migrations.schema_migrations",
    );
    const applied = new Set(rows.map((r) => r.version));
    return all.filter((f) => !applied.has(f.split("_")[0]));
  } catch {
    // No migration table yet: this is a fresh database, so everything pends.
    return all;
  }
}

// pg 8.14+ treats sslmode=require in the URL as verify-full, which overrides
// the ssl option below and rejects Supabase's chain. Strip it so the explicit
// object applies.
const connectionString = url.replace(/[?&]sslmode=[^&]*/g, "");

const client = new pg.Client({
  connectionString,
  // Supabase's pooler presents a certificate this client has no CA bundle for.
  // Acceptable here: this is a one-off verification run, not the API's
  // long-lived connection, which uses rejectUnauthorized in production.
  ssl: { rejectUnauthorized: false },
  statement_timeout: 120_000,
});

let failed = null;
let files = [];

try {
  await client.connect();
  const { rows } = await client.query("select version()");
  console.log(rows[0].version.split(",")[0]);

  files = await pendingOnly(client);
  if (files.length === 0) {
    console.log(`\nNothing pending — all ${all.length} migrations are already applied.`);
  } else {
    console.log(`\nVerifying ${files.length} PENDING migration(s) inside a transaction…\n`);
  }

  await client.query("begin");

  for (const file of files) {
    const sql = readFileSync(join(dir, file), "utf8");
    const started = Date.now();
    try {
      await client.query(sql);
      console.log(`  ok    ${file}  (${Date.now() - started}ms)`);
    } catch (error) {
      failed = { file, error };
      console.log(`  FAIL  ${file}`);
      break;
    }
  }
} catch (error) {
  failed = { file: "(connection)", error };
} finally {
  try {
    await client.query("rollback");
    console.log("\nrolled back — database unchanged");
  } catch {
    /* connection already gone */
  }
  await client.end().catch(() => {});
}

if (failed) {
  const e = failed.error;
  console.error(`\n--- ${failed.file} ---`);
  console.error(`${e.severity ?? "ERROR"}: ${e.message}`);
  if (e.detail) console.error(`DETAIL: ${e.detail}`);
  if (e.hint) console.error(`HINT: ${e.hint}`);
  if (e.where) console.error(`WHERE: ${e.where}`);
  if (e.position) {
    // Turn the byte offset into something a human can find in the file.
    const sql = readFileSync(join(dir, failed.file), "utf8");
    const upto = sql.slice(0, Number(e.position));
    const line = upto.split("\n").length;
    console.error(`AT: line ${line}`);
    console.error(
      sql
        .split("\n")
        .slice(Math.max(0, line - 4), line + 2)
        .join("\n"),
    );
  }
  process.exit(1);
}

console.log("\nALL MIGRATIONS VALID");
