import { withElevated } from "../lib/db.js";
import { notificationProvider, render, type Channel } from "../lib/notify.js";

/**
 * THE NOTIFICATION OUTBOX.
 *
 * Two halves that never run in the same breath:
 *
 *   SCHEDULE — walk the portfolio, work out what is due to be told to whom, and
 *              INSERT rows into `notifications` with state 'queued'. Sends
 *              nothing.
 *   DRAIN    — take queued rows whose time has come, hand each to the provider,
 *              and record what happened. Decides nothing.
 *
 * Splitting them is what makes the thing safe to run repeatedly. Scheduling is
 * idempotent because of the table's own constraint —
 * `unique (alert_key, subject_type, subject_id, channel, destination)` — so the
 * ladder can be recomputed every hour and a tenant is told once. Draining is
 * safe because a row is claimed before it is sent.
 *
 * THE LADDER DIFFERS BY RENT CYCLE, and that is the whole reason this is not a
 * single "7 days before" rule. A Lagos tenant owing ₦4,500,000 once a year
 * cannot be told a week out — they need 90 and 60 days to assemble the money. A
 * Houston tenant paying $1,850 monthly out of a salary needs 14 and 3. Getting
 * this wrong is not a missed email; it is a tenant who cannot pay.
 *
 * Elevated throughout, with reason: this is a cron process acting as nobody. It
 * has no membership and no JWT, so RLS cannot express what it may see — it must
 * read every organisation's due charges to notify them. It writes only to
 * `notifications`, and every row it writes carries the organisation it belongs
 * to.
 */

const ELEVATED_REASON =
  "The notification worker runs on a schedule as no user. It holds no membership " +
  "and no JWT, so RLS cannot scope it; it must read due charges across every " +
  "organisation to schedule their reminders. It writes only to public.notifications, " +
  "and every row carries the organisation it was derived from.";

/** Days before the due date, by rent cycle. Annual rent needs a long runway. */
const RENT_LADDER: Record<string, number[]> = {
  annual: [90, 60, 30, 7],
  biannual: [60, 30, 7],
  quarterly: [30, 14, 7],
  monthly: [14, 3],
};

/** Days before the term ends. */
const EXPIRY_LADDER = [120, 90, 60];

/** Days before a compliance deadline. */
const COMPLIANCE_LADDER = [30, 7];

/** Hours after an application went quiet. */
const APPLICATION_LADDER = [24, 72];

export interface ScheduleResult {
  rentReminders: number;
  expiryReminders: number;
  complianceReminders: number;
  applicationReminders: number;
}

/**
 * Work out everything that should be told to somebody, and queue it.
 *
 * Safe to run as often as you like. Every insert is `on conflict do nothing`
 * against the table's idempotency constraint, so a second run in the same hour
 * queues nothing new.
 */
export async function scheduleNotifications(): Promise<ScheduleResult> {
  return withElevated(
    // userId null: this is a scheduled process acting as nobody, which is
    // exactly what the audit trail should record.
    { userId: null, requestId: `cron-schedule-${Date.now()}` },
    async (client) => {
      const result: ScheduleResult = {
        rentReminders: 0,
        expiryReminders: 0,
        complianceReminders: 0,
        applicationReminders: 0,
      };

      // ---------------------------------------------------------------- rent
      //
      // One statement per rung. The ladder is chosen by the TENANCY's cycle, so
      // an annual and a monthly tenancy in the same organisation get different
      // rungs from the same run.

      for (const [cycle, days] of Object.entries(RENT_LADDER)) {
        for (const offset of days) {
          const { rowCount } = await client.query(
            `
            insert into public.notifications
              (organisation_id, alert_key, channel, subject_type, subject_id,
               party_id, destination, rendered_subject, rendered_body, scheduled_for)
            select
              c.organisation_id,
              $1::text,
              t.channel::public.notification_channel,
              'charge',
              cb.id,
              pa.id,
              case t.channel when 'email' then pa.email else pa.phone end,
              t.subject,
              t.body,
              now()
            from public.charge_balances cb
            join public.charges c    on c.id = cb.id
            join public.tenancies te on te.id = cb.tenancy_id
            join public.parties pa   on pa.id = te.party_id
            join public.properties p on p.id = te.property_id
            -- The template in force: the organisation's own row if it has one,
            -- else the platform default. Same distinct-on shape as the API.
            cross join lateral (
              select distinct on (nt.channel)
                     nt.channel, nt.subject, nt.body
              from public.notification_templates nt
              where nt.alert_key = $1::text
                and nt.enabled
                and (nt.organisation_id = c.organisation_id or nt.organisation_id is null)
              order by nt.channel, nt.organisation_id nulls last
            ) t
            where cb.status <> 'paid'
              and cb.kind = 'rent'
              and te.rent_cycle = $2::public.rent_cycle
              and cb.due_date = current_date + $3::int
              -- No destination, no notification. Queuing a row we know cannot
              -- be delivered just fills the table with permanent failures.
              and coalesce(
                    case t.channel when 'email' then pa.email::text else pa.phone end,
                    '') <> ''
            on conflict do nothing
            `,
            [`rent_due_${offset}`, cycle, offset],
          );
          result.rentReminders += rowCount ?? 0;
        }
      }

      // ------------------------------------------------------------- expiry

      for (const offset of EXPIRY_LADDER) {
        const { rowCount } = await client.query(
          `
          insert into public.notifications
            (organisation_id, alert_key, channel, subject_type, subject_id,
             party_id, destination, rendered_subject, rendered_body, scheduled_for)
          select
            te.organisation_id, $1::text, t.channel::public.notification_channel,
            'tenancy', te.id, pa.id,
            case t.channel when 'email' then pa.email else pa.phone end,
            t.subject, t.body, now()
          from public.tenancies te
          join public.parties pa on pa.id = te.party_id
          cross join lateral (
            select distinct on (nt.channel) nt.channel, nt.subject, nt.body
            from public.notification_templates nt
            where nt.alert_key = $1::text and nt.enabled
              and (nt.organisation_id = te.organisation_id or nt.organisation_id is null)
            order by nt.channel, nt.organisation_id nulls last
          ) t
          where te.status in ('active','expiring')
            and te.end_date = current_date + $2::int
            and coalesce(
                  case t.channel when 'email' then pa.email::text else pa.phone end,
                  '') <> ''
          on conflict do nothing
          `,
          [`tenancy_expiring_${offset}`, offset],
        );
        result.expiryReminders += rowCount ?? 0;
      }

      // --------------------------------------------------------- compliance
      //
      // These go to the STAFF, not the tenant — a stamp duty deadline is the
      // agent's problem. Destination is the organisation's support address.

      for (const offset of COMPLIANCE_LADDER) {
        const { rowCount } = await client.query(
          `
          insert into public.notifications
            (organisation_id, alert_key, channel, subject_type, subject_id,
             destination, rendered_subject, rendered_body, scheduled_for)
          select
            ct.organisation_id, $1::text, 'email', 'compliance_task', ct.id,
            o.support_email, t.subject, t.body, now()
          from public.compliance_tasks ct
          join public.organisations o on o.id = ct.organisation_id
          cross join lateral (
            select distinct on (nt.channel) nt.channel, nt.subject, nt.body
            from public.notification_templates nt
            where nt.alert_key = $1::text and nt.enabled and nt.channel = 'email'
              and (nt.organisation_id = ct.organisation_id or nt.organisation_id is null)
            order by nt.channel, nt.organisation_id nulls last
          ) t
          where ct.status in ('not_started','in_progress')
            and ct.due_date = current_date + $2::int
            and coalesce(o.support_email::text, '') <> ''
          on conflict do nothing
          `,
          [`compliance_due_${offset}`, offset],
        );
        result.complianceReminders += rowCount ?? 0;
      }

      // -------------------------------------------------------- applications
      //
      // An abandoned application is worth one nudge and then one more. Hours,
      // not days — someone who stopped half way is still in the market today.

      for (const hours of APPLICATION_LADDER) {
        const { rowCount } = await client.query(
          `
          insert into public.notifications
            (organisation_id, alert_key, channel, subject_type, subject_id,
             party_id, destination, rendered_subject, rendered_body, scheduled_for)
          select
            a.organisation_id, $1::text, 'email', 'application', a.id, pa.id,
            pa.email, t.subject, t.body, now()
          from public.applications a
          join public.parties pa on pa.id = a.party_id
          cross join lateral (
            select distinct on (nt.channel) nt.channel, nt.subject, nt.body
            from public.notification_templates nt
            where nt.alert_key = $1::text and nt.enabled and nt.channel = 'email'
              and (nt.organisation_id = a.organisation_id or nt.organisation_id is null)
            order by nt.channel, nt.organisation_id nulls last
          ) t
          where a.status = 'incomplete'
            and a.updated_at < now() - ($2::int * interval '1 hour')
            and a.updated_at > now() - ($2::int * interval '1 hour') - interval '1 hour'
            and coalesce(pa.email::text, '') <> ''
          on conflict do nothing
          `,
          [`application_incomplete_${hours}`, hours],
        );
        result.applicationReminders += rowCount ?? 0;
      }

      return result;
    },
    ELEVATED_REASON,
  );
}

export interface DrainResult {
  attempted: number;
  sent: number;
  failed: number;
}

/**
 * Send what is queued and due.
 *
 * A row is CLAIMED before it is sent — `for update skip locked` plus a state
 * flip in the same statement — so two workers running at once cannot send the
 * same reminder twice. `skip locked` rather than a plain lock so the second
 * worker picks up different rows instead of blocking behind the first.
 *
 * A permanent failure (no destination, malformed address) is marked failed and
 * never retried; a transient one is returned to the queue with its attempt
 * count incremented, and stops being retried after five.
 */
export async function drainNotifications(
  limit = 100,
  onlyIds: readonly string[] | null = null,
): Promise<DrainResult> {
  const provider = notificationProvider();

  return withElevated(
    { userId: null, requestId: `cron-drain-${Date.now()}` },
    async (client) => {
      const { rows } = await client.query<{
        id: string;
        channel: Channel;
        destination: string;
        rendered_subject: string | null;
        rendered_body: string;
        alert_key: string;
        subject_type: string;
        subject_id: string;
        tenant_name: string | null;
        property_name: string | null;
        unit_label: string | null;
        organisation_name: string | null;
        support_phone: string | null;
        amount: string | null;
        currency: string | null;
        due_date: string | null;
        end_date: string | null;
      }>(
        `
        -- Claim, then enrich. RETURNING cannot carry its own FROM clause, so
        -- the claim is a data-modifying CTE and the joins that resolve the
        -- placeholders happen in the outer SELECT.
        with candidate as (
          select n.id
          from public.notifications n
          where n.state = 'queued'
            and n.scheduled_for <= now()
            and n.attempts < 5
            and ($2::uuid[] is null or n.id = any($2::uuid[]))
          order by n.scheduled_for
          limit $1
          -- skip locked, not a plain lock: a second worker takes DIFFERENT rows
          -- rather than queueing behind this one.
          for update skip locked
        ),
        claimed as (
          update public.notifications n
             set state = 'sending', attempts = n.attempts + 1
            from candidate
           where n.id = candidate.id
          returning n.id
        )
        select
          n.id, n.channel, n.destination, n.rendered_subject, n.rendered_body,
          n.alert_key, n.subject_type, n.subject_id,
          pa.name as tenant_name,
          o.name as organisation_name,
          o.support_phone,
          -- Resolved at SEND time, not at schedule time: a tenant who part-paid
          -- yesterday is told today's figure, not last month's.
          cb.outstanding_amount::text as amount,
          cb.currency,
          cb.due_date::text as due_date,
          te.end_date::text as end_date,
          p.name as property_name,
          u.label as unit_label
        from claimed
        join public.notifications n on n.id = claimed.id
        join public.organisations o on o.id = n.organisation_id
        left join public.parties pa on pa.id = n.party_id
        left join public.charge_balances cb
               on n.subject_type = 'charge' and cb.id = n.subject_id
        left join public.tenancies te
               on te.id = coalesce(
                    cb.tenancy_id,
                    case when n.subject_type = 'tenancy' then n.subject_id end)
        left join public.properties p on p.id = te.property_id
        left join public.units u      on u.id = te.unit_id
`,
        [limit, onlyIds && onlyIds.length > 0 ? [...onlyIds] : null],
      );

      let sent = 0;
      let failed = 0;

      for (const row of rows) {
        const values: Record<string, string | null> = {
          tenant_name: row.tenant_name,
          property: row.property_name,
          unit: row.unit_label,
          organisation_name: row.organisation_name,
          support_phone: row.support_phone,
          amount:
            row.amount && row.currency
              ? `${row.currency === "NGN" ? "₦" : "$"}${Number(row.amount).toLocaleString("en-US")}`
              : null,
          due_date: row.due_date,
          end_date: row.end_date,
        };

        const body = render(row.rendered_body, values);
        const subject = row.rendered_subject ? render(row.rendered_subject, values) : null;

        const result = await provider.send({
          channel: row.channel,
          destination: row.destination,
          subject,
          body,
          // The idempotency key the table already enforces, reused so a
          // provider that supports one agrees with us about what is a duplicate.
          reference: `${row.alert_key}:${row.subject_type}:${row.subject_id}:${row.channel}`,
        });

        if (result.delivered) {
          await client.query(
            `update public.notifications
                set state = 'sent', sent_at = now(), provider_reference = $2,
                    rendered_subject = $3, rendered_body = $4, last_error = null
              where id = $1`,
            [row.id, result.providerReference, subject, body],
          );
          sent += 1;
        } else {
          // A message that can never work is retired now rather than occupying
          // the queue for five more passes.
          //
          // The ADAPTER decides this, because only it can tell an invalid
          // number from a provider outage. The wording match survives as a
          // fallback for an adapter that does not set the flag; it used to be
          // the whole test, which silently made every real provider's hard
          // failures look transient.
          const permanent =
            result.permanent ?? /not a usable|No destination/i.test(result.error ?? "");
          await client.query(
            `update public.notifications
                set state = case when $2 then 'failed'::public.notification_state
                                 else 'queued'::public.notification_state end,
                    last_error = $3,
                    scheduled_for = case when $2 then scheduled_for
                                         else now() + interval '15 minutes' end
              where id = $1`,
            [row.id, permanent, result.error ?? "Unknown delivery failure."],
          );
          failed += 1;
        }
      }

      return { attempted: rows.length, sent, failed };
    },
    ELEVATED_REASON,
  );
}
