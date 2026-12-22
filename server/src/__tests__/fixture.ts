import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll } from "vitest";

const SEED_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../../../supabase/seed.sql");

const TOP_LEVEL_TRANSACTION = /^\s*(begin|commit|rollback)\s*;\s*$/i;

let cached: string | null = null;

export function fixtureSql(): string {
  if (cached) return cached;

  const stripped = readFileSync(SEED_PATH, "utf8")
    .split("\n")
    .filter((line) => !TOP_LEVEL_TRANSACTION.test(line))
    .join("\n");

  if (/^\s*commit\s*;\s*$/im.test(stripped)) {
    throw new Error("A top-level commit survived stripping; refusing to seed inside a test.");
  }

  cached = stripped;
  return cached;
}

export async function seedFixture(client: pg.PoolClient): Promise<void> {
  await client.query("savepoint fixture_requires_transaction");
  await client.query("release savepoint fixture_requires_transaction");
  await client.query(fixtureSql());
}

export interface FixtureDatabase {
  inRollback<T>(run: (client: pg.PoolClient) => Promise<T>): Promise<T>;
}

export function fixtureDatabase(): FixtureDatabase {
  const pool = new pg.Pool({
    connectionString: (process.env["DATABASE_URL"] ?? "").replace(/[?&]sslmode=[^&]*/g, ""),
    ssl: { rejectUnauthorized: false },
    max: 1,
    connectionTimeoutMillis: 30_000,
  });

  let client: pg.PoolClient | null = null;
  let queue: Promise<unknown> = Promise.resolve();
  let inside = false;
  let counter = 0;

  beforeAll(async () => {
    client = await pool.connect();
    await client.query("begin");
    await seedFixture(client);
  }, 180_000);

  afterAll(async () => {
    if (client) {
      await client.query("rollback").catch(() => {});
      client.release();
      client = null;
    }
    await pool.end();
  });

  async function withSavepoint<T>(run: (open: pg.PoolClient) => Promise<T>): Promise<T> {
    if (!client) throw new Error("The fixture transaction is not open.");
    const open = client;
    const name = `sp${(counter += 1)}`;

    await open.query(`savepoint ${name}`);
    try {
      return await run(open);
    } finally {
      await open.query(`rollback to savepoint ${name}`).catch(() => {});
      await open.query(`release savepoint ${name}`).catch(() => {});
    }
  }

  return {
    inRollback<T>(run: (open: pg.PoolClient) => Promise<T>): Promise<T> {
      if (inside) return withSavepoint(run);

      const task = queue.then(async () => {
        inside = true;
        try {
          return await withSavepoint(run);
        } finally {
          inside = false;
          await client?.query("reset role").catch(() => {});
        }
      });

      queue = task.catch(() => undefined);
      return task as Promise<T>;
    },
  };
}
