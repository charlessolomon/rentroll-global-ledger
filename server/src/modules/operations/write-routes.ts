import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser, type Queryable } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import {
  loadOrgContext,
  requireInScope,
  requirePermission,
  requireVisibility,
} from "../../lib/access.js";
import { conflict, notFound, unprocessable } from "../../lib/errors.js";

/**
 * VENDORS AND STAFF-RAISED WORK ORDERS.
 *
 * Two gaps this closes, both of which made the maintenance side read-only in
 * practice:
 *
 *   A WORK ORDER COULD ONLY BE RAISED BY A TENANT. The portal's "report a
 *   problem" was the sole way one came into existence, so anything an agent
 *   noticed themselves — a caretaker's phone call, a failed inspection item, a
 *   contractor's recommendation — had nowhere to go.
 *
 *   A VENDOR COULD BE ASSIGNED BUT NEVER ADDED. The assign endpoint read from a
 *   table nothing could write to.
 *
 * `jobs_completed` is deliberately not a column anywhere here. It is derived
 * from work orders on read; a stored counter would drift the first time a job
 * was reopened.
 */

const orgParams = z.object({ organisationId: z.string().uuid() });
const decimal = z.string().regex(/^\d+(\.\d{1,4})?$/, "Money must be a decimal string.");

const URGENCIES = ["low", "normal", "high", "emergency"] as const;

const INTAKE_CHANNELS = ["tenant_app", "phone", "whatsapp", "email", "walk_in", "staff"] as const;

const INTAKE_LABEL: Record<(typeof INTAKE_CHANNELS)[number], string> = {
  tenant_app: "the tenant app",
  phone: "phone call",
  whatsapp: "WhatsApp",
  email: "email",
  walk_in: "walk-in",
  staff: "a staff observation",
};

const INTAKE_TO_CONTACT: Partial<Record<(typeof INTAKE_CHANNELS)[number], string>> = {
  phone: "phone",
  whatsapp: "whatsapp",
  email: "email",
  walk_in: "in_person",
};

/**
 * The next per-organisation work order reference.
 *
 * Human-quotable on the phone — "WO-00042" — which is the whole point of having
 * one alongside the uuid. Derived from the count inside the same transaction as
 * the insert, so two concurrent creates collide on the unique constraint rather
 * than silently sharing a reference; the caller retries.
 */
async function nextReference(client: Queryable, organisationId: string): Promise<string> {
  const { rows } = await client.query<{ reference: string }>(
    `select 'WO-' || lpad((count(*) + 1)::text, 5, '0') as reference
       from public.work_orders where organisation_id = $1`,
    [organisationId],
  );
  return rows[0]?.reference ?? "WO-00001";
}

/**
 * THE RATE UNIT, WITHOUT THE PREPOSITION.
 *
 * Every surface renders this field as `per {unit}`, so the stored value must be
 * the bare noun — "visit", "hour". Values carrying their own "per " have got in
 * regardless, from seed data and from the free-text side of the API, and they
 * render as "₦50,000 per per visit".
 *
 * Stripped on the way in rather than patched on the way out: one write path,
 * many read paths, and a value that is wrong in the database will eventually be
 * read by something that has not learned to compensate.
 */
function normaliseRateUnit(unit: string | null | undefined): string | null {
  if (unit === undefined || unit === null) return null;
  const bare = unit
    .trim()
    .replace(/^per\s+/i, "")
    .trim();
  return bare === "" ? null : bare;
}

export async function operationsWriteRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------- vendors

  app.post(
    "/organisations/:organisationId/vendors",
    {
      schema: {
        params: orgParams,
        body: z
          .object({
            name: z.string().min(1).max(200),
            trade: z.string().min(1).max(120),
            phone: z.string().max(40).optional(),
            email: z.string().email().max(320).optional(),
            rateAmount: decimal.optional(),
            rateCurrency: z.enum(["NGN", "USD"]).optional(),
            rateUnit: z.string().max(40).optional(),
            partyId: z.string().uuid().optional(),
          })
          .refine(
            (value) => (value.rateAmount === undefined) === (value.rateCurrency === undefined),
            { message: "A rate needs its currency." },
          ),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        // Whoever closes jobs decides who does them. `workorder.close` is the
        // permission the RLS write policy on vendors already uses.
        requirePermission(context, "workorder.close");

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.vendors
            (organisation_id, party_id, name, trade, phone, email,
             rate_amount, rate_currency, rate_unit)
          values ($1, $2, $3, $4, $5, $6::extensions.citext,
                  $7, $8::public.currency_code, $9)
          returning id
          `,
          [
            organisationId,
            input.partyId ?? null,
            input.name,
            input.trade,
            input.phone ?? null,
            input.email ?? null,
            input.rateAmount ?? null,
            input.rateCurrency ?? null,
            normaliseRateUnit(input.rateUnit),
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Vendor");
        return { id: row.id };
      });
    },
  );

  app.patch(
    "/organisations/:organisationId/vendors/:vendorId",
    {
      schema: {
        params: orgParams.extend({ vendorId: z.string().uuid() }),
        body: z.object({
          name: z.string().min(1).max(200).optional(),
          trade: z.string().min(1).max(120).optional(),
          phone: z.string().max(40).nullable().optional(),
          email: z.string().email().max(320).nullable().optional(),
          rateAmount: decimal.nullable().optional(),
          rateCurrency: z.enum(["NGN", "USD"]).nullable().optional(),
          rateUnit: z.string().max(40).nullable().optional(),
          active: z.boolean().optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, vendorId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "workorder.close");

        // Deactivating a vendor with live jobs would leave those jobs assigned
        // to someone the directory says you no longer use.
        if (input.active === false) {
          const { rows: liveRows } = await client.query<{ live: number }>(
            `
            select count(*)::int as live from public.work_orders
            where vendor_id = $1 and status in ('assigned', 'in_progress')
            `,
            [vendorId],
          );
          const live = liveRows[0]?.live ?? 0;
          if (live > 0) {
            throw conflict(
              `This vendor still has ${live} open job${live === 1 ? "" : "s"}. ` +
                "Close or reassign them before deactivating.",
            );
          }
        }

        const { rows } = await client.query<{ id: string }>(
          `
          update public.vendors
             set name  = coalesce($2, name),
                 trade = coalesce($3, trade),
                 phone = case when $4::boolean then $5::text else phone end,
                 email = case when $6::boolean then $7::extensions.citext else email end,
                 rate_amount   = case when $8::boolean then $9::public.money_amount
                                      else rate_amount end,
                 rate_currency = case when $8::boolean then $10::public.currency_code
                                      else rate_currency end,
                 rate_unit     = case when $11::boolean then $12::text else rate_unit end,
                 active = coalesce($13, active)
           where id = $1
           returning id
          `,
          [
            vendorId,
            input.name ?? null,
            input.trade ?? null,
            input.phone !== undefined,
            input.phone ?? null,
            input.email !== undefined,
            input.email ?? null,
            // The rate and its currency move together — a constraint on the
            // table, and a wrong figure on a job cost if they ever diverged.
            input.rateAmount !== undefined || input.rateCurrency !== undefined,
            input.rateAmount ?? null,
            input.rateCurrency ?? null,
            input.rateUnit !== undefined,
            normaliseRateUnit(input.rateUnit),
            input.active ?? null,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Vendor");
        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------------- work orders

  /**
   * Raises a work order from the staff side.
   *
   * The tenant's route into the queue is the portal's "report a problem", which
   * attaches their photographs and records them as the reporter. This is the
   * other door: something an agent, a caretaker or an inspection turned up.
   */
  app.post(
    "/organisations/:organisationId/work-orders",
    {
      schema: {
        params: orgParams,
        body: z.object({
          propertyId: z.string().uuid(),
          unitId: z.string().uuid().optional(),
          title: z.string().min(3).max(200),
          description: z.string().max(4000).default(""),
          category: z.string().max(120).optional(),
          urgency: z.enum(URGENCIES).default("normal"),
          vendorId: z.string().uuid().optional(),
          reportedByPartyId: z.string().uuid().optional(),
          photoPaths: z.array(z.string().max(400)).max(10).default([]),
          intakeChannel: z.enum(INTAKE_CHANNELS).default("staff"),
          reportedAt: z.string().datetime({ offset: true }).optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid(), reference: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "workorder.close");
        requireInScope(context, input.propertyId);

        if (input.intakeChannel === "tenant_app") {
          throw unprocessable("Tenant app reports are raised by the tenant from their portal.");
        }
        if (input.reportedAt && Date.parse(input.reportedAt) > Date.now() + 5 * 60_000) {
          throw unprocessable("A request cannot be reported in the future.");
        }
        const foreignPhoto = input.photoPaths.find(
          (path) => !path.startsWith(`${organisationId}/`) || path.includes(".."),
        );
        if (foreignPhoto) {
          throw unprocessable("One or more photos do not belong to this organisation.");
        }

        if (input.reportedByPartyId) {
          const reporter = await client.query("select 1 from public.parties where id = $1", [
            input.reportedByPartyId,
          ]);
          if (reporter.rows.length === 0) throw notFound("Person");
        }

        const reference = await nextReference(client, organisationId);

        // Assigning at creation sets the status to match, so the queue never
        // shows a job as unassigned that already has a vendor on it.
        const status = input.vendorId ? "assigned" : "open";

        const { rows } = await client.query<{ id: string; reference: string }>(
          `
          insert into public.work_orders
            (organisation_id, property_id, unit_id, reference, title, description,
             category, urgency, status, vendor_id, reported_by_party_id,
             intake_channel, reported_on)
          values ($1, $2, $3, $4, $5, $6, $7,
                  $8::public.work_order_urgency, $9::public.work_order_status, $10, $11,
                  $12::public.work_order_intake, coalesce($13::timestamptz, now()))
          returning id, reference
          `,
          [
            organisationId,
            input.propertyId,
            input.unitId ?? null,
            reference,
            input.title,
            input.description,
            input.category ?? null,
            input.urgency,
            status,
            input.vendorId ?? null,
            input.reportedByPartyId ?? null,
            input.intakeChannel,
            input.reportedAt ?? null,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Work order");

        const contactChannel = INTAKE_TO_CONTACT[input.intakeChannel];
        if (contactChannel) {
          await client.query(
            `
            insert into public.work_order_contacts
              (organisation_id, work_order_id, channel, direction, contacted_at, summary, recorded_by)
            values ($1, $2, $3::public.contact_channel, 'inbound', coalesce($4::timestamptz, now()), $5, $6)
            `,
            [
              organisationId,
              row.id,
              contactChannel,
              input.reportedAt ?? null,
              `Request received by ${INTAKE_LABEL[input.intakeChannel]}: ${input.title}`,
              auth.id,
            ],
          );
        }

        // The opening event, so the timeline reads from the beginning rather
        // than starting at whatever happened second.
        await client.query(
          `
          insert into public.work_order_events
            (organisation_id, work_order_id, from_status, to_status, note,
             photo_storage_paths, actor_user_id)
          values ($1, $2, null, $3::public.work_order_status, $4, $5, $6)
          `,
          [
            organisationId,
            row.id,
            status,
            input.description || `Logged by staff from ${INTAKE_LABEL[input.intakeChannel]}.`,
            input.photoPaths,
            auth.id,
          ],
        );

        return { id: row.id, reference: row.reference };
      });
    },
  );

  /**
   * One vendor with their job history.
   *
   * The "have they done this before, and what did it cost" screen. Cost totals
   * are grouped BY CURRENCY and never added across: a vendor working Lagos and
   * Houston has two totals, and producing one would need a rate — which belongs
   * to a statement, not to a directory entry.
   */
  app.get(
    "/organisations/:organisationId/vendors/:vendorId",
    {
      schema: {
        params: orgParams.extend({ vendorId: z.string().uuid() }),
        response: { 200: z.object({ vendor: z.any(), jobs: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, vendorId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "workorder.view");

        const { rows } = await client.query(
          `
          select v.id, v.name, v.trade, v.phone, v.email::text as email, v.avatar_url, v.active,
                 v.rate_amount::text as rate_amount, v.rate_currency, v.rate_unit,
                 v.party_id, v.created_at,
                 (select count(*) from public.work_orders w
                   where w.vendor_id = v.id and w.status = 'closed')::int as jobs_completed,
                 (select count(*) from public.work_orders w
                   where w.vendor_id = v.id
                     and w.status in ('assigned','in_progress'))::int as jobs_open,
                 coalesce((
                   select json_agg(json_build_object('currency', c.cost_currency,
                                                     'amount', c.total::text)
                                   order by c.cost_currency)
                   from (
                     select w.cost_currency, sum(w.cost_amount) as total
                     from public.work_orders w
                     where w.vendor_id = v.id and w.cost_amount is not null
                     group by w.cost_currency
                   ) c
                 ), '[]'::json) as billed
          from public.vendors v
          where v.id = $1
          `,
          [vendorId],
        );

        const vendor = rows[0];
        if (!vendor) throw notFound("Vendor");

        const { rows: jobRows } = await client.query(
          `
          select w.id, w.reference, w.title, w.status, w.urgency,
                 w.reported_on, w.closed_at,
                 w.cost_amount::text as cost_amount, w.cost_currency,
                 p.name as property_name, u.label as unit_label
          from public.work_orders w
          join public.properties p on p.id = w.property_id
          left join public.units u on u.id = w.unit_id
          where w.vendor_id = $1
          order by coalesce(w.closed_at, w.reported_on) desc
          limit 100
          `,
          [vendorId],
        );

        return {
          vendor: {
            id: vendor.id,
            name: vendor.name,
            trade: vendor.trade,
            phone: vendor.phone,
            email: vendor.email,
            avatarUrl: vendor.avatar_url,
            active: vendor.active,
            partyId: vendor.party_id,
            rate: vendor.rate_amount
              ? { amount: vendor.rate_amount, currency: vendor.rate_currency }
              : null,
            rateUnit: vendor.rate_unit,
            jobsCompleted: vendor.jobs_completed,
            jobsOpen: vendor.jobs_open,
            billed: vendor.billed,
            createdAt: vendor.created_at,
          },
          jobs: jobRows.map((job) => ({
            id: job.id,
            reference: job.reference,
            title: job.title,
            status: job.status,
            urgency: job.urgency,
            reportedOn: job.reported_on,
            closedAt: job.closed_at,
            cost: job.cost_amount ? { amount: job.cost_amount, currency: job.cost_currency } : null,
            propertyName: job.property_name,
            unitLabel: job.unit_label,
          })),
        };
      });
    },
  );

  /**
   * Records what a job cost.
   *
   * Deliberately separate from closing it. The invoice usually arrives after
   * the work is done, so requiring a figure at close-out means either a guess
   * on the record or a job left open for a fortnight waiting on paperwork.
   *
   * Passing nulls clears the figure — an invoice can be wrong, and the fix is
   * to remove it rather than to leave a number nobody stands behind.
   */
  app.post(
    "/organisations/:organisationId/work-orders/:workOrderId/cost",
    {
      schema: {
        params: orgParams.extend({ workOrderId: z.string().uuid() }),
        body: z
          .object({
            amount: z
              .string()
              .regex(/^\d+(\.\d{1,4})?$/, "A cost must be a decimal string.")
              .nullable(),
            currency: z.enum(["NGN", "USD"]).nullable(),
          })
          .refine((value) => (value.amount === null) === (value.currency === null), {
            message: "A cost needs both an amount and a currency, or neither to clear it.",
          }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, workOrderId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "workorder.close");

        const { rows } = await client.query<{ id: string }>(
          `
          update public.work_orders
             set cost_amount = $2, cost_currency = $3::public.currency_code
           where id = $1
           returning id
          `,
          [workOrderId, input.amount, input.currency],
        );

        const row = rows[0];
        if (!row) throw notFound("Work order");
        return { id: row.id };
      });
    },
  );
}
