import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission, requireVisibility } from "../../lib/access.js";
import { notFound, unprocessable } from "../../lib/errors.js";

/**
 * Charges, payments and allocation.
 *
 * THE APP IS THE LEDGER, NEVER THE WALLET. Nothing here initiates a transfer,
 * holds a balance or talks to a processor. Recording a payment means recording
 * that money already arrived somewhere else.
 *
 * MANUAL RECORDING MUST BE AS FAST AS CARD. Most Nigerian rent arrives by
 * transfer or cash, so recording a payment and allocating it across charges is
 * ONE request and ONE transaction — not a create followed by an allocate that
 * can half-fail and leave money unapplied.
 *
 * Amounts arrive as decimal STRINGS and are passed to Postgres as strings, so
 * they never become a JS number anywhere in this file. The database's numeric
 * arithmetic and its CHECK constraints are the authority on whether a split
 * adds up.
 */

const params = z.object({ organisationId: z.string().uuid() });

// A decimal string with at most 4 places, matching numeric(20,4). Parsing to a
// float to validate would defeat the purpose of carrying it as a string.
const decimal = z
  .string()
  .regex(/^\d{1,16}(\.\d{1,4})?$/, "Expected a positive decimal amount, e.g. 450000 or 1850.50")
  .refine((v) => Number(v) > 0, "Amount must be greater than zero.");

const recordPaymentBody = z.object({
  tenancyId: z.string().uuid(),
  amount: decimal,
  currency: z.enum(["NGN", "USD"]),
  receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  method: z.enum(["card", "transfer", "cash", "ussd", "pos", "ach"]),
  reference: z.string().trim().min(1).max(120),
  note: z.string().max(1000).optional(),
  proofStoragePath: z.string().max(500).optional(),
  /** Explicit split. Omit and pass `autoAllocate` to fill oldest first. */
  allocations: z.array(z.object({ chargeId: z.string().uuid(), amount: decimal })).optional(),
  autoAllocate: z.boolean().default(false),
});

export async function moneyRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------- charges

  app.get(
    "/organisations/:organisationId/charges",
    {
      schema: {
        params,
        querystring: z.object({
          status: z.enum(["due", "part_paid", "paid", "overdue"]).optional(),
          tenancyId: z.string().uuid().optional(),
        }),
        response: { 200: z.object({ charges: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "payment.view");

        const { rows } = await client.query(
          `
          select cb.id, cb.tenancy_id, cb.kind, cb.label,
                 cb.amount::text as amount, cb.currency, cb.due_date,
                 cb.outstanding_amount::text as outstanding_amount,
                 cb.status, cb.days_late, cb.refundable,
                 p.name as property_name, pa.name as tenant_name
          from public.charge_balances cb
          join public.tenancies t  on t.id = cb.tenancy_id
          join public.properties p on p.id = t.property_id
          join public.parties pa   on pa.id = t.party_id
          where ($1::text is null or cb.status = $1::public.charge_status)
            and ($2::uuid is null or cb.tenancy_id = $2)
          order by cb.due_date desc
          limit 500
          `,
          [request.query.status ?? null, request.query.tenancyId ?? null],
        );

        return {
          charges: rows.map((c) => ({
            id: c.id,
            tenancyId: c.tenancy_id,
            kind: c.kind,
            label: c.label,
            amount: { amount: c.amount, currency: c.currency },
            outstanding: { amount: c.outstanding_amount, currency: c.currency },
            dueDate: c.due_date,
            status: c.status,
            daysLate: c.days_late,
            refundable: c.refundable,
            propertyName: c.property_name,
            tenantName: c.tenant_name,
          })),
        };
      });
    },
  );

  // ------------------------------------------------------------- record payment

  app.post(
    "/organisations/:organisationId/payments",
    {
      schema: {
        params,
        body: recordPaymentBody,
        response: { 201: z.object({ id: z.string().uuid(), allocated: z.number().int() }) },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "payment.record");

        // Confirms the tenancy is one this caller can actually reach: RLS
        // filters it, so a tenancy outside their scope simply is not found.
        const tenancy = await client.query<{ id: string; party_id: string }>(
          "select id, party_id, rent_currency from public.tenancies where id = $1",
          [body.tenancyId],
        );
        const tenancyRow = tenancy.rows[0];
        if (!tenancyRow) throw notFound("Tenancy");

        const inserted = await client.query<{ id: string }>(
          `
          insert into public.payments
            (organisation_id, tenancy_id, party_id, amount, currency, received_on,
             method, reference, note, proof_storage_path, recorded_by)
          values ($1, $2, $3, $4::numeric, $5, $6::date, $7, $8, $9, $10, $11)
          returning id
          `,
          [
            organisationId,
            body.tenancyId,
            tenancyRow.party_id,
            body.amount,
            body.currency,
            body.receivedOn,
            body.method,
            body.reference,
            body.note ?? null,
            body.proofStoragePath ?? null,
            auth.id,
          ],
        );
        const insertedRow = inserted.rows[0];
        if (!insertedRow) throw unprocessable("The payment could not be recorded.");
        const paymentId = insertedRow.id;

        const splits: Array<{ chargeId: string; amount: string }> = [...(body.allocations ?? [])];

        if (body.autoAllocate && splits.length === 0) {
          // Oldest first, same currency only. The arithmetic is done by
          // Postgres in numeric so nothing rounds through a JS float.
          const open = await client.query<{ id: string; outstanding_amount: string }>(
            `
            select cb.id, cb.outstanding_amount::text as outstanding_amount
            from public.charge_balances cb
            where cb.tenancy_id = $1
              and cb.currency = $2
              and cb.status <> 'paid'
            order by cb.due_date, cb.label
            `,
            [body.tenancyId, body.currency],
          );

          let remaining = body.amount;

          for (const charge of open.rows) {
            const { rows } = await client.query<{ take: string; left: string }>(
              `select least($1::numeric, $2::numeric)::text          as take,
                      greatest($1::numeric - $2::numeric, 0)::text   as left`,
              [remaining, charge.outstanding_amount],
            );
            const step = rows[0];
            if (!step || Number(step.take) <= 0) break;

            splits.push({ chargeId: charge.id, amount: step.take });
            remaining = step.left;
            if (Number(remaining) <= 0) break;
          }
        }

        for (const split of splits) {
          await client.query(
            `
            insert into public.allocations
              (organisation_id, payment_id, charge_id, amount, created_by)
            values ($1, $2, $3, $4::numeric, $5)
            `,
            [organisationId, paymentId, split.chargeId, split.amount, auth.id],
          );
        }

        return { id: paymentId, allocated: splits.length };
      });

      return reply.status(201).send(result);
    },
  );

  // ------------------------------------------------------------- void

  app.post(
    "/organisations/:organisationId/payments/:paymentId/void",
    {
      schema: {
        params: params.extend({ paymentId: z.string().uuid() }),
        body: z.object({ reason: z.string().trim().min(3).max(500) }),
        response: { 200: z.object({ id: z.string().uuid(), voided: z.literal(true) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, paymentId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        // A separate permission from payment.record on purpose: the person who
        // records a payment must not be able to silently unrecord it.
        requirePermission(context, "payment.void");

        const { rows } = await client.query<{ id: string }>(
          `
          update public.payments
          set voided_at = now(), voided_by = $2, void_reason = $3
          where id = $1 and voided_at is null
          returning id
          `,
          [paymentId, auth.id, request.body.reason],
        );

        const voidedRow = rows[0];
        if (!voidedRow) {
          // Either it does not exist, is out of scope, or is already void.
          // Re-voiding is not an error worth distinguishing to the caller.
          const exists = await client.query("select 1 from public.payments where id = $1", [
            paymentId,
          ]);
          if (exists.rows.length === 0) throw notFound("Payment");
          throw unprocessable("That payment has already been voided.");
        }

        // The trigger in 0009 recomputes every charge this payment touched, so
        // balances are correct the moment this transaction commits.
        return { id: voidedRow.id, voided: true as const };
      });
    },
  );

  // ------------------------------------------------------------- dashboard

  app.get(
    "/organisations/:organisationId/dashboard",
    { schema: { params, response: { 200: z.any() } } },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth, organisationId);

        // Every figure below is filtered by RLS, so a scoped agent's dashboard
        // counts only what they can reach. Counts that ignored scope would
        // leak the shape of the portfolio even while hiding the rows.
        const owed = await client.query(
          `select cb.currency, sum(cb.outstanding_amount)::text as amount
           from public.charge_balances cb where cb.status <> 'paid'
           group by cb.currency`,
        );

        const overdue = await client.query(
          `select cb.currency, sum(cb.outstanding_amount)::text as amount
           from public.charge_balances cb where cb.status = 'overdue'
           group by cb.currency`,
        );

        /**
         * MONEY IN, THIS MONTH — AND THE TWO DIFFERENT TRUE ANSWERS TO THAT.
         *
         * This card reports CASH RECEIVED: every non-voided payment banked this
         * month, at face value. The Accounting income statement reports
         * something else and is also right — INCOME RECOGNISED, meaning only
         * the portion of those payments actually allocated against a charge.
         *
         * The two diverge by whatever is sitting as unapplied credit, and they
         * diverged spectacularly in testing: a payment recorded far in excess of
         * the tenant's outstanding charge put ~$100M on this card and $1,850 on
         * the income statement, for the same month, on two screens of the same
         * product. Neither figure was wrong; nothing on either screen explained
         * the other.
         *
         * Collapsing them into one number would have meant breaking one of the
         * two. A manager asking "what came in?" means the bank. An accountant
         * asking "what did we earn?" means the charges. So both survive, and the
         * split is returned alongside so the card can show its own working:
         *
         *     cash received  −  unapplied  =  the income statement's figure
         *
         * `applied` is deliberately computed from allocations against THESE
         * payments — the same join the income statement uses — rather than
         * approximated, so the identity above holds exactly rather than nearly.
         */
        const collected = await client.query(
          `select p.currency,
                  sum(p.amount)::text as amount,
                  coalesce(sum(alloc.applied), 0)::text as applied_amount,
                  (sum(p.amount) - coalesce(sum(alloc.applied), 0))::text as unapplied_amount
           from public.payments p
           left join lateral (
             select sum(a.amount) as applied
             from public.allocations a
             where a.payment_id = p.id
           ) alloc on true
           where p.voided_at is null and p.received_on >= date_trunc('month', current_date)
           group by p.currency`,
        );

        const expiring = await client.query(
          `select t.id, t.start_date, t.end_date, (t.end_date - current_date) as days_remaining,
                  t.rent_amount::text as rent_amount, t.rent_currency, t.rent_cycle,
                  p.name as property_name, u.label as unit_label, pa.name as tenant_name,
                  -- The dashboard stacks a rent timeline for each of these, so
                  -- the segments travel with the row rather than costing one
                  -- extra request per expiring tenancy.
                  coalesce((
                    select json_agg(json_build_object(
                      'id',          cb.id,
                      'label',       cb.label,
                      'periodStart', cb.period_start,
                      'periodEnd',   cb.period_end,
                      'amount',      json_build_object('amount', cb.amount::text, 'currency', cb.currency),
                      'outstanding', json_build_object('amount', cb.outstanding_amount::text, 'currency', cb.currency),
                      'status',      cb.status,
                      'daysLate',    cb.days_late
                    ) order by cb.period_start)
                    from public.charge_balances cb
                    where cb.tenancy_id = t.id
                      and cb.kind = 'rent'
                      and cb.period_start is not null
                      and cb.period_end is not null
                  ), '[]'::json) as timeline
           from public.tenancies t
           join public.properties p on p.id = t.property_id
           join public.units u on u.id = t.unit_id
           join public.parties pa on pa.id = t.party_id
           where t.status in ('active','expiring')
             and t.end_date between current_date and current_date + 120
           order by t.end_date`,
        );

        const counts = await client.query(
          `select
             (select count(*) from public.work_orders
               where status in ('open','assigned','in_progress'))::int as open_work_orders,
             (select count(*) from public.applications
               where status in ('submitted','in_review'))::int as applications_awaiting,
             (select count(*) from public.compliance_tasks
               where status in ('not_started','in_progress')
                 and due_date is not null and due_date < current_date)::int as compliance_overdue,
             (select count(*) from public.properties where archived_at is null)::int as properties,
             (select count(*) from public.units where archived_at is null)::int as units,
             (select count(*) from public.units where status = 'occupied')::int as occupied,
             -- The first-run checklist asks four questions: is there a
             -- property, a unit, a tenancy, and has money been recorded. The
             -- first two were already counted; these are the other two.
             (select count(*) from public.tenancies)::int as tenancies,
             (select count(*) from public.payments where voided_at is null)::int as payments`,
        );

        return {
          owed: owed.rows,
          overdue: overdue.rows,
          collectedThisMonth: collected.rows.map((row) => ({
            currency: row.currency,
            amount: row.amount,
            appliedAmount: row.applied_amount,
            unappliedAmount: row.unapplied_amount,
          })),
          expiringTenancies: expiring.rows.map((t) => ({
            id: t.id,
            startDate: t.start_date,
            endDate: t.end_date,
            timeline: t.timeline,
            daysRemaining: t.days_remaining,
            rent: { amount: t.rent_amount, currency: t.rent_currency },
            rentCycle: t.rent_cycle,
            propertyName: t.property_name,
            unitLabel: t.unit_label,
            tenantName: t.tenant_name,
          })),
          counts: counts.rows[0] ?? {
            open_work_orders: 0,
            applications_awaiting: 0,
            compliance_overdue: 0,
            properties: 0,
            units: 0,
            occupied: 0,
          },
        };
      });
    },
  );

  // ------------------------------------------------------------- the receipt

  /**
   * Everything a receipt needs, in one request.
   *
   * A RECEIPT IS THE ONE ARTIFACT A TENANT KEEPS. It gets forwarded to a
   * spouse, shown to a landlord, and produced two years later in a dispute, so
   * it has to stand alone: the organisation's own identity at the top, an
   * itemised breakdown of exactly what the money settled, and a reference in a
   * form a person can read down a phone line.
   *
   * The ITEMISATION is the point. "₦5,175,000 received" tells a tenant nothing;
   * "₦4,500,000 rent for 2026, ₦450,000 agency fee, ₦225,000 legal fee" is what
   * makes it a record rather than a number. Allocations are the source of that,
   * which is why a payment with none says so plainly instead of implying the
   * money was applied.
   *
   * THE ORGANISATION'S BRAND, NOT OURS. A tenant receiving this sees Ashgrove
   * Estates; that it was produced by Rentroll is not their concern.
   */
  app.get(
    "/organisations/:organisationId/payments/:paymentId/receipt",
    {
      schema: {
        params: params.extend({ paymentId: z.string().uuid() }),
        response: { 200: z.any() },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, paymentId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        // A tenant may fetch their OWN receipt, so this is the visibility floor
        // rather than a staff-only permission. RLS decides whose rows these are.
        requireVisibility(context, "payment.view");

        const { rows } = await client.query(
          `
          select p.id, p.amount::text as amount, p.currency, p.received_on,
                 p.method, p.reference, p.note, p.voided_at, p.void_reason,
                 pa.name as tenant_name, pa.email as tenant_email,
                 prop.name as property_name, prop.address_line, prop.city,
                 prop.jurisdiction_code,
                 u.label as unit_label,
                 o.name as org_name, o.legal_name, o.logo_url, o.brand_color,
                 o.support_email, o.support_phone,
                 recorder.name as recorded_by_name,
                 coalesce((
                   select json_agg(json_build_object(
                     'label',       c.label,
                     'kind',        c.kind,
                     'amount',      a.amount::text,
                     'periodStart', c.period_start,
                     'periodEnd',   c.period_end,
                     'refundable',  c.refundable
                   ) order by c.due_date, c.label)
                   from public.allocations a
                   join public.charges c on c.id = a.charge_id
                   where a.payment_id = p.id
                 ), '[]'::json) as items
          from public.payments p
          join public.tenancies t   on t.id = p.tenancy_id
          join public.parties pa    on pa.id = p.party_id
          join public.properties prop on prop.id = t.property_id
          join public.units u       on u.id = t.unit_id
          join public.organisations o on o.id = p.organisation_id
          left join public.users recorder on recorder.id = p.recorded_by
          where p.id = $1
          `,
          [paymentId],
        );

        const row = rows[0];
        if (!row) throw notFound("Payment");

        // A licence badge, where the organisation holds a current one. Same
        // signal the public application form carries.
        const licence = await client.query(
          `select body, registration_number
             from public.organisation_licences
            where organisation_id = $1 and expires_on >= current_date
            limit 1`,
          [organisationId],
        );

        return {
          receipt: {
            paymentId: row.id,
            reference: row.reference,
            amount: { amount: row.amount, currency: row.currency },
            receivedOn: row.received_on,
            method: row.method,
            note: row.note,
            // A VOID IS AN EVENT, NOT A DELETION. The receipt still renders, and
            // says clearly that it no longer stands — a tenant holding a
            // forwarded copy must be able to tell.
            voided: row.voided_at !== null,
            voidReason: row.void_reason,
            items: row.items,
            recordedByName: row.recorded_by_name,
          },
          tenant: { name: row.tenant_name, email: row.tenant_email },
          property: {
            name: row.property_name,
            addressLine: row.address_line,
            city: row.city,
            unitLabel: row.unit_label,
            jurisdictionCode: row.jurisdiction_code,
          },
          organisation: {
            name: row.org_name,
            legalName: row.legal_name,
            logoUrl: row.logo_url,
            brandColor: row.brand_color,
            supportEmail: row.support_email,
            supportPhone: row.support_phone,
            licence: licence.rows[0]
              ? {
                  body: licence.rows[0].body,
                  registrationNumber: licence.rows[0].registration_number,
                }
              : null,
          },
        };
      });
    },
  );
}
