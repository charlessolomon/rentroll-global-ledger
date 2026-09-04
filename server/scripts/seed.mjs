/**
 * Applies a SQL file to the database.
 *
 *   node --env-file=.env scripts/seed.mjs ../supabase/seed.sql
 *
 * RUNNING.md documents `psql -f supabase/seed.sql`, which is the right tool
 * when it is installed. It frequently is not — psql ships with a full Postgres
 * install, and nothing else in this project needs one — so the documented reset
 * path is unrunnable on a machine that only has Node. This script closes that
 * gap using the `pg` client the API already depends on.
 *
 * The file is sent as ONE query. node-postgres runs a multi-statement string in
 * an implicit transaction, and seed.sql opens its own `begin`/`commit` around
 * the whole dataset, so a failure part-way through leaves nothing behind — the
 * same all-or-nothing behaviour psql gives with ON_ERROR_STOP.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";

const file = process.argv[2];
const url = process.env.DATABASE_URL;

if (!file) {
  console.error("usage: node --env-file=.env scripts/seed.mjs <file.sql>");
  process.exit(2);
}
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}

const path = resolve(process.cwd(), file);
const sql = readFileSync(path, "utf8");

// Same reasoning as verify-migrations.mjs: pg 8.14+ reads sslmode=require in
// the URL as verify-full, which overrides the explicit ssl option below.
const connectionString = url.replace(/[?&]sslmode=[^&]*/g, "");

const client = new pg.Client({
  connectionString,
  ssl: { rejectUnauthorized: false },
  // The seed inserts a few hundred rows and ends with a consistency check.
  statement_timeout: 180_000,
});

try {
  await client.connect();
  const started = Date.now();
  await client.query(sql);
  console.log(`applied ${path} (${Date.now() - started}ms)`);
} catch (error) {
  console.error(`\n--- ${path} ---`);
  console.error(`${error.severity ?? "ERROR"}: ${error.message}`);
  if (error.detail) console.error(`DETAIL: ${error.detail}`);
  if (error.hint) console.error(`HINT: ${error.hint}`);
  if (error.where) console.error(`WHERE: ${error.where}`);
  if (error.position) {
    const upto = sql.slice(0, Number(error.position));
    const line = upto.split("\n").length;
    console.error(`AT: line ${line}`);
    console.error(
      sql
        .split("\n")
        .slice(Math.max(0, line - 4), line + 2)
        .join("\n"),
    );
  }
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
