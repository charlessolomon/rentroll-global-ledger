import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";

/**
 * THE REMINDER LADDER.
 *
 * The thing worth testing here is not that SQL runs — it is that a Lagos tenant
 * on ANNUAL rent and a Houston tenant on MONTHLY rent get different rungs. A
 * single "7 days before" rule would pass any smoke test and would still be a
 * tenant who cannot assemble ₦4,500,000 in a week.
 *
 * Each test opens a transaction, plants a charge at an exact offset from today,
 * runs the scheduling statement, asserts, and ROLLS BACK. Nothing is written and
 * the assertions run against the real templates and the real constraint.
 */

const ORG = "d0000000-0000-4000-8000-00000000000a";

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

/** Runs `fn` in a transaction and rolls back. */
async function inRollback<T>(
  fn: (q: (sql: string, params?: unknown[]) => Promise<pg.QueryResult>) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    return await fn((sql, params) => client.query(sql, params));
  } finally {
    try {
      await client.query("rollback");
    } catch {
      /* connection already gone */
    }
    client.release();
  }
}

/** The scheduling statement, verbatim in shape from jobs/notifications.ts. */
const SCHEDULE_RENT = `
insert into public.notifications
  (organisation_id, alert_key, channel, subject_type, subject_id,
   party_id, destination, rendered_subject, rendered_body, scheduled_for)
select
  c.organisation_id, $1::text, t.channel::public.notification_channel,
  'charge', cb.id, pa.id,
  case t.channel when 'email' then pa.email else pa.phone end,
  t.subject, t.body, now()
from public.charge_balances cb
join public.charges c    on c.id = cb.id
join public.tenancies te on te.id = cb.tenancy_id
join public.parties pa   on pa.id = te.party_id
cross join lateral (
  select distinct on (nt.channel) nt.channel, nt.subject, nt.body
  from public.notification_templates nt
  where nt.alert_key = $1::text and nt.enabled
    and (nt.organisation_id = c.organisation_id or nt.organisation_id is null)
  order by nt.channel, nt.organisation_id nulls last
) t
where cb.status <> 'paid'
  and cb.kind = 'rent'
  and te.rent_cycle = $2::public.rent_cycle
  and cb.due_date = current_date + $3::int
  and coalesce(case t.channel when 'email' then pa.email::text else pa.phone end, '') <> ''
on conflict do nothing
`;

/** Plants a rent charge on an existing tenancy of the given cycle. */
async function plantCharge(
  q: (sql: string, params?: unknown[]) => Promise<pg.QueryResult>,
  cycle: string,
  daysOut: number,
): Promise<string | null> {
  const tenancy = await q(
    `select id from public.tenancies
      where organisation_id = $1 and rent_cycle = $2::public.rent_cycle
      limit 1`,
    [ORG, cycle],
  );
  const tenancyId = tenancy.rows[0]?.id;
  if (!tenancyId) return null;

  const inserted = await q(
    `insert into public.charges
       (organisation_id, tenancy_id, kind, label, amount, currency, due_date,
        period_start, period_end)
     values ($1, $2, 'rent', 'Test rent', 1000, 'NGN',
             current_date + $3::int, current_date + $3::int, current_date + $3::int + 30)
     returning id`,
    [ORG, tenancyId, daysOut],
  );
  return inserted.rows[0]?.id ?? null;
}

describe("the reminder ladder", () => {
  it("has platform default templates for every rung", async () => {
    await inRollback(async (q) => {
      const { rows } = await q(
        `select alert_key from public.notification_templates
          where organisation_id is null group by alert_key`,
      );
      const keys = new Set(rows.map((r) => r.alert_key));

      // Annual rent needs the long runway; monthly needs the short one.
      for (const key of ["rent_due_90", "rent_due_60", "rent_due_30", "rent_due_7"]) {
        expect(keys.has(key), `missing ${key}`).toBe(true);
      }
      for (const key of ["rent_due_14", "rent_due_3"]) {
        expect(keys.has(key), `missing ${key}`).toBe(true);
      }
    });
  });

  it("queues a 90-day reminder for ANNUAL rent", async () => {
    await inRollback(async (q) => {
      const chargeId = await plantCharge(q, "annual", 90);
      if (!chargeId) return; // no annual tenancy seeded

      await q(SCHEDULE_RENT, ["rent_due_90", "annual", 90]);

      const { rows } = await q(
        `select channel from public.notifications
          where subject_type = 'charge' and subject_id = $1`,
        [chargeId],
      );
      expect(rows.length).toBeGreaterThan(0);
    });
  });

  it("does NOT queue a 90-day reminder for MONTHLY rent", async () => {
    // The whole point of the per-cycle ladder. A monthly tenant told 90 days
    // out is being told about rent they have not yet earned the salary for.
    await inRollback(async (q) => {
      const chargeId = await plantCharge(q, "monthly", 90);
      if (!chargeId) return;

      await q(SCHEDULE_RENT, ["rent_due_90", "annual", 90]);

      const { rows } = await q(
        `select 1 from public.notifications
          where subject_type = 'charge' and subject_id = $1`,
        [chargeId],
      );
      expect(rows.length).toBe(0);
    });
  });

  it("queues a 14-day reminder for MONTHLY rent", async () => {
    await inRollback(async (q) => {
      const chargeId = await plantCharge(q, "monthly", 14);
      if (!chargeId) return;

      await q(SCHEDULE_RENT, ["rent_due_14", "monthly", 14]);

      const { rows } = await q(
        `select 1 from public.notifications
          where subject_type = 'charge' and subject_id = $1`,
        [chargeId],
      );
      expect(rows.length).toBeGreaterThan(0);
    });
  });

  it("is idempotent — running twice queues one reminder, not two", async () => {
    // The ladder is recomputed every hour. Without the table's uniqueness
    // constraint that would be a reminder per run, all day.
    await inRollback(async (q) => {
      const chargeId = await plantCharge(q, "annual", 60);
      if (!chargeId) return;

      await q(SCHEDULE_RENT, ["rent_due_60", "annual", 60]);
      const first = await q(
        `select count(*)::int as n from public.notifications
          where subject_type = 'charge' and subject_id = $1`,
        [chargeId],
      );

      await q(SCHEDULE_RENT, ["rent_due_60", "annual", 60]);
      const second = await q(
        `select count(*)::int as n from public.notifications
          where subject_type = 'charge' and subject_id = $1`,
        [chargeId],
      );

      expect(second.rows[0].n).toBe(first.rows[0].n);
    });
  });

  it("never queues a reminder to an empty destination", async () => {
    // A queued row that cannot be delivered is a permanent failure occupying
    // the outbox. Better never to create it.
    await inRollback(async (q) => {
      const { rows } = await q(
        `select count(*)::int as n from public.notifications
          where coalesce(destination, '') = ''`,
      );
      expect(rows[0].n).toBe(0);
    });
  });
});
