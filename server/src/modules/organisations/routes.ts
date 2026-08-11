import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import {
  loadOrgContext,
  requirePermission,
  requireVisibility,
  isInternal,
} from "../../lib/access.js";
import { notFound } from "../../lib/errors.js";

/**
 * Organisation profile, licensing and the member directory.
 *
 * Every handler follows the same three steps, in this order, and the order is
 * the point:
 *
 *   1. authenticate            who is calling
 *   2. loadOrgContext          what is their standing in THIS organisation
 *   3. requirePermission       may they do this specific thing
 *
 * Step 2 throws 404, not 403, when there is no membership. A person who does
 * not belong to an organisation must not be able to confirm it exists by
 * probing its id.
 */

const orgIdParams = z.object({ organisationId: z.string().uuid() });

const licenceSchema = z.object({
  id: z.string().uuid(),
  body: z.string(),
  registrationNumber: z.string(),
  issuedOn: z.string().nullable(),
  expiresOn: z.string(),
  /** Negative once expired. Drives the 60- and 30-day admin warnings. */
  daysUntilExpiry: z.number().int(),
});

const organisationSchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  name: z.string(),
  legalName: z.string(),
  logoUrl: z.string().nullable(),
  brandColor: z.string(),
  country: z.enum(["NG", "US"]),
  reportingCurrency: z.enum(["NGN", "USD"]),
  supportEmail: z.string().nullable(),
  supportPhone: z.string().nullable(),
  jurisdictions: z.array(z.string()),
  licences: z.array(licenceSchema),
});

const memberSchema = z.object({
  membershipId: z.string().uuid(),
  userId: z.string().uuid(),
  name: z.string(),
  email: z.string(),
  avatarUrl: z.string().nullable(),
  roleKey: z.string(),
  roleLabel: z.string(),
  userClass: z.enum(["INTERNAL", "EXTERNAL"]),
  title: z.string().nullable(),
  active: z.boolean(),
  scopePropertyIds: z.array(z.string().uuid()).nullable(),
});

const patchBody = z
  .object({
    name: z.string().trim().min(1).max(200),
    legalName: z.string().trim().min(1).max(300),
    logoUrl: z.string().url().max(2000).nullable(),
    brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Expected a hex colour such as #1F5C4A."),
    supportEmail: z.string().email().max(320).nullable(),
    supportPhone: z.string().trim().max(40).nullable(),
  })
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: "No fields to update." });

// Deliberately absent from patchBody: slug, country and reporting_currency.
// Changing a slug breaks every shareable application link already in
// circulation; changing the reporting currency silently re-denominates every
// historical statement. Both are migrations of the organisation, not edits,
// and neither belongs behind a PATCH.

export async function organisationRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/organisations/:organisationId",
    { schema: { params: orgIdParams, response: { 200: organisationSchema } } },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth.id, organisationId);

        const { rows } = await client.query(
          `
          select
            o.id, o.slug, o.name, o.legal_name, o.logo_url, o.brand_color,
            o.country, o.reporting_currency, o.support_email, o.support_phone,
            coalesce(
              (select array_agg(oj.jurisdiction_code order by oj.jurisdiction_code)
               from public.organisation_jurisdictions oj
               where oj.organisation_id = o.id),
              '{}'
            ) as jurisdictions,
            coalesce(
              (select json_agg(json_build_object(
                 'id', l.id,
                 'body', l.body,
                 'registrationNumber', l.registration_number,
                 'issuedOn', l.issued_on,
                 'expiresOn', l.expires_on,
                 'daysUntilExpiry', (l.expires_on - current_date)
               ) order by l.expires_on)
               from public.organisation_licences l
               where l.organisation_id = o.id),
              '[]'::json
            ) as licences
          from public.organisations o
          where o.id = $1
          `,
          [organisationId],
        );

        const row = rows[0];
        // loadOrgContext already proved membership, so an empty result here can
        // only mean the organisation was archived out from under the request.
        if (!row) throw notFound("Organisation");

        return {
          id: row.id,
          slug: row.slug,
          name: row.name,
          legalName: row.legal_name,
          logoUrl: row.logo_url,
          brandColor: row.brand_color,
          country: row.country,
          reportingCurrency: row.reporting_currency,
          supportEmail: row.support_email,
          supportPhone: row.support_phone,
          jurisdictions: row.jurisdictions,
          licences: row.licences,
        };
      });
    },
  );

  app.patch(
    "/organisations/:organisationId",
    {
      schema: {
        params: orgIdParams,
        body: patchBody,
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

        // Column names come from a fixed map keyed by the validated body, never
        // from the request. There is no path by which a caller-supplied string
        // reaches the SQL text.
        const columns: Record<keyof typeof body, string> = {
          name: "name",
          legalName: "legal_name",
          logoUrl: "logo_url",
          brandColor: "brand_color",
          supportEmail: "support_email",
          supportPhone: "support_phone",
        };

        const assignments: string[] = [];
        const values: unknown[] = [organisationId];
        for (const [key, column] of Object.entries(columns)) {
          const value = body[key as keyof typeof body];
          if (value === undefined) continue;
          values.push(value);
          assignments.push(`${column} = $${values.length}`);
        }

        const { rows } = await client.query<{ id: string }>(
          `update public.organisations set ${assignments.join(", ")} where id = $1 returning id`,
          values,
        );

        // RLS re-checks org.settings on the UPDATE. Zero rows means the policy
        // refused what the TypeScript check allowed — the two layers disagreeing
        // is a bug worth surfacing loudly, not a silent no-op.
        const updated = rows[0];
        if (!updated) {
          request.log.error(
            { organisationId, userId: auth.id },
            "org.settings granted in application layer but refused by RLS",
          );
          throw notFound("Organisation");
        }

        return { id: updated.id };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/members",
    {
      schema: {
        params: orgIdParams,
        response: { 200: z.object({ members: z.array(memberSchema) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);

        // The staff directory is staff-only. A tenant must never be able to
        // enumerate an agency's people, and 404 keeps even the endpoint's
        // applicability from leaking.
        if (!isInternal(context)) throw notFound("Record");
        requireVisibility(context, "property.view");

        const { rows } = await client.query(
          `
          select
            m.id as membership_id, u.id as user_id, u.name, u.email, u.avatar_url,
            r.key as role_key, r.label as role_label, r.user_class,
            m.title, m.active,
            case when m.scope_all then null else coalesce(
              (select array_agg(s.property_id)
               from public.membership_property_scope s
               where s.membership_id = m.id),
              '{}'
            ) end as scope_property_ids
          from public.memberships m
          join public.users u on u.id = m.user_id
          join public.roles r on r.id = m.role_id
          where m.organisation_id = $1
          order by r.user_class, u.name
          `,
          [organisationId],
        );

        return {
          members: rows.map((row) => ({
            membershipId: row.membership_id,
            userId: row.user_id,
            name: row.name,
            email: row.email,
            avatarUrl: row.avatar_url,
            roleKey: row.role_key,
            roleLabel: row.role_label,
            userClass: row.user_class,
            title: row.title,
            active: row.active,
            scopePropertyIds: row.scope_property_ids,
          })),
        };
      });
    },
  );
}
