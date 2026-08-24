import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission } from "../../lib/access.js";
import { notFound } from "../../lib/errors.js";

/**
 * Organisation settings: notification templates, AI feature toggles, licences.
 *
 * EVERY ALERT IS A ROW, not a branch in code. The reminder ladder differs by
 * rent cycle — annual rent needs a long runway (90/60/30/7 days), monthly needs
 * 14 and 3 — and by channel, which differs by market: email and WhatsApp for
 * Nigeria, email and SMS for the USA. None of that belongs in a switch
 * statement, because it changes per customer.
 *
 * Templates cascade: a row with organisation_id NULL is the platform default,
 * and an organisation's own row overrides it for the same
 * (alert_key, channel, locale). Editing a default therefore CREATES an override
 * rather than mutating the default for everyone.
 */

const params = z.object({ organisationId: z.string().uuid() });

/** The alert catalogue. Adding one here makes it configurable everywhere. */
export const ALERT_KEYS = [
  "rent_due_90",
  "rent_due_60",
  "rent_due_30",
  "rent_due_14",
  "rent_due_7",
  "rent_due_3",
  "payment_received",
  "part_payment_received",
  "tenancy_expiring_120",
  "tenancy_expiring_90",
  "tenancy_expiring_60",
  "application_incomplete_24",
  "application_incomplete_72",
  "work_order_status",
  "compliance_due_30",
  "compliance_due_7",
  // A copy of an in-app message pushed to a real channel. Configurable like
  // every other alert, so an organisation that only wants the thread can turn
  // the email copy off without a code change.
  "message_received",
  "document_signature_request",
  "document_signature_reminder",
] as const;

export async function settingsRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------- notification templates

  app.get(
    "/organisations/:organisationId/notification-templates",
    {
      schema: { params, response: { 200: z.object({ templates: z.array(z.any()) }) } },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "org.settings");

        // distinct on picks the organisation's row over the platform default
        // for each (alert_key, channel, locale), because NULLs sort last.
        const { rows } = await client.query(
          `
          select distinct on (t.alert_key, t.channel, t.locale)
                 t.id, t.alert_key, t.channel, t.locale, t.subject, t.body, t.enabled,
                 (t.organisation_id is not null) as is_override
          from public.notification_templates t
          where t.organisation_id = $1 or t.organisation_id is null
          order by t.alert_key, t.channel, t.locale, t.organisation_id nulls last
          `,
          [organisationId],
        );

        return {
          templates: rows.map((t) => ({
            id: t.id,
            alertKey: t.alert_key,
            channel: t.channel,
            locale: t.locale,
            subject: t.subject,
            body: t.body,
            enabled: t.enabled,
            isOverride: t.is_override,
          })),
        };
      });
    },
  );

  app.put(
    "/organisations/:organisationId/notification-templates",
    {
      schema: {
        params,
        body: z.object({
          alertKey: z.enum(ALERT_KEYS),
          channel: z.enum(["email", "sms", "whatsapp", "in_app"]),
          locale: z.string().max(10).default("en"),
          subject: z.string().max(300).nullable().optional(),
          body: z.string().min(1).max(4000),
          enabled: z.boolean().default(true),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "org.settings");

        // Always an upsert against THIS organisation's row. The platform
        // default is never touched — a customer editing their reminder copy
        // must not change it for every other customer.
        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.notification_templates
            (organisation_id, alert_key, channel, locale, subject, body, enabled)
          values ($1, $2, $3::public.notification_channel, $4, $5, $6, $7)
          on conflict (organisation_id, alert_key, channel, locale)
          do update set subject = excluded.subject,
                        body    = excluded.body,
                        enabled = excluded.enabled,
                        updated_at = now()
          returning id
          `,
          [
            organisationId,
            body.alertKey,
            body.channel,
            body.locale,
            body.subject ?? null,
            body.body,
            body.enabled,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Template");
        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------- AI settings

  app.get(
    "/organisations/:organisationId/ai-settings",
    { schema: { params, response: { 200: z.object({ settings: z.any() }) } } },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "org.settings");

        const { rows } = await client.query(
          `select draft_message, application_summary, maintenance_triage, explain_clause,
                  portfolio_query, statement_notes, listing_description, updated_at
             from public.ai_settings where organisation_id = $1`,
          [organisationId],
        );

        // An organisation with no row has never configured AI. Every feature
        // defaults ON, matching the table's own defaults.
        const settings = rows[0] ?? {
          draft_message: true,
          application_summary: true,
          maintenance_triage: true,
          explain_clause: true,
          portfolio_query: true,
          statement_notes: true,
          listing_description: true,
          updated_at: null,
        };

        return {
          settings: {
            draftMessage: settings.draft_message,
            applicationSummary: settings.application_summary,
            maintenanceTriage: settings.maintenance_triage,
            explainClause: settings.explain_clause,
            portfolioQuery: settings.portfolio_query,
            statementNotes: settings.statement_notes,
            listingDescription: settings.listing_description,
            updatedAt: settings.updated_at,
          },
        };
      });
    },
  );

  app.patch(
    "/organisations/:organisationId/ai-settings",
    {
      schema: {
        params,
        body: z.object({
          draftMessage: z.boolean().optional(),
          applicationSummary: z.boolean().optional(),
          maintenanceTriage: z.boolean().optional(),
          explainClause: z.boolean().optional(),
          portfolioQuery: z.boolean().optional(),
          statementNotes: z.boolean().optional(),
          listingDescription: z.boolean().optional(),
        }),
        response: { 200: z.object({ organisationId: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "org.settings");

        // Fixed map keyed by the validated body — no caller string reaches SQL.
        const columns: Record<keyof typeof body, string> = {
          draftMessage: "draft_message",
          applicationSummary: "application_summary",
          maintenanceTriage: "maintenance_triage",
          explainClause: "explain_clause",
          portfolioQuery: "portfolio_query",
          statementNotes: "statement_notes",
          listingDescription: "listing_description",
        };

        const assignments: string[] = [];
        const values: unknown[] = [organisationId];
        for (const [key, column] of Object.entries(columns)) {
          const value = body[key as keyof typeof body];
          if (value === undefined) continue;
          values.push(value);
          assignments.push(`${column} = $${values.length}`);
        }

        if (assignments.length === 0) return { organisationId };

        await client.query(
          `
          insert into public.ai_settings (organisation_id) values ($1)
          on conflict (organisation_id) do nothing
          `,
          [organisationId],
        );

        await client.query(
          `update public.ai_settings
              set ${assignments.join(", ")}, updated_at = now()
            where organisation_id = $1`,
          values,
        );

        return { organisationId };
      });
    },
  );

  // ------------------------------------------------------- licences

  /**
   * Agent licensing (Nigeria, LASRERA register).
   *
   * About OUR CUSTOMER, captured at onboarding — not about a tenant and not
   * about an agreement. The expiry drives a badge on that organisation's public
   * forms and a warning to the admin at 60 and 30 days.
   */
  app.get(
    "/organisations/:organisationId/licences",
    { schema: { params, response: { 200: z.object({ licences: z.array(z.any()) }) } } },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth.id, organisationId);

        const { rows } = await client.query(
          `select id, body, registration_number, issued_on, expires_on,
                  (expires_on - current_date) as days_until_expiry
             from public.organisation_licences
            where organisation_id = $1
            order by expires_on`,
          [organisationId],
        );

        return {
          licences: rows.map((l) => ({
            id: l.id,
            body: l.body,
            registrationNumber: l.registration_number,
            issuedOn: l.issued_on,
            expiresOn: l.expires_on,
            daysUntilExpiry: l.days_until_expiry,
          })),
        };
      });
    },
  );

  app.put(
    "/organisations/:organisationId/licences",
    {
      schema: {
        params,
        body: z.object({
          body: z.string().min(1).max(120),
          registrationNumber: z.string().min(1).max(120),
          issuedOn: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .nullable()
            .optional(),
          expiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "org.settings");

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.organisation_licences
            (organisation_id, body, registration_number, issued_on, expires_on)
          values ($1, $2, $3, $4::date, $5::date)
          on conflict (organisation_id, body)
          do update set registration_number = excluded.registration_number,
                        issued_on  = excluded.issued_on,
                        expires_on = excluded.expires_on,
                        updated_at = now()
          returning id
          `,
          [
            organisationId,
            input.body,
            input.registrationNumber,
            input.issuedOn ?? null,
            input.expiresOn,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Licence");
        return { id: row.id };
      });
    },
  );
}
