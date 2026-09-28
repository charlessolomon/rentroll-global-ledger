import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import {
  isInternal,
  loadOrgContext,
  requireInternal,
  requirePermission,
  requireVisibility,
} from "../../lib/access.js";
import { notFound, unprocessable } from "../../lib/errors.js";
import { dispatchNow, queueWorkOrderStatusNotifications } from "../../lib/outbox.js";

/**
 * Applications, maintenance, vendors and the audit log.
 *
 * All four rely on RLS for filtering, so a scoped agent, a vendor and an
 * administrator each get a different result set from the same SQL. In
 * particular a vendor reaches ONLY work orders assigned to them — not the
 * property, not the tenancy, and no money at any point.
 */

const params = z.object({ organisationId: z.string().uuid() });

const BACKGROUND_CHECK_STATUSES = [
  "not_started",
  "in_progress",
  "clear",
  "concerns",
  "not_required",
] as const;

export async function operationsRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------- applications

  app.get(
    "/organisations/:organisationId/applications",
    {
      schema: {
        params,
        querystring: z.object({ status: z.string().optional() }),
        response: { 200: z.object({ applications: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "application.view");

        const { rows } = await client.query(
          `
          select a.id, a.status, a.fee_status,
                 a.fee_amount::text as fee_amount, a.fee_currency,
                 a.submitted_on, a.decided_on, a.current_step, a.source,
                 a.background_check_status, a.background_check_updated_at,
                 bcu.name as background_check_updated_by_name, dcu.name as decided_by_name,
                 pa.id as party_id, pa.name as applicant_name, pa.email, pa.phone,
                 pa.avatar_url, pa.employer,
                 pa.monthly_income_amount::text as income_amount, pa.monthly_income_currency,
                 p.id as property_id, p.name as property_name, p.jurisdiction_code,
                 u.label as unit_label,
                 iv.outcome as identity_outcome, iv.provider as identity_provider,
                 iv.matched_fields as identity_matched_fields
          from public.applications a
          join public.parties pa   on pa.id = a.party_id
          join public.properties p on p.id = a.property_id
          left join public.units u on u.id = a.unit_id
          left join public.identity_verifications iv on iv.application_id = a.id
          left join public.users bcu on bcu.id = a.background_check_updated_by
          left join public.users dcu on dcu.id = a.decided_by
          where ($1::text is null or a.status = $1::public.application_status)
          order by a.submitted_on desc nulls last, a.created_at desc
          `,
          [request.query.status ?? null],
        );

        return { applications: rows.map(toApplication) };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/applications/:applicationId",
    {
      schema: {
        params: params.extend({ applicationId: z.string().uuid() }),
        response: { 200: z.object({ application: z.any(), answers: z.any() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, applicationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "application.view");

        const { rows } = await client.query(
          `
          select a.id, a.status, a.fee_status, a.answers,
                 a.fee_amount::text as fee_amount, a.fee_currency,
                 a.submitted_on, a.decided_on, a.decision_note, a.current_step, a.source,
                 a.background_check_status, a.background_check_updated_at,
                 bcu.name as background_check_updated_by_name, dcu.name as decided_by_name,
                 pa.id as party_id, pa.name as applicant_name, pa.email, pa.phone,
                 pa.avatar_url, pa.employer,
                 pa.monthly_income_amount::text as income_amount, pa.monthly_income_currency,
                 p.id as property_id, p.name as property_name, p.jurisdiction_code,
                 u.label as unit_label,
                 u.market_rent_amount::text as unit_rent, u.market_rent_currency, u.rent_cycle,
                 iv.outcome as identity_outcome, iv.provider as identity_provider,
                 iv.matched_fields as identity_matched_fields,
                 iv.consent_given, iv.checked_at as identity_checked_at
          from public.applications a
          join public.parties pa   on pa.id = a.party_id
          join public.properties p on p.id = a.property_id
          left join public.units u on u.id = a.unit_id
          left join public.identity_verifications iv on iv.application_id = a.id
          left join public.users bcu on bcu.id = a.background_check_updated_by
          left join public.users dcu on dcu.id = a.decided_by
          where a.id = $1
          `,
          [applicationId],
        );

        const row = rows[0];
        if (!row) throw notFound("Application");

        return {
          application: {
            ...toApplication(row),
            decisionNote: row.decision_note,
            unitRent: row.unit_rent
              ? { amount: row.unit_rent, currency: row.market_rent_currency }
              : null,
            rentCycle: row.rent_cycle,
            identityConsentGiven: row.consent_given,
            identityCheckedAt: row.identity_checked_at,
          },
          // The NIN is NOT here and there is nowhere for it to be. Only the
          // outcome, which fields matched, the provider and the consent are
          // ever stored.
          answers: row.answers ?? {},
        };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/applications/:applicationId/decision",
    {
      schema: {
        params: params.extend({ applicationId: z.string().uuid() }),
        body: z.object({
          decision: z.enum(["approved", "declined", "info_requested"]),
          note: z.string().max(2000).optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid(), status: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, applicationId } = request.params;
      const { decision, note } = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "application.review");

        const { rows } = await client.query<{ id: string; status: string; party_id: string }>(
          `
          update public.applications
          set status = $2::public.application_status,
              decision_note = $3,
              decided_on = case when $2 in ('approved','declined') then now() else decided_on end,
              decided_by = case when $2 in ('approved','declined') then $4 else decided_by end
          where id = $1
          returning id, status, party_id
          `,
          [applicationId, decision, note ?? null, auth.id],
        );

        const row = rows[0];
        if (!row) throw notFound("Application");

        // ONE PERSON RECORD THROUGHOUT. Approving advances the existing party's
        // stage; it never creates a second person to re-key into a tenancy.
        if (decision === "approved") {
          await client.query(
            "update public.parties set stage = 'approved' where id = $1 and stage in ('applicant','prospect')",
            [row.party_id],
          );
        }

        return { id: row.id, status: row.status };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/applications/:applicationId/background-check",
    {
      schema: {
        params: params.extend({ applicationId: z.string().uuid() }),
        body: z.object({ status: z.enum(BACKGROUND_CHECK_STATUSES) }),
        response: {
          200: z.object({
            id: z.string().uuid(),
            status: z.string(),
            updatedAt: z.string(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, applicationId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "application.review");

        const { rows } = await client.query<{
          id: string;
          background_check_status: string;
          background_check_updated_at: Date;
        }>(
          `
          update public.applications
             set background_check_status = $2::public.background_check_status,
                 background_check_updated_at = now(),
                 background_check_updated_by = $3
           where id = $1
          returning id, background_check_status, background_check_updated_at
          `,
          [applicationId, request.body.status, auth.id],
        );

        const row = rows[0];
        if (!row) throw notFound("Application");
        return {
          id: row.id,
          status: row.background_check_status,
          updatedAt: new Date(row.background_check_updated_at).toISOString(),
        };
      });
    },
  );

  // ------------------------------------------------------------- maintenance

  app.get(
    "/organisations/:organisationId/work-orders",
    {
      schema: {
        params,
        querystring: z.object({ status: z.string().optional() }),
        response: { 200: z.object({ workOrders: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "workorder.view");

        const { rows } = await client.query(
          `
          select w.id, w.reference, w.title, w.description, w.category, w.urgency,
                 w.status, w.reported_on, w.closed_at, w.close_note,
                 w.intake_channel, w.completed_on::text as completed_on,
                 w.cost_amount::text as cost_amount, w.cost_currency,
                 p.name as property_name, u.label as unit_label,
                 v.name as vendor_name, v.trade as vendor_trade,
                 pa.name as reported_by_name
          from public.work_orders w
          join public.properties p on p.id = w.property_id
          left join public.units u   on u.id = w.unit_id
          left join public.vendors v on v.id = w.vendor_id
          left join public.parties pa on pa.id = w.reported_by_party_id
          where ($1::text is null or w.status = $1::public.work_order_status)
          order by
            case w.urgency when 'emergency' then 0 when 'high' then 1
                           when 'normal' then 2 else 3 end,
            w.reported_on desc
          `,
          [request.query.status ?? null],
        );

        return { workOrders: rows.map(toWorkOrder) };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/work-orders/:workOrderId",
    {
      schema: {
        params: params.extend({ workOrderId: z.string().uuid() }),
        response: {
          200: z.object({
            workOrder: z.any(),
            events: z.array(z.any()),
            communications: z.array(z.any()),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, workOrderId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "workorder.view");

        const { rows } = await client.query(
          `
          select w.id, w.reference, w.title, w.description, w.category, w.urgency,
                 w.status, w.reported_on, w.closed_at, w.close_note,
                 w.intake_channel, w.completed_on::text as completed_on,
                 w.cost_amount::text as cost_amount, w.cost_currency,
                 w.property_id, w.unit_id, w.vendor_id,
                 p.name as property_name, p.jurisdiction_code, u.label as unit_label,
                 v.name as vendor_name, v.trade as vendor_trade, v.phone as vendor_phone,
                 v.avatar_url as vendor_avatar_url, v.email as vendor_email,
                 v.rate_amount::text as vendor_rate_amount, v.rate_currency as vendor_rate_currency,
                 v.rate_unit as vendor_rate_unit,
                 pa.name as reported_by_name,
                 -- Photographs live on the event stream, not on the work order:
                 -- the report carries some, the close-out carries the evidence,
                 -- and which step a photo belongs to is part of the record.
                 coalesce((
                   select json_agg(photo order by e2.occurred_at)
                   from public.work_order_events e2,
                        lateral unnest(e2.photo_storage_paths) as photo
                   where e2.work_order_id = w.id
                 ), '[]'::json) as photos
          from public.work_orders w
          join public.properties p on p.id = w.property_id
          left join public.units u   on u.id = w.unit_id
          left join public.vendors v on v.id = w.vendor_id
          left join public.parties pa on pa.id = w.reported_by_party_id
          where w.id = $1
          `,
          [workOrderId],
        );

        const row = rows[0];
        if (!row) throw notFound("Work order");

        const events = await client.query(
          `
          select e.id, e.from_status, e.to_status, e.note, e.photo_storage_paths,
                 e.occurred_at, us.name as actor_name
          from public.work_order_events e
          left join public.users us on us.id = e.actor_user_id
          where e.work_order_id = $1
          order by e.occurred_at
          `,
          [workOrderId],
        );

        // How many expenses are filed against this job. When any exist, the
        // job's cost is DERIVED from them and must not also be editable by
        // hand — two screens quoting different figures for the same repair is
        // the fastest way to lose an owner's trust in both.
        const { rows: expenseRows } = await client.query<{ count: number }>(
          `select count(*)::int as count from public.expenses where work_order_id = $1`,
          [workOrderId],
        );

        const staffView = isInternal(context);
        const { rows: contactRows } = staffView
          ? await client.query(
              `
          select c.id, c.channel::text as channel, c.direction::text as direction,
                 c.contacted_at, c.summary, us.name as recorded_by_name
            from public.work_order_contacts c
            left join public.users us on us.id = c.recorded_by
           where c.work_order_id = $1
          `,
              [workOrderId],
            )
          : { rows: [] as Record<string, unknown>[] };

        const { rows: notificationRows } = staffView
          ? await client.query(
              `
          select n.id, n.channel::text as channel, n.state::text as state, n.destination,
                 n.rendered_subject, n.rendered_body, n.created_at, n.sent_at, n.last_error,
                 pa.name as party_name
            from public.notifications n
            left join public.parties pa on pa.id = n.party_id
           where (n.subject_type = 'WorkOrder' and n.subject_id = $1)
              or (n.subject_type = 'WorkOrderEvent' and n.subject_id in (
                    select e.id from public.work_order_events e where e.work_order_id = $1))
          `,
              [workOrderId],
            )
          : { rows: [] as Record<string, unknown>[] };

        const communications = [
          ...contactRows.map((c) => ({
            id: c.id as string,
            kind: "manual" as const,
            channel: c.channel as string,
            direction: c.direction as string,
            at: new Date(c.contacted_at as string).toISOString(),
            summary: c.summary as string,
            byName: (c.recorded_by_name as string | null) ?? null,
            state: null,
            destination: null,
            error: null,
          })),
          ...notificationRows.map((n) => ({
            id: n.id as string,
            kind: "notification" as const,
            channel: n.channel as string,
            direction: "outbound",
            at: new Date((n.sent_at ?? n.created_at) as string).toISOString(),
            summary: ((n.rendered_subject as string | null) ?? (n.rendered_body as string)) || "",
            byName: null,
            state: n.state as string,
            destination: maskDestination(n.destination as string),
            error: (n.last_error as string | null) ?? null,
          })),
        ].sort((a, b) => b.at.localeCompare(a.at));

        return {
          communications,
          workOrder: {
            ...toWorkOrder(row),
            propertyId: row.property_id,
            unitId: row.unit_id,
            jurisdictionCode: row.jurisdiction_code,
            photos: row.photos,
            /** Non-zero means the cost is derived and not directly editable. */
            expenseCount: expenseRows[0]?.count ?? 0,
            vendor: row.vendor_id
              ? {
                  id: row.vendor_id,
                  name: row.vendor_name,
                  trade: row.vendor_trade,
                  phone: row.vendor_phone,
                  email: row.vendor_email,
                  avatarUrl: row.vendor_avatar_url,
                  rate: row.vendor_rate_amount
                    ? { amount: row.vendor_rate_amount, currency: row.vendor_rate_currency }
                    : null,
                  rateUnit: row.vendor_rate_unit,
                }
              : null,
          },
          events: events.rows.map((e) => ({
            id: e.id,
            fromStatus: e.from_status,
            toStatus: e.to_status,
            note: e.note,
            photos: e.photo_storage_paths,
            occurredAt: e.occurred_at,
            actorName: e.actor_name,
          })),
        };
      });
    },
  );

  /**
   * Advance a work order, and close it out.
   *
   * Every transition writes a work_order_event, because the status alone loses
   * the story: who moved it, when, with what note and what photographs. The
   * event stream is what the caretaker's phone writes to and what the manager
   * reads back.
   *
   * CLOSING REQUIRES A PHOTOGRAPH. The schema comment on work_orders says the
   * API enforces it, and nothing did — a job could be closed from a desk with
   * no evidence anyone attended. A close-out without a photo is the one
   * transition this refuses.
   */
  app.post(
    "/organisations/:organisationId/work-orders/:workOrderId/status",
    {
      schema: {
        params: params.extend({ workOrderId: z.string().uuid() }),
        body: z.object({
          status: z.enum(["open", "assigned", "in_progress", "on_hold", "closed", "cancelled"]),
          note: z.string().max(2000).optional(),
          photos: z.array(z.string().max(500)).max(12).optional(),
          completedOn: isoDate.optional(),
          cost: z
            .object({
              amount: z.string().regex(/^\d+(\.\d{1,4})?$/, "Money must be a decimal string."),
              currency: z.enum(["NGN", "USD"]),
            })
            .optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid(), status: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, workOrderId } = request.params;
      const body = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "workorder.close");

        const current = await client.query<{ status: string; reported_on_date: string }>(
          `select status, (reported_on at time zone 'UTC')::date::text as reported_on_date
             from public.work_orders where id = $1`,
          [workOrderId],
        );
        const row = current.rows[0];
        if (!row) throw notFound("Work order");

        const photos = body.photos ?? [];
        assertOwnPaths(organisationId, photos);

        if (body.status === "closed" && photos.length === 0) {
          throw unprocessable(
            "A work order can only be closed with photographic evidence of the completed work.",
          );
        }

        const completedOn = body.status === "closed" ? (body.completedOn ?? todayUtc()) : null;
        if (completedOn) assertCompletionDate(completedOn, row.reported_on_date);

        await client.query(
          `
          update public.work_orders
             set status        = $2::public.work_order_status,
                 closed_at     = case when $2 = 'closed' then now() else null end,
                 close_note    = case when $2 = 'closed' then $3 else close_note end,
                 completed_on  = case when $2 = 'closed' then $6::date
                                      when $2 = 'cancelled' then completed_on
                                      else null end,
                 cost_amount   = coalesce($4::numeric, cost_amount),
                 cost_currency = coalesce($5::public.currency_code, cost_currency)
           where id = $1
          `,
          [
            workOrderId,
            body.status,
            body.note ?? null,
            body.cost?.amount ?? null,
            body.cost?.currency ?? null,
            completedOn,
          ],
        );

        const { rows: eventRows } = await client.query<{ id: string }>(
          `
          insert into public.work_order_events
            (organisation_id, work_order_id, from_status, to_status, note,
             photo_storage_paths, actor_user_id)
          values ($1, $2, $3::public.work_order_status, $4::public.work_order_status, $5, $6, $7)
          returning id
          `,
          [
            organisationId,
            workOrderId,
            row.status,
            body.status,
            body.note ?? null,
            photos,
            auth.id,
          ],
        );

        const event = eventRows[0];
        const queued =
          body.status !== row.status && event
            ? await queueWorkOrderStatusNotifications(client, {
                organisationId,
                workOrderId,
                eventId: event.id,
                toStatus: body.status,
              })
            : [];

        return { response: { id: workOrderId, status: body.status }, queued };
      });

      dispatchNow(result.queued, request.log);
      return result.response;
    },
  );

  /** Assign a trade. Moves an untouched job to 'assigned' in the same step, so
   *  the caretaker's list reflects reality without a second call. */
  app.post(
    "/organisations/:organisationId/work-orders/:workOrderId/assign",
    {
      schema: {
        params: params.extend({ workOrderId: z.string().uuid() }),
        body: z.object({ vendorId: z.string().uuid().nullable() }),
        response: { 200: z.object({ id: z.string().uuid(), status: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, workOrderId } = request.params;
      const { vendorId } = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "workorder.close");

        const current = await client.query<{ status: string }>(
          "select status from public.work_orders where id = $1",
          [workOrderId],
        );
        const row = current.rows[0];
        if (!row) throw notFound("Work order");

        // A vendor from another organisation is invisible under RLS, so this
        // lookup is the scope check as well as the existence check.
        if (vendorId) {
          const vendor = await client.query("select id from public.vendors where id = $1", [
            vendorId,
          ]);
          if (vendor.rows.length === 0) throw notFound("Vendor");
        }

        const nextStatus = vendorId && row.status === "open" ? "assigned" : row.status;

        await client.query(
          `update public.work_orders
              set vendor_id = $2, status = $3::public.work_order_status
            where id = $1`,
          [workOrderId, vendorId, nextStatus],
        );

        let queued: string[] = [];
        if (nextStatus !== row.status) {
          const { rows: eventRows } = await client.query<{ id: string }>(
            `
            insert into public.work_order_events
              (organisation_id, work_order_id, from_status, to_status, note, actor_user_id)
            values ($1, $2, $3::public.work_order_status, $4::public.work_order_status, $5, $6)
            returning id
            `,
            [organisationId, workOrderId, row.status, nextStatus, "Vendor assigned", auth.id],
          );
          const event = eventRows[0];
          if (event) {
            queued = await queueWorkOrderStatusNotifications(client, {
              organisationId,
              workOrderId,
              eventId: event.id,
              toStatus: nextStatus,
            });
          }
        }

        return { response: { id: workOrderId, status: nextStatus }, queued };
      });

      dispatchNow(result.queued, request.log);
      return result.response;
    },
  );

  app.post(
    "/organisations/:organisationId/work-orders/:workOrderId/contacts",
    {
      schema: {
        params: params.extend({ workOrderId: z.string().uuid() }),
        body: z.object({
          channel: z.enum(["phone", "whatsapp", "sms", "email", "in_person"]),
          direction: z.enum(["outbound", "inbound"]).default("outbound"),
          contactedAt: z.string().datetime({ offset: true }),
          summary: z.string().trim().min(1).max(2000),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, workOrderId } = request.params;
      const body = request.body;

      if (new Date(body.contactedAt).getTime() > Date.now() + 5 * 60_000) {
        throw unprocessable("A contact cannot be logged in the future.");
      }

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "workorder.close");
        requireInternal(context);

        const exists = await client.query("select 1 from public.work_orders where id = $1", [
          workOrderId,
        ]);
        if (exists.rows.length === 0) throw notFound("Work order");

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.work_order_contacts
            (organisation_id, work_order_id, channel, direction, contacted_at, summary, recorded_by)
          values ($1, $2, $3::public.contact_channel, $4::public.contact_direction, $5, $6, $7)
          returning id
          `,
          [
            organisationId,
            workOrderId,
            body.channel,
            body.direction,
            body.contactedAt,
            body.summary,
            auth.id,
          ],
        );
        const row = rows[0];
        if (!row) throw notFound("Work order");
        return { id: row.id };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/work-orders/:workOrderId/completed-on",
    {
      schema: {
        params: params.extend({ workOrderId: z.string().uuid() }),
        body: z.object({ completedOn: isoDate }),
        response: { 200: z.object({ id: z.string().uuid(), completedOn: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, workOrderId } = request.params;
      const { completedOn } = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "workorder.close");

        const current = await client.query<{ status: string; reported_on_date: string }>(
          `select status, (reported_on at time zone 'UTC')::date::text as reported_on_date
             from public.work_orders where id = $1`,
          [workOrderId],
        );
        const row = current.rows[0];
        if (!row) throw notFound("Work order");
        if (row.status !== "closed" && row.status !== "in_progress") {
          throw unprocessable(
            "A completion date can be recorded once work is in progress or the order is closed.",
          );
        }
        assertCompletionDate(completedOn, row.reported_on_date);

        await client.query("update public.work_orders set completed_on = $2::date where id = $1", [
          workOrderId,
          completedOn,
        ]);
        return { id: workOrderId, completedOn };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/vendors",
    { schema: { params, response: { 200: z.object({ vendors: z.array(z.any()) }) } } },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "workorder.view");

        const { rows } = await client.query(
          `
          select v.id, v.name, v.trade, v.phone, v.email::text as email, v.avatar_url, v.active,
                 v.rate_amount::text as rate_amount, v.rate_currency, v.rate_unit,
                 -- Derived, never a counter. A stored jobs_completed would drift
                 -- the first time a work order was reopened.
                 (select count(*) from public.work_orders w
                   where w.vendor_id = v.id and w.status = 'closed')::int as jobs_completed,
                 (select count(*) from public.work_orders w
                   where w.vendor_id = v.id and w.status in ('assigned','in_progress'))::int as jobs_open
          from public.vendors v
          order by v.active desc, v.name
          `,
        );

        // Mapped rather than returned raw: every other endpoint in this service
        // hands the browser camelCase, and a lone snake_case payload here means
        // the directory renders a column of blanks with no error anywhere.
        return {
          vendors: rows.map((v) => ({
            id: v.id,
            name: v.name,
            trade: v.trade,
            phone: v.phone,
            email: v.email,
            avatarUrl: v.avatar_url,
            active: v.active,
            rate: v.rate_amount ? { amount: v.rate_amount, currency: v.rate_currency } : null,
            rateUnit: v.rate_unit,
            jobsCompleted: v.jobs_completed,
            openJobs: v.jobs_open,
          })),
        };
      });
    },
  );

  /**
   * THE BUILDINGS THIS PERSON LOOKS AFTER. No money, by construction.
   *
   * The field screen used to count these from GET /properties, which is gated
   * on `property.view` — a permission the `field` role does not hold and must
   * not be given, because that payload carries each property's annualised rent
   * roll and a caretaker's screen shows no money at all.
   *
   * So the request 404'd, the page ignored the error, and the stat fell back to
   * whatever was already in the query cache: on a fresh load, nothing; after
   * another account had used the same browser, THEIR figure. A caretaker
   * scoped to two buildings was shown the whole portfolio's five.
   *
   * This returns the same set RLS would give them anywhere else — layer 4,
   * their membership's property scope — carrying only what the field screen
   * actually draws: the name, the unit count, and the jurisdiction code that
   * decides how much entry notice a tenant is owed before a caretaker turns up
   * at their door. No rent, no arrears, no rent roll.
   */
  app.get(
    "/organisations/:organisationId/field/properties",
    {
      schema: {
        params,
        response: {
          200: z.object({
            properties: z.array(
              z.object({
                id: z.string(),
                name: z.string(),
                jurisdictionCode: z.string(),
                unitCount: z.number(),
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "workorder.view");

        const { rows } = await client.query<{
          id: string;
          name: string;
          jurisdiction_code: string;
          unit_count: number;
        }>(
          `
          select p.id, p.name, p.jurisdiction_code,
                 (select count(*) from public.units u
                   where u.property_id = p.id and u.archived_at is null)::int as unit_count
          from public.properties p
          where p.archived_at is null
          order by p.name
          `,
        );

        return {
          properties: rows.map((r) => ({
            id: r.id,
            name: r.name,
            jurisdictionCode: r.jurisdiction_code,
            unitCount: r.unit_count,
          })),
        };
      });
    },
  );

  // ------------------------------------------------------------- audit

  app.get(
    "/organisations/:organisationId/audit",
    {
      schema: {
        params,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) }),
        response: { 200: z.object({ entries: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        // audit.view is held by Admin and Finance only. RLS enforces it again.
        requirePermission(context, "audit.view");

        const { rows } = await client.query(
          `
          select a.id::text as id, a.occurred_at, a.action, a.record_type, a.record_id,
                 a.actor_kind, a.changed_columns, a.request_id,
                 u.name as actor_name, u.email as actor_email
          from public.audit_entries a
          left join public.users u on u.id = a.actor_user_id
          order by a.occurred_at desc
          limit $1
          `,
          [request.query.limit],
        );

        return {
          entries: rows.map((r) => ({
            id: r.id,
            occurredAt: r.occurred_at,
            action: r.action,
            recordType: r.record_type,
            recordId: r.record_id,
            actorKind: r.actor_kind,
            actorName: r.actor_name ?? "System",
            actorEmail: r.actor_email,
            changedColumns: r.changed_columns ?? [],
            requestId: r.request_id,
          })),
        };
      });
    },
  );
}

function toApplication(row: Record<string, unknown>) {
  return {
    id: row["id"] as string,
    status: row["status"] as string,
    feeStatus: row["fee_status"] as string,
    fee: row["fee_amount"]
      ? { amount: row["fee_amount"] as string, currency: row["fee_currency"] as string }
      : null,
    submittedOn: row["submitted_on"] as string | null,
    decidedOn: row["decided_on"] as string | null,
    decidedByName: (row["decided_by_name"] as string | null) ?? null,
    source: (row["source"] as string | null) ?? "public_form",
    backgroundCheck: {
      status: (row["background_check_status"] as string | null) ?? "not_started",
      updatedAt: (row["background_check_updated_at"] as string | null) ?? null,
      updatedByName: (row["background_check_updated_by_name"] as string | null) ?? null,
    },
    currentStep: row["current_step"] as string | null,
    partyId: row["party_id"] as string,
    applicantName: row["applicant_name"] as string,
    email: row["email"] as string | null,
    phone: row["phone"] as string | null,
    avatarUrl: row["avatar_url"] as string | null,
    employer: row["employer"] as string | null,
    monthlyIncome: row["income_amount"]
      ? {
          amount: row["income_amount"] as string,
          currency: row["monthly_income_currency"] as string,
        }
      : null,
    propertyId: row["property_id"] as string,
    propertyName: row["property_name"] as string,
    jurisdictionCode: row["jurisdiction_code"] as string,
    unitLabel: row["unit_label"] as string | null,
    identityOutcome: (row["identity_outcome"] as string | null) ?? null,
    identityProvider: (row["identity_provider"] as string | null) ?? null,
    identityMatchedFields: (row["identity_matched_fields"] ?? []) as string[],
  };
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date.");

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function latestLocalDate(): string {
  return new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10);
}

function assertCompletionDate(completedOn: string, reportedOn: string): void {
  if (Number.isNaN(Date.parse(`${completedOn}T00:00:00Z`))) {
    throw unprocessable("That completion date is not a real date.");
  }
  if (completedOn > latestLocalDate()) {
    throw unprocessable("Work cannot be recorded as completed on a future date.");
  }
  if (completedOn < reportedOn) {
    throw unprocessable("Work cannot be completed before it was reported.");
  }
}

function assertOwnPaths(organisationId: string, paths: readonly string[]): void {
  const prefix = `${organisationId}/`;
  const foreign = paths.filter((path) => !path.startsWith(prefix) || path.includes(".."));
  if (foreign.length > 0) {
    throw unprocessable("One or more attachments do not belong to this organisation.");
  }
}

function maskDestination(destination: string): string {
  if (destination.includes("@")) {
    const [local = "", domain = ""] = destination.split("@");
    return `${local.slice(0, 2)}***@${domain}`;
  }
  const digits = destination.replace(/\D/g, "");
  return digits.length > 4 ? `***${digits.slice(-4)}` : "***";
}

function toWorkOrder(row: Record<string, unknown>) {
  return {
    id: row["id"] as string,
    reference: row["reference"] as string,
    title: row["title"] as string,
    description: row["description"] as string,
    category: row["category"] as string | null,
    urgency: row["urgency"] as string,
    status: row["status"] as string,
    reportedOn: row["reported_on"] as string,
    closedAt: row["closed_at"] as string | null,
    closeNote: row["close_note"] as string | null,
    intakeChannel: (row["intake_channel"] as string | null) ?? "staff",
    completedOn: (row["completed_on"] as string | null) ?? null,
    cost: row["cost_amount"]
      ? { amount: row["cost_amount"] as string, currency: row["cost_currency"] as string }
      : null,
    propertyName: row["property_name"] as string,
    unitLabel: row["unit_label"] as string | null,
    vendorName: row["vendor_name"] as string | null,
    vendorTrade: row["vendor_trade"] as string | null,
    reportedByName: row["reported_by_name"] as string | null,
  };
}
