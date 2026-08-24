/**
 * Records an already-applied migration in Supabase's own ledger.
 *
 * `scripts/seed.mjs` executes a SQL file but does not write to
 * `supabase_migrations.schema_migrations` — it was built for seed data, which
 * has no version. Applying a MIGRATION with it therefore leaves the schema
 * changed and the ledger unaware, so the next `verify:migrations` replays it as
 * pending and fails on "already exists".
 *
 * This closes that gap. Idempotent: re-running it changes nothing.
 */
import { readFileSync } from "node:fs";
import pg from "pg";

const [, , version, name, file] = process.argv;

if (!version || !name || !file) {
  console.error("usage: record-migration.mjs <version> <name> <path-to-sql>");
  process.exit(2);
}

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ""),
  ssl: { rejectUnauthorized: false },
});

await client.connect();

try {
  const sql = readFileSync(file, "utf8");

  await client.query(
    `insert into supabase_migrations.schema_migrations (version, name, statements)
     values ($1, $2, $3)
     on conflict (version) do nothing`,
    [version, name, [sql]],
  );

  const { rows } = await client.query(
    `select version, name from supabase_migrations.schema_migrations
     order by version desc limit 3`,
  );

  console.log("latest ledger entries:");
  for (const row of rows) console.log(`  ${row.version}  ${row.name}`);
} finally {
  await client.end();
}
