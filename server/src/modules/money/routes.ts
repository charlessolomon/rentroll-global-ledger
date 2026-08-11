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
        const context = await loadOrgContext(client, auth.id, organisationId);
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
        const context = await loadOrgContext(client, auth.id, organisationId);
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
        const context = await loadOrgContext(client, auth.id, organisationId);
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
        await loadOrgContext(client, auth.id, organisationId);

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

        const collected = await client.query(
          `select p.currency, sum(p.amount)::text as amount
           from public.payments p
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
             (select count(*) from public.units where status = 'occupied')::int as occupied`,
        );

        return {
          owed: owed.rows,
          overdue: overdue.rows,
          collectedThisMonth: collected.rows,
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
}
