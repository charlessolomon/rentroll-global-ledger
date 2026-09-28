import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { hasFinerPrecision, splitInstalments } from "../lib/instalments.js";

const connectionString = (process.env["DATABASE_URL"] ?? "").replace(/[?&]sslmode=[^&]*/g, "");

const pool = new pg.Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  max: 2,
  connectionTimeoutMillis: 30_000,
});

const ORG_ASHGROVE = "d0000000-0000-4000-8000-00000000000a";
const ORG_KATAMPE = "d0000000-0000-4000-8000-00000000000b";
const USER = {
  admin: "c0000000-0000-4000-8000-000000000001",
  agent: "c0000000-0000-4000-8000-000000000002",
  field: "c0000000-0000-4000-8000-000000000007",
};

afterAll(async () => {
  await pool.end();
});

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

async function asUser(
  client: pg.PoolClient,
  userId: string,
  organisationId: string,
): Promise<void> {
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: userId, role: "authenticated" }),
  ]);
  await client.query(`select set_config('rentroll.organisation_id', $1, true)`, [organisationId]);
  await client.query("set local role authenticated");
}

async function seedContract(
  client: pg.PoolClient,
  options: { price?: string; org?: string } = {},
): Promise<{ id: string; propertyId: string; currency: string }> {
  const org = options.org ?? ORG_ASHGROVE;
  const { rows } = await client.query<{ id: string; currency: string }>(
    `select p.id, j.currency::text as currency
       from public.properties p
       join public.jurisdictions j on j.code = p.jurisdiction_code
      where p.organisation_id = $1 and p.archived_at is null limit 1`,
    [org],
  );
  const property = rows[0];
  if (!property) throw new Error("no seeded property");

  const buyer = await client.query<{ id: string }>(
    `select id from public.parties where organisation_id = $1 limit 1`,
    [org],
  );
  const buyerId = buyer.rows[0]?.id;
  if (!buyerId) throw new Error("no seeded party");

  const inserted = await client.query<{ id: string }>(
    `insert into public.sales_contracts
       (organisation_id, property_id, buyer_party_id, reference, price_amount,
        price_currency, contract_date)
     values ($1, $2, $3, $4, $5::numeric, $6::public.currency_code, current_date)
     returning id`,
    [
      org,
      property.id,
      buyerId,
      `TEST-${Math.random().toString(36).slice(2, 10)}`,
      options.price ?? "120000000",
      property.currency,
    ],
  );

  return {
    id: inserted.rows[0]!.id,
    propertyId: property.id,
    currency: property.currency,
  };
}

describe("the instalment split", () => {
  const cases: Array<[string, string, number, "NGN" | "USD"]> = [
    ["60000000", "12000000", 7, "NGN"],
    ["120000000", "0", 12, "NGN"],
    ["120000000", "20000000", 24, "NGN"],
    ["1000000", "1", 7, "NGN"],
    ["100", "0", 3, "NGN"],
    ["145000000", "29000000", 8, "NGN"],
    ["999999.99", "0", 6, "USD"],
    ["85500000.55", "500000.05", 11, "USD"],
    ["50000", "49999", 1, "USD"],
    ["250000", "25000", 36, "USD"],
  ];

  it.each(cases)(
    "price %s, deposit %s over %i instalments in %s sums back to the price exactly",
    async (price, deposit, count, currency) => {
      await inRollback(async (client) => {
        const { each, last } = await splitInstalments(client, price, deposit, count, currency);

        const { rows } = await client.query<{ matches: boolean }>(
          `select ($1::numeric + ($2::numeric * ($4::int - 1)) + $3::numeric) = $5::numeric
                    as matches`,
          [deposit, each, last, count, price],
        );
        expect(rows[0]!.matches).toBe(true);
        expect(Number(last)).toBeGreaterThan(0);
      });
    },
  );

  it.each(cases)(
    "price %s, deposit %s over %i instalments in %s never carries precision the screen hides",
    async (price, deposit, count, currency) => {
      await inRollback(async (client) => {
        const { each, last } = await splitInstalments(client, price, deposit, count, currency);
        expect(hasFinerPrecision(each, currency)).toBe(false);
        expect(hasFinerPrecision(last, currency)).toBe(false);
      });
    },
  );

  it("splits naira into whole naira, so the displayed schedule adds up", async () => {
    await inRollback(async (client) => {
      const { each, last } = await splitInstalments(client, "60000000", "12000000", 7, "NGN");
      expect(Number(each)).toBe(6857143);
      expect(Number(last)).toBe(6857142);
      expect(12000000 + Number(each) * 6 + Number(last)).toBe(60000000);
    });
  });

  it("refuses kobo in a naira figure and allows cents in a dollar one", () => {
    expect(hasFinerPrecision("60000000.50", "NGN")).toBe(true);
    expect(hasFinerPrecision("60000000.00", "NGN")).toBe(false);
    expect(hasFinerPrecision("60000000", "NGN")).toBe(false);
    expect(hasFinerPrecision("2400.50", "USD")).toBe(false);
    expect(hasFinerPrecision("2400.505", "USD")).toBe(true);
  });
});

describe("the charges ledger carries both parents", () => {
  it("refuses a charge with no parent at all", async () => {
    await inRollback(async (client) => {
      await expect(
        client.query(
          `insert into public.charges
             (organisation_id, kind, label, amount, currency, due_date)
           values ($1, 'other', 'orphan', 100, 'NGN', current_date)`,
          [ORG_ASHGROVE],
        ),
      ).rejects.toThrow(/charges_exactly_one_parent/);
    });
  });

  it("refuses a charge claiming BOTH a tenancy and a sales contract", async () => {
    await inRollback(async (client) => {
      const contract = await seedContract(client);
      const tenancy = await client.query<{ id: string }>(
        `select id from public.tenancies where organisation_id = $1 limit 1`,
        [ORG_ASHGROVE],
      );

      await expect(
        client.query(
          `insert into public.charges
             (organisation_id, tenancy_id, sales_contract_id, kind, label, amount, currency, due_date)
           values ($1, $2, $3, 'other', 'both', 100, 'NGN', current_date)`,
          [ORG_ASHGROVE, tenancy.rows[0]!.id, contract.id],
        ),
      ).rejects.toThrow(/charges_exactly_one_parent/);
    });
  });

  it("accepts a sale instalment with no tenancy", async () => {
    await inRollback(async (client) => {
      const contract = await seedContract(client);
      const { rows } = await client.query<{ id: string }>(
        `insert into public.charges
           (organisation_id, sales_contract_id, kind, label, amount, currency, due_date)
         values ($1, $2, 'other', 'Instalment 1 of 12', 1000, $3::public.currency_code, current_date)
         returning id`,
        [ORG_ASHGROVE, contract.id, contract.currency],
      );
      expect(rows[0]!.id).toBeTruthy();
    });
  });
});

describe("access control", () => {
  it("shows a contract to an admin who has sale.view", async () => {
    await inRollback(async (client) => {
      const contract = await seedContract(client);
      await asUser(client, USER.admin, ORG_ASHGROVE);

      const { rows } = await client.query(`select id from public.sales_contracts where id = $1`, [
        contract.id,
      ]);
      expect(rows).toHaveLength(1);
    });
  });

  it("hides every contract from a role without sale.view", async () => {
    await inRollback(async (client) => {
      await seedContract(client);
      await asUser(client, USER.field, ORG_ASHGROVE);

      const { rows } = await client.query(`select id from public.sales_contracts`);
      expect(rows).toHaveLength(0);
    });
  });

  it("never leaks a contract across organisations", async () => {
    await inRollback(async (client) => {
      const contract = await seedContract(client, { org: ORG_ASHGROVE });
      await asUser(client, USER.admin, ORG_KATAMPE);

      const { rows } = await client.query(`select id from public.sales_contracts where id = $1`, [
        contract.id,
      ]);
      expect(rows).toHaveLength(0);
    });
  });

  it("keeps a scoped agent out of contracts on properties outside their scope", async () => {
    await inRollback(async (client) => {
      const outside = await client.query<{ id: string }>(
        `select p.id from public.properties p
          where p.organisation_id = $1 and p.archived_at is null
            and p.name not like 'Adeniyi%' and p.name not like 'Lekki%'
          limit 1`,
        [ORG_ASHGROVE],
      );
      const propertyId = outside.rows[0]?.id;
      if (!propertyId) return;

      const buyer = await client.query<{ id: string }>(
        `select id from public.parties where organisation_id = $1 limit 1`,
        [ORG_ASHGROVE],
      );

      const created = await client.query<{ id: string }>(
        `insert into public.sales_contracts
           (organisation_id, property_id, buyer_party_id, reference, price_amount,
            price_currency, contract_date)
         values ($1, $2, $3, 'SCOPE-TEST', 5000000, 'USD', current_date)
         returning id`,
        [ORG_ASHGROVE, propertyId, buyer.rows[0]!.id],
      );

      await asUser(client, USER.agent, ORG_ASHGROVE);

      const { rows } = await client.query(`select id from public.sales_contracts where id = $1`, [
        created.rows[0]!.id,
      ]);
      expect(rows).toHaveLength(0);
    });
  });

  it("still shows ordinary rent charges after the policy was widened", async () => {
    await inRollback(async (client) => {
      await asUser(client, USER.admin, ORG_ASHGROVE);

      const { rows } = await client.query<{ n: string }>(
        `select count(*)::text as n from public.charges where tenancy_id is not null`,
      );
      expect(Number(rows[0]!.n)).toBeGreaterThan(0);
    });
  });

  it("declares no FOR ALL policy on any sales table", async () => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query(
        `select tablename, policyname from pg_policies
          where schemaname = 'public'
            and tablename in ('sales_contracts','instalment_plans','sale_milestones')
            and cmd = 'ALL'`,
      );
      expect(rows).toEqual([]);
    } finally {
      client.release();
    }
  });
});

describe("sale instalments stay out of rent figures", () => {
  it("never appear in charge_balances, which every rent total reads", async () => {
    await inRollback(async (client) => {
      const contract = await seedContract(client);
      await client.query(
        `insert into public.charges
           (organisation_id, sales_contract_id, kind, label, amount, currency, due_date)
         values ($1, $2, 'other', 'Overdue instalment', 5000000,
                 $3::public.currency_code, current_date - 30)`,
        [ORG_ASHGROVE, contract.id, contract.currency],
      );

      const { rows } = await client.query<{ n: string }>(
        `select count(*)::text as n
           from public.charge_balances cb
           join public.charges c on c.id = cb.id
          where c.sales_contract_id is not null`,
      );
      expect(rows[0]!.n).toBe("0");
    });
  });

  it("leave the overdue rent total unchanged when an instalment goes overdue", async () => {
    await inRollback(async (client) => {
      const before = await client.query<{ total: string | null }>(
        `select sum(outstanding_amount)::text as total
           from public.charge_balances
          where organisation_id = $1 and status = 'overdue'`,
        [ORG_ASHGROVE],
      );

      const contract = await seedContract(client);
      await client.query(
        `insert into public.charges
           (organisation_id, sales_contract_id, kind, label, amount, currency, due_date)
         values ($1, $2, 'other', 'Overdue instalment', 5000000,
                 $3::public.currency_code, current_date - 30)`,
        [ORG_ASHGROVE, contract.id, contract.currency],
      );

      const after = await client.query<{ total: string | null }>(
        `select sum(outstanding_amount)::text as total
           from public.charge_balances
          where organisation_id = $1 and status = 'overdue'`,
        [ORG_ASHGROVE],
      );

      expect(after.rows[0]!.total).toBe(before.rows[0]!.total);
    });
  });
});

describe("allocation never crosses ledger parents", () => {
  async function salePayment(client: pg.PoolClient, contractId: string, currency: string) {
    const buyer = await client.query<{ buyer_party_id: string }>(
      `select buyer_party_id from public.sales_contracts where id = $1`,
      [contractId],
    );
    const { rows } = await client.query<{ id: string }>(
      `insert into public.payments
         (organisation_id, sales_contract_id, party_id, amount, currency,
          received_on, method, reference)
       values ($1, $2, $3, 1000, $4::public.currency_code, current_date, 'transfer', 'T')
       returning id`,
      [ORG_ASHGROVE, contractId, buyer.rows[0]!.buyer_party_id, currency],
    );
    return rows[0]!.id;
  }

  async function saleCharge(client: pg.PoolClient, contractId: string, currency: string) {
    const { rows } = await client.query<{ id: string }>(
      `insert into public.charges
         (organisation_id, sales_contract_id, kind, label, amount, currency, due_date)
       values ($1, $2, 'other', 'Instalment', 5000, $3::public.currency_code, current_date)
       returning id`,
      [ORG_ASHGROVE, contractId, currency],
    );
    return rows[0]!.id;
  }

  const allocate = (client: pg.PoolClient, paymentId: string, chargeId: string) =>
    client.query(
      `insert into public.allocations (organisation_id, payment_id, charge_id, amount)
       values ($1, $2, $3, 1)`,
      [ORG_ASHGROVE, paymentId, chargeId],
    );

  it("refuses a sale payment against a rent charge", async () => {
    await inRollback(async (client) => {
      const contract = await seedContract(client);
      const paymentId = await salePayment(client, contract.id, contract.currency);
      const rent = await client.query<{ id: string }>(
        `select id from public.charges
          where tenancy_id is not null and currency = $1::public.currency_code
            and allocated_amount < amount limit 1`,
        [contract.currency],
      );

      await expect(allocate(client, paymentId, rent.rows[0]!.id)).rejects.toThrow(
        /different tenancies/,
      );
    });
  });

  it("refuses a rent payment against a sale instalment", async () => {
    await inRollback(async (client) => {
      const contract = await seedContract(client);
      const chargeId = await saleCharge(client, contract.id, contract.currency);
      const rent = await client.query<{ id: string }>(
        `select id from public.payments
          where tenancy_id is not null and currency = $1::public.currency_code
            and voided_at is null limit 1`,
        [contract.currency],
      );

      await expect(allocate(client, rent.rows[0]!.id, chargeId)).rejects.toThrow(
        /different tenancies/,
      );
    });
  });

  it("refuses one buyer's payment against another contract's instalment", async () => {
    await inRollback(async (client) => {
      const first = await seedContract(client);
      const second = await seedContract(client);
      const paymentId = await salePayment(client, first.id, first.currency);
      const chargeId = await saleCharge(client, second.id, second.currency);

      await expect(allocate(client, paymentId, chargeId)).rejects.toThrow(
        /different sales contracts/,
      );
    });
  });

  it("accepts a payment against its own contract's instalment", async () => {
    await inRollback(async (client) => {
      const contract = await seedContract(client);
      const paymentId = await salePayment(client, contract.id, contract.currency);
      const chargeId = await saleCharge(client, contract.id, contract.currency);

      await expect(allocate(client, paymentId, chargeId)).resolves.toBeTruthy();
    });
  });
});
