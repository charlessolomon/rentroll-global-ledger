/**
 * Measures the round-trip cost to the database, and what the per-request
 * context setup adds on top of it.
 *
 *   node --env-file=.env scripts/measure-latency.mjs
 *
 * Every API request runs inside a transaction that downgrades the role and
 * declares the caller's identity through several `set_config` calls. Each one
 * is its own round trip. On a database in the same datacentre that is free; on
 * a pooler in another region it is the dominant cost of every request in the
 * product, and this quantifies which situation you are in.
 */
import pg from "pg";

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL.replace(/[?&]sslmode=[^&]*/g, ""),
  ssl: { rejectUnauthorized: false },
});

const t0 = Date.now();
await client.connect();
console.log(`connect + TLS           ${Date.now() - t0} ms`);

/** Median of n timed runs — one sample tells you about the network, not the system. */
async function timed(label, run, n = 7) {
  const samples = [];
  for (let i = 0; i < n; i += 1) {
    const start = Date.now();
    await run();
    samples.push(Date.now() - start);
  }
  samples.sort((a, b) => a - b);
  const median = samples[Math.floor(n / 2)];
  console.log(
    `${label.padEnd(24)}${String(median).padStart(5)} ms   (${samples[0]}–${samples[n - 1]})`,
  );
  return median;
}

const rtt = await timed("single round trip", () => client.query("select 1"));

// What applyContext does today: one round trip per setting.
const sequential = await timed("6× set_config, one by one", async () => {
  for (const key of ["a", "b", "c", "d", "e", "f"]) {
    await client.query("select set_config($1, $2, true)", [`rentroll.probe_${key}`, "x"]);
  }
});

// The same six settings in a single statement.
const batched = await timed("6× set_config, batched", () =>
  client.query(
    `select set_config($1,$2,true), set_config($3,$4,true), set_config($5,$6,true),
            set_config($7,$8,true), set_config($9,$10,true), set_config($11,$12,true)`,
    [
      "rentroll.probe_a",
      "x",
      "rentroll.probe_b",
      "x",
      "rentroll.probe_c",
      "x",
      "rentroll.probe_d",
      "x",
      "rentroll.probe_e",
      "x",
      "rentroll.probe_f",
      "x",
    ],
  ),
);

console.log(`\n  round-trip cost      ~${rtt} ms`);
console.log(`  context setup now     ${sequential} ms`);
console.log(`  context setup batched ${batched} ms`);
console.log(`  saving per request   ~${sequential - batched} ms`);

await client.end();
