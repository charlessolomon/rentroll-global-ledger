import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withElevated } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext } from "../../lib/access.js";
import { conflict, forbidden, notFound, unprocessable } from "../../lib/errors.js";
import { assertInspectionPaths, submissionStatus } from "../../lib/condition-reports.js";

function minorToDecimal(minor: string): string {
  const digits = minor.padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

/**
 * THE TENANT PORTAL.
 *
 * Four things, in the tenant's own words: what I owe, how to pay, my receipts,
 * and report a problem. No "charge", no "arrears", no "tenancy" — the copy
 * lives in the UI, but the shape of these responses is chosen to make that copy
 * possible without the client doing arithmetic on money.
 *
 * A tenant is EXTERNAL and holds `tenancy.view`, `payment.view`,
 * `document.view` and `workorder.view` — enough to read their own record and
 * nothing else. Everything below is filtered by RLS, so a tenant who guesses
 * another tenancy's id gets the same answer as one that does not exist.
 */

const params = z.object({ organisationId: z.string().uuid() });

export async function portalRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  /**
   * Everything the portal shows, in one request.
   *
   * Deliberately not four endpoints. This screen is opened on a phone, often on
   * a poor connection, and four round trips is four chances to show a spinner.
   */
  app.get(
    "/organisations/:organisationId/portal",
    {
      schema: {
        params,
        response: {
          200: z.object({
            tenancies: z.array(z.any()),
            charges: z.array(z.any()),
            payments: z.array(z.any()),
            balances: z.array(z.any()),
            workOrders: z.array(z.any()),
            conditionReports: z.array(z.any()),
            pendingPayments: z.array(z.any()),
            organisation: z.any(),
            /** Currencies this agency can actually collect online today. */
            onlinePaymentCurrencies: z.array(z.string()),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      /**
       * Which currencies this agency can actually take online.
       *
       * ELEVATED, and narrowly so. RLS on organisation_payment_gateways
       * requires `org.settings` — correctly, because those rows hold encrypted
       * credentials and a tenant must never select them. But a tenant DOES
       * need to know whether paying online will work, or the portal has to
       * offer the button always and let it fail, which teaches people the
       * button is unreliable.
       *
       * So this reads one column, `gateway`, and derives a currency from it.
       * Nothing that leaves this block could identify the account behind it.
       * The organisation is the one the caller has already been authorised
       * against by the transaction below.
       */
      const onlinePaymentCurrencies = await withElevated(
        contextFrom(request, organisationId),
        async (client) => {
          const { rows } = await client.query<{ gateway: string }>(
            `select gateway from public.organisation_payment_gateways
              where organisation_id = $1 and active`,
            [organisationId],
          );
          return rows.map((row) => (row.gateway === "paystack" ? "NGN" : "USD"));
        },
        "A tenant needs to know whether online payment is available, and the credential rows are correctly unreadable to them. Only the derived currency leaves this call.",
      );

      const portal = await readAsUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth, organisationId);

        // RLS returns only tenancies this person is the tenant of. No WHERE
        // clause here does that work — if it did, it could be forgotten.
        const tenancies = await client.query(
          `
          select t.id, t.rent_amount::text as rent_amount, t.rent_currency, t.rent_cycle,
                 t.start_date, t.end_date, t.status, t.signed_on,
                 (t.end_date - current_date) as days_remaining,
                 t.deposit_held_amount::text as deposit_amount, t.deposit_held_currency,
                 p.name as property_name, p.address_line, p.city, p.jurisdiction_code,
                 u.label as unit_label,
                 reg.status as registration_status, reg.reference as registration_reference
          from public.tenancies t
          join public.properties p on p.id = t.property_id
          join public.units u      on u.id = t.unit_id
          left join public.tenancy_registrations reg on reg.tenancy_id = t.id
          order by t.end_date desc
          `,
        );

        const charges = await client.query(
          `
          select cb.id, cb.tenancy_id, cb.label, cb.kind,
                 cb.amount::text as amount, cb.currency,
                 cb.outstanding_amount::text as outstanding_amount,
                 cb.due_date, cb.period_start, cb.period_end,
                 cb.status, cb.days_late, cb.refundable
          from public.charge_balances cb
          order by cb.due_date
          `,
        );

        const payments = await client.query(
          `
          select p.id, p.tenancy_id, p.amount::text as amount, p.currency,
                 p.received_on, p.method, p.reference, p.voided_at,
                 coalesce((
                   select json_agg(json_build_object(
                     'chargeId', a.charge_id, 'label', c.label, 'amount', a.amount::text
                   ) order by c.due_date)
                   from public.allocations a
                   join public.charges c on c.id = a.charge_id
                   where a.payment_id = p.id
                 ), '[]'::json) as allocations
          from public.payments p
          where p.voided_at is null
          order by p.received_on desc
          `,
        );

        const balances = await client.query(
          `
          select cb.currency,
                 sum(cb.amount)::text             as billed,
                 sum(cb.allocated_amount)::text   as received,
                 sum(cb.outstanding_amount)::text as outstanding
          from public.charge_balances cb
          where cb.status <> 'paid'
          group by cb.currency
          `,
        );

        const workOrders = await client.query(
          `
          select w.id, w.reference, w.title, w.status, w.urgency, w.reported_on,
                 w.category, u.label as unit_label
          from public.work_orders w
          left join public.units u on u.id = w.unit_id
          order by w.reported_on desc
          limit 20
          `,
        );

        // The tenant sees their AGENT's brand on this screen, not ours.
        const organisation = await client.query(
          `select id, name, logo_url, brand_color, support_email, support_phone
           from public.organisations where id = $1`,
          [organisationId],
        );

        return {
          tenancies: tenancies.rows.map((t) => ({
            id: t.id,
            rent: { amount: t.rent_amount, currency: t.rent_currency },
            rentCycle: t.rent_cycle,
            startDate: t.start_date,
            endDate: t.end_date,
            status: t.status,
            signedOn: t.signed_on,
            daysRemaining: t.days_remaining,
            depositHeld: t.deposit_amount
              ? { amount: t.deposit_amount, currency: t.deposit_held_currency }
              : null,
            propertyName: t.property_name,
            addressLine: t.address_line,
            city: t.city,
            jurisdictionCode: t.jurisdiction_code,
            unitLabel: t.unit_label,
            registrationStatus: t.registration_status,
            registrationReference: t.registration_reference,
          })),
          charges: charges.rows.map((c) => ({
            id: c.id,
            tenancyId: c.tenancy_id,
            label: c.label,
            kind: c.kind,
            amount: { amount: c.amount, currency: c.currency },
            outstanding: { amount: c.outstanding_amount, currency: c.currency },
            dueDate: c.due_date,
            periodStart: c.period_start,
            periodEnd: c.period_end,
            status: c.status,
            daysLate: c.days_late,
            refundable: c.refundable,
          })),
          payments: payments.rows.map((p) => ({
            id: p.id,
            tenancyId: p.tenancy_id,
            amount: { amount: p.amount, currency: p.currency },
            receivedOn: p.received_on,
            method: p.method,
            reference: p.reference,
            allocations: p.allocations,
          })),
          balances: balances.rows,
          workOrders: workOrders.rows.map((w) => ({
            id: w.id,
            reference: w.reference,
            title: w.title,
            status: w.status,
            urgency: w.urgency,
            reportedOn: w.reported_on,
            category: w.category,
            unitLabel: w.unit_label,
          })),
          organisation: organisation.rows[0] ?? null,
          onlinePaymentCurrencies,
        };
      });

      const tenancyIds = portal.tenancies.map((t) => t.id as string);
      const extras = await withElevated(
        contextFrom(request, organisationId),
        async (client) => {
          if (tenancyIds.length === 0) return { conditionReports: [], pendingPayments: [] };
          const { rows: inspectionRows } = await client.query(
            `
            select i.id, i.kind, i.tenancy_id, i.submission_due_on::text as submission_due_on,
                   i.submitted_at, i.submitted_via, i.completed_at,
                   cardinality(i.submission_photo_paths) as photo_count
              from public.inspections i
             where i.organisation_id = $1
               and i.tenancy_id = any($2::uuid[])
               and i.kind in ('move_in', 'move_out')
             order by i.created_at desc
            `,
            [organisationId, tenancyIds],
          );
          const { rows: intentRows } = await client.query(
            `
            select pi.id, pi.tenancy_id, pi.amount_minor::text as amount_minor, pi.currency,
                   pi.created_at, pi.reference
              from public.payment_intents pi
             where pi.organisation_id = $1
               and pi.tenancy_id = any($2::uuid[])
               and pi.state = 'created'
               and pi.created_at > now() - interval '7 days'
             order by pi.created_at desc
            `,
            [organisationId, tenancyIds],
          );
          return {
            conditionReports: inspectionRows.map((row) => ({
              id: row.id,
              kind: row.kind,
              tenancyId: row.tenancy_id,
              dueOn: row.submission_due_on,
              submittedAt: row.submitted_at ? new Date(row.submitted_at).toISOString() : null,
              submittedVia: row.submitted_via,
              photoCount: row.photo_count,
              status: submissionStatus({
                kind: row.kind,
                dueOn: row.submission_due_on,
                submittedAt: row.submitted_at,
              }),
            })),
            pendingPayments: intentRows.map((row) => ({
              id: row.id,
              tenancyId: row.tenancy_id,
              amount: { amount: minorToDecimal(row.amount_minor), currency: row.currency },
              startedAt: new Date(row.created_at).toISOString(),
              reference: row.reference,
            })),
          };
        },
        "Inspections and payment intents are staff-only under RLS. The tenancy ids come from " +
          "the caller's own RLS-filtered read above, and only the tenant's own submission " +
          "status and unconfirmed online payments leave this call.",
      );

      return { ...portal, ...extras };
    },
  );

  app.post(
    "/organisations/:organisationId/portal/condition-reports/:inspectionId",
    {
      schema: {
        params: params.extend({ inspectionId: z.string().uuid() }),
        body: z.object({
          formPath: z.string().min(1).max(400),
          photoPaths: z.array(z.string().min(1).max(400)).min(1).max(20),
        }),
        response: { 200: z.object({ id: z.string().uuid(), status: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, inspectionId } = request.params;
      const body = request.body;

      assertInspectionPaths(organisationId, body.formPath, body.photoPaths);

      const tenancyIds = await readAsUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth, organisationId);
        const { rows } = await client.query<{ id: string }>("select id from public.tenancies");
        return rows.map((row) => row.id);
      });
      if (tenancyIds.length === 0) throw notFound("Condition report");

      return withElevated(
        contextFrom(request, organisationId),
        async (client) => {
          const { rows } = await client.query<{
            kind: string;
            submission_due_on: string | null;
            submitted_at: string | null;
            completed_at: string | null;
          }>(
            `
            select kind, submission_due_on::text as submission_due_on, submitted_at, completed_at
              from public.inspections
             where id = $1 and organisation_id = $2 and tenancy_id = any($3::uuid[])
               and kind in ('move_in', 'move_out')
             for update
            `,
            [inspectionId, organisationId, tenancyIds],
          );
          const current = rows[0];
          if (!current) throw notFound("Condition report");
          if (current.submitted_at || current.completed_at) {
            throw conflict("This condition report has already been received.");
          }

          const { rows: updated } = await client.query<{ submitted_at: string }>(
            `
            update public.inspections
               set condition_form_path = $2,
                   submission_photo_paths = $3,
                   submitted_at = now(),
                   submitted_via = 'tenant_portal',
                   submission_recorded_by = null
             where id = $1
            returning submitted_at
            `,
            [inspectionId, body.formPath, body.photoPaths],
          );

          return {
            id: inspectionId,
            status: submissionStatus({
              kind: current.kind,
              dueOn: current.submission_due_on,
              submittedAt: updated[0]?.submitted_at ?? new Date(),
            }),
          };
        },
        "A tenant holds no inspection.record permission. The inspection is matched against " +
          "tenancy ids read as the caller under RLS, and the body contributes only upload paths " +
          "already confined to this organisation's inspection prefix.",
      );
    },
  );

  /**
   * Report a problem.
   *
   * A tenant holds `workorder.view` but NOT `workorder.close`, so the RLS
   * insert policy correctly refuses them — a tenant must not be able to create
   * a work order against an arbitrary property with arbitrary fields.
   *
   * So the tenancy is verified AS THE CALLER first (RLS proves the relationship
   * exists), and only then is the row inserted with elevated privileges. Every
   * field that decides WHERE the work order lands — organisation, property,
   * unit, reporter — is taken from the verified tenancy row, never from the
   * request body. The body contributes only text and photographs.
   */
  app.post(
    "/organisations/:organisationId/portal/report",
    {
      schema: {
        params,
        body: z.object({
          tenancyId: z.string().uuid(),
          title: z.string().min(3).max(200),
          description: z.string().max(2000).default(""),
          category: z.string().max(80).optional(),
          urgency: z.enum(["low", "normal", "high", "emergency"]).default("normal"),
          photos: z.array(z.string().max(500)).max(8).default([]),
        }),
        response: { 201: z.object({ id: z.string().uuid(), reference: z.string() }) },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      const foreignPhoto = body.photos.find(
        (path) => !path.startsWith(`${organisationId}/work-order/`) || path.includes(".."),
      );
      if (foreignPhoto) {
        throw unprocessable("Photos must be uploaded through this app before reporting.");
      }

      // Step one, as the caller: does this tenancy exist FOR THEM?
      const tenancy = await readAsUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth, organisationId);

        const { rows } = await client.query<{
          id: string;
          property_id: string;
          unit_id: string;
          party_id: string;
          status: string;
        }>(
          `select t.id, t.property_id, t.unit_id, t.party_id, t.status
             from public.tenancies t where t.id = $1`,
          [body.tenancyId],
        );
        return rows[0] ?? null;
      });

      if (!tenancy) throw notFound("Tenancy");

      // Reporting a fault on a tenancy that has ended is not a repair request,
      // it is a dispute, and it does not belong in the maintenance queue.
      if (tenancy.status === "ended") {
        throw forbidden("This tenancy has ended. Contact your agent directly.");
      }

      const created = await withElevated(
        contextFrom(request, organisationId),
        async (client) => {
          // Reference is per organisation and human-quotable on the phone.
          const { rows: refRows } = await client.query<{ reference: string }>(
            `select 'WO-' || lpad((count(*) + 1)::text, 5, '0') as reference
             from public.work_orders where organisation_id = $1`,
            [organisationId],
          );
          const reference = refRows[0]?.reference ?? "WO-00001";

          const { rows } = await client.query<{ id: string; reference: string }>(
            `
            insert into public.work_orders
              (organisation_id, property_id, unit_id, reference, title, description,
               category, urgency, status, reported_by_party_id, intake_channel)
            values ($1, $2, $3, $4, $5, $6, $7, $8::public.work_order_urgency, 'open', $9,
                    'tenant_app')
            returning id, reference
            `,
            [
              organisationId,
              tenancy.property_id,
              tenancy.unit_id,
              reference,
              body.title,
              body.description,
              body.category ?? null,
              body.urgency,
              tenancy.party_id,
            ],
          );

          const row = rows[0];
          if (!row) throw notFound("Work order");

          // The report's photographs are the first event, so the timeline reads
          // in order and the manager sees what the tenant saw.
          await client.query(
            `
            insert into public.work_order_events
              (organisation_id, work_order_id, from_status, to_status, note,
               photo_storage_paths, actor_user_id)
            values ($1, $2, null, 'open', $3, $4, $5)
            `,
            [organisationId, row.id, "Reported by the tenant", body.photos, auth.id],
          );

          return row;
        },
        "A tenant may report a fault on their own unit but holds no workorder.close " +
          "permission, so RLS correctly refuses the insert. The tenancy was verified as " +
          "the caller above, and every field that decides where this row lands is taken " +
          "from that verified row rather than from the request body.",
      );

      reply.code(201);
      return { id: created.id, reference: created.reference };
    },
  );
}
