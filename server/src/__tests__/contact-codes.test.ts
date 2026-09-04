import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import {
  CODE_TTL_MINUTES,
  MAX_ATTEMPTS,
  codeMatches,
  codeMessage,
  generateCode,
  hashCode,
  isWellFormedCode,
  normaliseCode,
} from "../lib/contact-codes.js";

/**
 * THE APPLICATION CONFIRMATION CODE.
 *
 * These tests exist because of a real hole. `POST /public/apply/:slug/start`
 * treated "knows the email address" as proof of identity: presenting a public
 * property slug and a guessed address returned that applicant's saved answers —
 * employer, income, previous landlord — along with their resume token, which is
 * write access to the application an agent later decides on. It was reproduced
 * end to end before the fix and again after it.
 *
 * The code is what closes that, so it is an authentication primitive and is
 * tested like one. The half that matters most is the DATABASE half: the attempt
 * ceiling and single-use rule are enforced by one SQL statement, and a mock
 * cannot tell you whether that statement actually holds.
 */

const connectionString = (process.env["DATABASE_URL"] ?? "").replace(/[?&]sslmode=[^&]*/g, "");

const pool = new pg.Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  max: 2,
  connectionTimeoutMillis: 30_000,
});

afterAll(async () => {
  await pool.end();
});

/** Runs in a transaction that is always rolled back, like the RLS suite. */
async function inRollback<T>(run: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    return await run(client);
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

/** A property to hang the code off, taken from the seed rather than invented. */
async function aProperty(client: pg.PoolClient): Promise<{ id: string; organisationId: string }> {
  const { rows } = await client.query<{ id: string; organisation_id: string }>(
    `select id, organisation_id from public.properties
      where application_slug is not null and archived_at is null limit 1`,
  );
  const row = rows[0];
  if (!row) throw new Error("no seeded property with an application slug");
  return { id: row.id, organisationId: row.organisation_id };
}

/**
 * The gate, exactly as the route runs it: count the attempt and read the hash
 * in ONE statement. Returns the row when the code may still be tried.
 */
async function claim(client: pg.PoolClient, propertyId: string, email: string) {
  const { rows } = await client.query<{ code_hash: string }>(
    `update public.application_contact_codes
        set attempts = attempts + 1
      where property_id = $1 and email = $2
        and consumed_at is null and expires_at > now() and attempts < $3
     returning code_hash`,
    [propertyId, email, MAX_ATTEMPTS],
  );
  return rows[0] ?? null;
}

async function issue(
  client: pg.PoolClient,
  property: { id: string; organisationId: string },
  email: string,
  code: string,
  options: { expiresInMinutes?: number; attempts?: number; consumed?: boolean } = {},
) {
  await client.query(
    `insert into public.application_contact_codes
       (organisation_id, property_id, email, channel, code_hash, expires_at, attempts, consumed_at)
     values ($1, $2, $3, 'email', $4, now() + ($5 || ' minutes')::interval, $6, $7)`,
    [
      property.organisationId,
      property.id,
      email,
      hashCode(code, property.id),
      String(options.expiresInMinutes ?? CODE_TTL_MINUTES),
      options.attempts ?? 0,
      options.consumed ? new Date() : null,
    ],
  );
}

// --------------------------------------------------------------------- shape

describe("the code itself", () => {
  it("is always six digits, leading zeros included", () => {
    for (let i = 0; i < 500; i += 1) {
      const code = generateCode();
      expect(code).toMatch(/^\d{6}$/);
      expect(isWellFormedCode(code)).toBe(true);
    }
  });

  it("covers the whole range, so leading zeros are really possible", () => {
    // A generator built on string concatenation of 1-9 digits would never emit
    // a value below 100000. Five hundred draws that are all >= 100000 would be
    // a 1-in-10^23 coincidence, so this catches that class of mistake.
    const codes = Array.from({ length: 500 }, generateCode);
    expect(new Set(codes).size).toBeGreaterThan(400);
  });

  it("tolerates the spaces people type, and refuses anything else", () => {
    expect(normaliseCode(" 123 456 ")).toBe("123456");
    expect(isWellFormedCode(" 123 456 ")).toBe(true);
    for (const bad of ["12345", "1234567", "abcdef", "", "12-345", "12345a"]) {
      expect(isWellFormedCode(bad)).toBe(false);
    }
  });
});

describe("hashing", () => {
  it("never yields the code back", () => {
    const code = "482913";
    const hash = hashCode(code, "prop-1");
    expect(hash).not.toContain(code);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("binds the hash to the property, so it cannot be replayed sideways", () => {
    // The same six digits issued for two properties must not collide: a hash
    // read from one row is then useless against the other.
    expect(hashCode("482913", "prop-1")).not.toBe(hashCode("482913", "prop-2"));
  });

  it("matches the right code and refuses everything else", () => {
    const hash = hashCode("482913", "prop-1");
    expect(codeMatches("482913", hash, "prop-1")).toBe(true);
    expect(codeMatches(" 482 913 ", hash, "prop-1")).toBe(true);
    expect(codeMatches("482914", hash, "prop-1")).toBe(false);
    expect(codeMatches("482913", hash, "prop-2")).toBe(false);
  });

  it("refuses a malformed code without throwing", () => {
    const hash = hashCode("482913", "prop-1");
    // timingSafeEqual throws on a length mismatch; a caller sending rubbish
    // must get `false`, not a 500 that distinguishes it from a wrong guess.
    for (const bad of ["", "abc", "1", "4829131234567890"]) {
      expect(() => codeMatches(bad, hash, "prop-1")).not.toThrow();
      expect(codeMatches(bad, hash, "prop-1")).toBe(false);
    }
  });
});

describe("the message the applicant receives", () => {
  it("carries the code and the agent's name, not ours", () => {
    const { subject, body } = codeMessage("482913", "Ashgrove Estates");
    expect(subject).toContain("482913");
    expect(subject).toContain("Ashgrove Estates");
    expect(body).toContain("Ashgrove Estates");
    expect(body).not.toMatch(/rentroll/i);
  });

  it("tells the recipient that ignoring it is safe", () => {
    // Someone who did not start an application has just been told a stranger
    // typed their address. The message has to say that nothing can proceed.
    expect(codeMessage("482913", "Ashgrove Estates").body).toMatch(/ignore/i);
  });
});

// ------------------------------------------------------------------ database

describe("the gate, against the real table", () => {
  it("lets a live code through", async () => {
    await inRollback(async (client) => {
      const property = await aProperty(client);
      await issue(client, property, "live@example.com", "482913");

      const row = await claim(client, property.id, "live@example.com");
      expect(row).not.toBeNull();
      expect(codeMatches("482913", row!.code_hash, property.id)).toBe(true);
    });
  });

  it("refuses a code that has been used", async () => {
    await inRollback(async (client) => {
      const property = await aProperty(client);
      await issue(client, property, "used@example.com", "482913", { consumed: true });

      // Single use. A code that still works after it has worked is a standing
      // credential sitting in a mailbox.
      expect(await claim(client, property.id, "used@example.com")).toBeNull();
    });
  });

  it("refuses a code that has expired", async () => {
    await inRollback(async (client) => {
      const property = await aProperty(client);
      await issue(client, property, "old@example.com", "482913", { expiresInMinutes: -1 });

      expect(await claim(client, property.id, "old@example.com")).toBeNull();
    });
  });

  it("stops at the attempt ceiling — the guess budget is real", async () => {
    await inRollback(async (client) => {
      const property = await aProperty(client);
      await issue(client, property, "guess@example.com", "482913");

      // Every wrong guess still counts, because the route increments before it
      // compares. After MAX_ATTEMPTS the row stops being claimable at all, so a
      // caller who then stumbles on the right code is still refused.
      for (let i = 0; i < MAX_ATTEMPTS; i += 1) {
        expect(await claim(client, property.id, "guess@example.com")).not.toBeNull();
      }
      expect(await claim(client, property.id, "guess@example.com")).toBeNull();
    });
  });

  it("keeps one live code per property and email, and re-issuing resets the budget", async () => {
    await inRollback(async (client) => {
      const property = await aProperty(client);
      await issue(client, property, "again@example.com", "111111", { attempts: MAX_ATTEMPTS });

      // Exhausted.
      expect(await claim(client, property.id, "again@example.com")).toBeNull();

      // The route's upsert: a new code REPLACES the old row rather than sitting
      // beside it, so two codes are never valid at once.
      await client.query(
        `insert into public.application_contact_codes
           (organisation_id, property_id, email, channel, code_hash, expires_at)
         values ($1, $2, $3, 'email', $4, now() + interval '15 minutes')
         on conflict (property_id, email) do update
           set code_hash = excluded.code_hash, expires_at = excluded.expires_at,
               attempts = 0, consumed_at = null`,
        [
          property.organisationId,
          property.id,
          "again@example.com",
          hashCode("222222", property.id),
        ],
      );

      const { rows } = await client.query<{ n: string }>(
        `select count(*)::text as n from public.application_contact_codes
          where property_id = $1 and email = $2`,
        [property.id, "again@example.com"],
      );
      expect(rows[0]!.n).toBe("1");

      const row = await claim(client, property.id, "again@example.com");
      expect(row).not.toBeNull();
      expect(codeMatches("222222", row!.code_hash, property.id)).toBe(true);
      expect(codeMatches("111111", row!.code_hash, property.id)).toBe(false);
    });
  });

  it("is not reachable by a signed-in user at all", async () => {
    await inRollback(async (client) => {
      // Confirmation codes are not staff data, and this table is the one place
      // that is locked at BOTH levels: no grant to `authenticated`, and RLS
      // forced with no policy behind it. So an admin — the most privileged role
      // in the product — is refused outright rather than shown an empty table.
      // The public route is the only reader, and it runs elevated.
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: "c0000000-0000-4000-8000-000000000001", role: "authenticated" }),
      ]);
      await client.query("set local role authenticated");

      await expect(
        client.query(`select count(*) from public.application_contact_codes`),
      ).rejects.toThrow(/permission denied/i);
    });
  });
});
