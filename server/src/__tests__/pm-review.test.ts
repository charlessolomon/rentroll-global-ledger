import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { conditionReportDueOn, submissionStatus } from "../lib/condition-reports.js";
import { hashInboundToken, parseSender } from "../modules/intake/routes.js";

const connectionString = (process.env["DATABASE_URL"] ?? "").replace(/[?&]sslmode=[^&]*/g, "");

const pool = new pg.Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  max: 2,
  connectionTimeoutMillis: 30_000,
});

const ORG = "d0000000-0000-4000-8000-00000000000a";
const USER = {
  admin: "c0000000-0000-4000-8000-000000000001",
  scopedAgent: "c0000000-0000-4000-8000-000000000002",
  owner: "c0000000-0000-4000-8000-000000000005",
  tenant: "c0000000-0000-4000-8000-000000000006",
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

async function asUser(client: pg.PoolClient, userId: string): Promise<void> {
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ sub: userId, role: "authenticated" }),
  ]);
  await client.query(`select set_config('rentroll.organisation_id', $1, true)`, [ORG]);
  await client.query("set local role authenticated");
}

async function anyWorkOrder(client: pg.PoolClient): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    "select id from public.work_orders where organisation_id = $1 limit 1",
    [ORG],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error("no seeded work order");
  return id;
}

function queueNotice(client: pg.PoolClient, destination: string) {
  return client.query(
    `insert into public.notifications
       (organisation_id, alert_key, channel, subject_type, subject_id, destination, rendered_body)
     values ($1, 'message_received', 'sms', 'Message', gen_random_uuid(), $2, 'spam')`,
    [ORG, destination],
  );
}

describe("submission status", () => {
  it("is not applicable outside move-in and move-out", () => {
    expect(submissionStatus({ kind: "routine", dueOn: "2026-09-10", submittedAt: null })).toBe(
      "not_applicable",
    );
  });

  it("is on time up to and including the due date", () => {
    expect(
      submissionStatus({
        kind: "move_in",
        dueOn: "2026-09-10",
        submittedAt: "2026-09-10T20:00:00Z",
      }),
    ).toBe("on_time");
  });

  it("is late the day after", () => {
    expect(
      submissionStatus({
        kind: "move_in",
        dueOn: "2026-09-10",
        submittedAt: "2026-09-11T08:00:00Z",
      }),
    ).toBe("late");
  });

  it("is overdue when nothing has arrived after the due date", () => {
    expect(
      submissionStatus({
        kind: "move_out",
        dueOn: "2026-09-10",
        submittedAt: null,
        today: "2026-09-11",
      }),
    ).toBe("overdue");
  });

  it("is awaiting on the due date itself", () => {
    expect(
      submissionStatus({
        kind: "move_in",
        dueOn: "2026-09-10",
        submittedAt: null,
        today: "2026-09-10",
      }),
    ).toBe("awaiting");
  });

  it("is received, not on time, when no deadline exists", () => {
    expect(
      submissionStatus({ kind: "move_in", dueOn: null, submittedAt: "2026-09-11T08:00:00Z" }),
    ).toBe("received");
  });
});

describe("inbound email parsing", () => {
  it("reads a display name and address", () => {
    expect(parseSender('"Ngozi Eze" <Ngozi@Example.com>')).toEqual({
      email: "ngozi@example.com",
      name: "Ngozi Eze",
    });
  });

  it("reads a bare address", () => {
    expect(parseSender("applicant@example.com")).toEqual({
      email: "applicant@example.com",
      name: null,
    });
  });

  it("reads the structured form", () => {
    expect(parseSender({ address: "A@B.co", name: " Ade " })).toEqual({
      email: "a@b.co",
      name: "Ade",
    });
  });

  it("hashes tokens deterministically and never returns the token", () => {
    const hash = hashInboundToken("token-value-long-enough-1234");
    expect(hash).toBe(hashInboundToken("token-value-long-enough-1234"));
    expect(hash).not.toContain("token");
    expect(hash).toHaveLength(64);
  });
});

describe("move-in condition deadline", () => {
  it("is null when the jurisdiction has no deadline row", async () => {
    await inRollback(async (client) => {
      await client.query(
        "delete from public.jurisdiction_statutory_deadlines where key = 'move_in_condition_report'",
      );
      const { rows } = await client.query<{ id: string }>(
        "select id from public.tenancies where organisation_id = $1 limit 1",
        [ORG],
      );
      expect(await conditionReportDueOn(client, "move_in", rows[0]!.id)).toBeNull();
    });
  });

  it("is the tenancy start date plus the rule's days", async () => {
    await inRollback(async (client) => {
      const { rows } = await client.query<{ id: string; start_date: string; code: string }>(
        `select t.id, t.start_date::text as start_date, p.jurisdiction_code as code
           from public.tenancies t join public.properties p on p.id = t.property_id
          where t.organisation_id = $1 limit 1`,
        [ORG],
      );
      const tenancy = rows[0]!;
      await client.query(
        `insert into public.jurisdiction_statutory_deadlines (jurisdiction_rule_id, key, label, days, anchor)
         select r.id, 'move_in_condition_report', 'Test', 7, 'move_in'
           from public.jurisdiction_rule_at($1, $2::date) r
         on conflict (jurisdiction_rule_id, key) do update set days = 7`,
        [tenancy.code, tenancy.start_date],
      );
      const expected = new Date(`${tenancy.start_date}T00:00:00Z`);
      expected.setUTCDate(expected.getUTCDate() + 7);
      expect(await conditionReportDueOn(client, "move_in", tenancy.id)).toBe(
        expected.toISOString().slice(0, 10),
      );
      expect(await conditionReportDueOn(client, "routine", tenancy.id)).toBeNull();
    });
  });
});

describe("move-out condition deadline", () => {
  it("is the tenancy end date plus the rule's days", async () => {
    await inRollback(async (client) => {
      const { rows } = await client.query<{ id: string; end_date: string; code: string }>(
        `select t.id, coalesce(t.ended_on, t.end_date)::text as end_date, p.jurisdiction_code as code
           from public.tenancies t join public.properties p on p.id = t.property_id
          where t.organisation_id = $1 limit 1`,
        [ORG],
      );
      const tenancy = rows[0]!;
      await client.query(
        `insert into public.jurisdiction_statutory_deadlines (jurisdiction_rule_id, key, label, days, anchor)
         select r.id, 'move_out_condition_report', 'Test', 7, 'move_out'
           from public.jurisdiction_rule_at($1, $2::date) r
         on conflict (jurisdiction_rule_id, key) do update set days = 7`,
        [tenancy.code, tenancy.end_date],
      );
      const expected = new Date(`${tenancy.end_date}T00:00:00Z`);
      expected.setUTCDate(expected.getUTCDate() + 7);
      expect(await conditionReportDueOn(client, "move_out", tenancy.id)).toBe(
        expected.toISOString().slice(0, 10),
      );
    });
  });
});

describe("notification outbox RLS", () => {
  it("lets staff queue a notification", async () => {
    await inRollback(async (client) => {
      await asUser(client, USER.admin);
      const result = await queueNotice(client, "+2348000000000");
      expect(result.rowCount).toBe(1);
    });
  });

  it("refuses a tenant queueing a text to an arbitrary number", async () => {
    await inRollback(async (client) => {
      await asUser(client, USER.tenant);
      await expect(queueNotice(client, "+2348000000000")).rejects.toThrow(/row-level security/);
    });
  });

  it("refuses an owner too", async () => {
    await inRollback(async (client) => {
      await asUser(client, USER.owner);
      await expect(queueNotice(client, "+2348000000000")).rejects.toThrow(/row-level security/);
    });
  });
});

describe("work order contact log RLS", () => {
  it("staff can log and read, the log is append-only", async () => {
    await inRollback(async (client) => {
      const workOrderId = await anyWorkOrder(client);
      await asUser(client, USER.admin);
      const inserted = await client.query<{ id: string }>(
        `insert into public.work_order_contacts
           (organisation_id, work_order_id, channel, direction, contacted_at, summary, recorded_by)
         values ($1, $2, 'phone', 'outbound', now(), 'Called the tenant', $3)
         returning id`,
        [ORG, workOrderId, USER.admin],
      );
      expect(inserted.rows).toHaveLength(1);
      await client.query("savepoint before_update");
      await expect(
        client.query("update public.work_order_contacts set summary = 'x' where id = $1", [
          inserted.rows[0]!.id,
        ]),
      ).rejects.toThrow();
      await client.query("rollback to savepoint before_update");
    });
  });

  it("a tenant cannot read staff notes about their repair", async () => {
    await inRollback(async (client) => {
      const workOrderId = await anyWorkOrder(client);
      await client.query(
        `insert into public.work_order_contacts
           (organisation_id, work_order_id, channel, direction, contacted_at, summary)
         values ($1, $2, 'phone', 'outbound', now(), 'Internal note')`,
        [ORG, workOrderId],
      );
      await asUser(client, USER.tenant);
      const { rows } = await client.query("select id from public.work_order_contacts");
      expect(rows).toHaveLength(0);
    });
  });
});

describe("signature rows stay closed to signatories", () => {
  it("a tenant cannot update a signature row directly, which is why the API writes it elevated", async () => {
    await inRollback(async (client) => {
      const { rows } = await client.query<{ id: string; document_id: string }>(
        `select ds.id, ds.document_id from public.document_signatures ds limit 1`,
      );
      const slot = rows[0];
      if (!slot) return;

      await asUser(client, USER.tenant);
      const { rowCount } = await client.query(
        `update public.document_signatures set initialled = '[{"key":"x"}]'::jsonb where id = $1`,
        [slot.id],
      );
      expect(rowCount).toBe(0);
    });
  });
});

describe("application inbox RLS", () => {
  async function seedEmail(client: pg.PoolClient): Promise<void> {
    await client.query(
      `insert into public.inbound_application_emails (organisation_id, from_address, subject)
       values ($1, 'someone@example.com', 'Flat enquiry')`,
      [ORG],
    );
  }

  it("an unscoped reviewer sees emailed applications", async () => {
    await inRollback(async (client) => {
      await seedEmail(client);
      await asUser(client, USER.admin);
      const { rows } = await client.query("select id from public.inbound_application_emails");
      expect(rows.length).toBeGreaterThan(0);
    });
  });

  it("a property-scoped agent does not", async () => {
    await inRollback(async (client) => {
      await seedEmail(client);
      await asUser(client, USER.scopedAgent);
      const { rows } = await client.query("select id from public.inbound_application_emails");
      expect(rows).toHaveLength(0);
    });
  });

  it("a tenant does not", async () => {
    await inRollback(async (client) => {
      await seedEmail(client);
      await asUser(client, USER.tenant);
      const { rows } = await client.query("select id from public.inbound_application_emails");
      expect(rows).toHaveLength(0);
    });
  });
});
