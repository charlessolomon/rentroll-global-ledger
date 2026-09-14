import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * RLS REGRESSION SUITE
 *
 * These tests exist because of a real bug. Thirty-two policies were declared
 * `FOR ALL`, which in Postgres includes SELECT, and permissive policies are
 * OR'd — so every write policy was silently a second, far more generous read
 * policy. A letting agent scoped to two Lagos properties could see arrears
 * totals for US properties they cannot open. Nothing caught it for days.
 *
 * Tenant isolation is the entire security boundary of a multi-tenant product.
 * It cannot rest on a migration having been reviewed carefully.
 *
 * HOW THIS WORKS. Each test opens a transaction, declares an identity the way
 * the API does — set request.jwt.claims, then downgrade to `authenticated` —
 * runs a query, and rolls back. Nothing is written and the assertions run
 * against the real policies on the real schema.
 *
 * Requires DATABASE_URL and the demo seed (supabase/seed.sql).
 */

const ORG_ASHGROVE = "d0000000-0000-4000-8000-00000000000a";
const ORG_KATAMPE = "d0000000-0000-4000-8000-00000000000b";

const USER = {
  admin: "c0000000-0000-4000-8000-000000000001", // whole organisation
  agent: "c0000000-0000-4000-8000-000000000002", // SCOPED to 2 Lagos properties
  finance: "c0000000-0000-4000-8000-000000000003",
  owner: "c0000000-0000-4000-8000-000000000005", // EXTERNAL, owns 2 properties
  tenant: "c0000000-0000-4000-8000-000000000006", // EXTERNAL, one tenancy
  field: "c0000000-0000-4000-8000-000000000007", // INTERNAL, SCOPED to 2, no money
};

const connectionString = (process.env["DATABASE_URL"] ?? "").replace(/[?&]sslmode=[^&]*/g, "");

const pool = new pg.Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  max: 4,
  connectionTimeoutMillis: 30_000,
});

afterAll(async () => {
  await pool.end();
});

/** Runs `fn` as `userId`, then rolls back. Mirrors db.ts exactly. */
async function asUser<T>(
  userId: string,
  organisationId: string | null,
  fn: (query: (sql: string, params?: unknown[]) => Promise<pg.QueryResult>) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    if (organisationId) {
      await client.query("select set_config('rentroll.organisation_id', $1, true)", [
        organisationId,
      ]);
    }
    await client.query("set local role authenticated");
    return await fn((sql, params) => client.query(sql, params));
  } finally {
    try {
      await client.query("rollback");
      await client.query("reset role");
    } catch {
      /* connection discarded */
    }
    client.release();
  }
}

const count = async (
  query: (sql: string, params?: unknown[]) => Promise<pg.QueryResult>,
  table: string,
): Promise<number> => {
  const { rows } = await query(`select count(*)::int as n from ${table}`);
  return rows[0].n as number;
};

describe("layer 1 — organisation isolation", () => {
  it("an admin of one organisation sees only that organisation", async () => {
    await asUser(USER.admin, null, async (query) => {
      const { rows } = await query("select slug from public.organisations order by slug");
      // Adaeze is a member of BOTH demo organisations, which is the point:
      // a person may belong to several and must see exactly those.
      expect(rows.map((r) => r.slug)).toEqual(["ashgrove", "katampe"]);
    });
  });

  it("declaring an organisation pins the view to it and cannot merge two", async () => {
    await asUser(USER.admin, ORG_KATAMPE, async (query) => {
      const { rows } = await query("select slug from public.organisations");
      expect(rows.map((r) => r.slug)).toEqual(["katampe"]);
    });
  });

  it("a non-member sees nothing of another organisation", async () => {
    await asUser(USER.tenant, ORG_KATAMPE, async (query) => {
      expect(await count(query, "public.properties")).toBe(0);
      expect(await count(query, "public.tenancies")).toBe(0);
      expect(await count(query, "public.charges")).toBe(0);
    });
  });
});

describe("layer 4 — property scope", () => {
  it("an unscoped admin reaches every property", async () => {
    await asUser(USER.admin, ORG_ASHGROVE, async (query) => {
      expect(await count(query, "public.properties")).toBe(4);
    });
  });

  it("a scoped agent reaches only their assigned properties", async () => {
    await asUser(USER.agent, ORG_ASHGROVE, async (query) => {
      const { rows } = await query("select name from public.properties order by name");
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => /Adeniyi|Lekki/.test(r.name as string))).toBe(true);
    });
  });

  /**
   * THE REGRESSION. This is the bug the suite exists for: a `FOR ALL` write
   * policy also grants SELECT, so a scoped agent could read charges for
   * properties absent from their own property list. If this fails, check for
   * a policy declared `FOR ALL` — see migration 0013.
   */
  it("a scoped agent cannot read charges outside their scope", async () => {
    const [scoped, all] = await Promise.all([
      asUser(USER.agent, ORG_ASHGROVE, (query) => count(query, "public.charges")),
      asUser(USER.admin, ORG_ASHGROVE, (query) => count(query, "public.charges")),
    ]);
    expect(scoped).toBeLessThan(all);

    await asUser(USER.agent, ORG_ASHGROVE, async (query) => {
      // The US properties are outside their scope, so no USD charge is visible.
      const { rows } = await query(
        "select distinct currency from public.charge_balances order by currency",
      );
      expect(rows.map((r) => r.currency)).toEqual(["NGN"]);
    });
  });

  it("no policy in public is declared FOR ALL", async () => {
    // Structural guard. FOR ALL includes SELECT and is OR'd with the _select
    // policy, which is how read access silently widens past scope.
    const client = await pool.connect();
    try {
      const { rows } = await client.query(
        "select tablename, policyname from pg_policies where schemaname='public' and cmd='ALL'",
      );
      expect(rows).toEqual([]);
    } finally {
      client.release();
    }
  });
});

describe("layer 2 — external access comes from relationships", () => {
  it("an owner reaches only property they own", async () => {
    await asUser(USER.owner, ORG_ASHGROVE, async (query) => {
      const { rows } = await query("select name from public.properties order by name");
      // Tolu owns Adeniyi Jones outright and 60% of Westheimer.
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => /Adeniyi|Westheimer/.test(r.name as string))).toBe(true);
    });
  });

  it("a tenant reaches only their own tenancy", async () => {
    await asUser(USER.tenant, ORG_ASHGROVE, async (query) => {
      const { rows } = await query("select id from public.tenancies");
      expect(rows).toHaveLength(1);
    });
  });

  it("a tenant cannot read another tenant's charges", async () => {
    await asUser(USER.tenant, ORG_ASHGROVE, async (query) => {
      const { rows } = await query("select distinct tenancy_id from public.charge_balances");
      expect(rows.length).toBeLessThanOrEqual(1);
    });
  });

  /**
   * WHY /tenancies REFUSES AN OWNER OUTRIGHT.
   *
   * An owner legitimately reaches the tenancy rows on property they own, and
   * legitimately cannot reach the tenant's party row — a name, email, phone,
   * employer and monthly income that belong to the agency's relationship with
   * that tenant, not to the landlord.
   *
   * Both halves are correct. Put together in one query they are a trap: the
   * staff tenancies list inner-joins parties, so every row the owner was
   * entitled to see was silently deleted from the result and the page reported
   * "0 in your scope. No tenancies yet" to a landlord with two let properties.
   *
   * This asserts the shape of that trap so it cannot come back as an
   * accidental left join or a widened parties policy. The endpoint's answer is
   * to refuse external users and send owners to their own portfolio screen; if
   * this test ever fails, that decision needs revisiting rather than patching.
   */
  it("an owner reaches their tenancies but not the tenant behind them", async () => {
    await asUser(USER.owner, ORG_ASHGROVE, async (query) => {
      const tenancies = await query("select id, party_id from public.tenancies");
      expect(tenancies.rows).toHaveLength(2);

      const parties = await query("select id from public.parties");
      expect(parties.rows).toHaveLength(1);

      const joined = await query(
        "select t.id from public.tenancies t join public.parties pa on pa.id = t.party_id",
      );
      expect(joined.rows).toHaveLength(0);
    });
  });
});

/**
 * THE CARETAKER. Scoped like an agent, but holding no money permission at all.
 *
 * The field screen counts "buildings in your care" and needs a property list to
 * do it. It used to read the general one, which is gated on `property.view` —
 * a permission this role does not hold and must not be given, because that
 * payload carries each property's annualised rent roll onto a screen whose
 * entire premise is that it shows no money.
 */
describe("the field role — scope without money", () => {
  it("reaches exactly the buildings assigned to them", async () => {
    await asUser(USER.field, ORG_ASHGROVE, async (query) => {
      const { rows } = await query(
        "select name from public.properties where archived_at is null order by name",
      );
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => /Adeniyi|Lekki/.test(r.name as string))).toBe(true);
    });
  });

  it("reaches no tenancy, payment or charge whatsoever", async () => {
    await asUser(USER.field, ORG_ASHGROVE, async (query) => {
      expect(await count(query, "public.tenancies")).toBe(0);
      expect(await count(query, "public.payments")).toBe(0);
      expect(await count(query, "public.charges")).toBe(0);
    });
  });

  it("holds workorder.view but no money permission", async () => {
    await asUser(USER.field, ORG_ASHGROVE, async (query) => {
      const { rows } = await query(
        `select app_private.has_permission($1,'workorder.view')  as can_see_jobs,
                app_private.has_permission($1,'property.view')   as can_see_properties,
                app_private.has_permission($1,'payment.view')    as can_see_money`,
        [ORG_ASHGROVE],
      );
      expect(rows[0].can_see_jobs).toBe(true);
      expect(rows[0].can_see_properties).toBe(false);
      expect(rows[0].can_see_money).toBe(false);
    });
  });
});

describe("layer 3 — permissions", () => {
  it("an agent may record a payment but never void one", async () => {
    await asUser(USER.agent, ORG_ASHGROVE, async (query) => {
      const { rows } = await query(
        `select app_private.has_permission($1,'payment.record') as can_record,
                app_private.has_permission($1,'payment.void')   as can_void,
                app_private.has_permission($1,'statement.send') as can_send`,
        [ORG_ASHGROVE],
      );
      expect(rows[0].can_record).toBe(true);
      expect(rows[0].can_void).toBe(false);
      expect(rows[0].can_send).toBe(false);
    });
  });

  it("finance may void and send but cannot edit properties", async () => {
    await asUser(USER.finance, ORG_ASHGROVE, async (query) => {
      const { rows } = await query(
        `select app_private.has_permission($1,'payment.void')  as can_void,
                app_private.has_permission($1,'statement.send') as can_send,
                app_private.has_permission($1,'property.edit')  as can_edit`,
        [ORG_ASHGROVE],
      );
      expect(rows[0].can_void).toBe(true);
      expect(rows[0].can_send).toBe(true);
      expect(rows[0].can_edit).toBe(false);
    });
  });

  it("property_scope returns an empty array for a non-member, never null", async () => {
    // null means UNRESTRICTED. If a non-member ever received null they would
    // be granted the whole organisation.
    await asUser(USER.tenant, null, async (query) => {
      const { rows } = await query("select app_private.property_scope($1) as scope", [ORG_KATAMPE]);
      expect(rows[0].scope).toEqual([]);
      expect(rows[0].scope).not.toBeNull();
    });
  });
});

describe("the ledger", () => {
  it("allocated_amount always equals the sum of live allocations", async () => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query(`
        select count(*)::int as bad from public.charges c
        where c.allocated_amount <> coalesce((
          select sum(a.amount) from public.allocations a
          join public.payments p on p.id = a.payment_id
          where a.charge_id = c.id and p.voided_at is null), 0)
      `);
      expect(rows[0].bad).toBe(0);
    } finally {
      client.release();
    }
  });

  it("no charge is over-allocated", async () => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query(
        "select count(*)::int as bad from public.charges where allocated_amount > amount",
      );
      expect(rows[0].bad).toBe(0);
    } finally {
      client.release();
    }
  });

  it("days_late is zero on settled charges", async () => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query(
        "select count(*)::int as bad from public.charge_balances where status='paid' and days_late <> 0",
      );
      expect(rows[0].bad).toBe(0);
    } finally {
      client.release();
    }
  });

  it("refuses an allocation that crosses currencies", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const ngn = await client.query(
        "select id, tenancy_id from public.charges where currency='NGN' limit 1",
      );
      const usdPayment = await client.query(
        "select id from public.payments where currency='USD' limit 1",
      );
      await expect(
        client.query(
          `insert into public.allocations (organisation_id, payment_id, charge_id, amount)
           values ($1,$2,$3,1)`,
          [ORG_ASHGROVE, usdPayment.rows[0].id, ngn.rows[0].id],
        ),
      ).rejects.toThrow();
    } finally {
      await client.query("rollback").catch(() => {});
      client.release();
    }
  });
});

describe("the audit trail", () => {
  it("cannot be updated or deleted", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await expect(
        client.query(
          "update public.audit_entries set action='tampered' where id = (select min(id) from public.audit_entries)",
        ),
      ).rejects.toThrow(/append-only/i);
    } finally {
      await client.query("rollback").catch(() => {});
      client.release();
    }
  });
});
