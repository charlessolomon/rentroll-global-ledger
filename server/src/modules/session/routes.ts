import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { notFound } from "../../lib/errors.js";
import { PERMISSIONS } from "../../lib/access.js";

/**
 * The bootstrap call. One request answers everything the client needs before
 * it can render anything: who am I, which organisations do I belong to, and
 * in each one what may I do and which properties may I reach.
 *
 * This is the server-side replacement for src/lib/session-context.tsx, which
 * currently trusts a userId in localStorage. Membership and permissions are
 * returned by the server on every session load, so revoking someone's access
 * takes effect on their next request rather than whenever they clear storage.
 *
 * Note what is NOT returned: a token, a role name the client is expected to
 * branch on, or anything from another organisation. The permission array is
 * for RENDERING decisions only — every one of them is re-checked server-side.
 */

const membershipSchema = z.object({
  membershipId: z.string().uuid(),
  organisationId: z.string().uuid(),
  organisationName: z.string(),
  organisationLegalName: z.string(),
  organisationSlug: z.string(),
  organisationLogoUrl: z.string().nullable(),
  organisationBrandColor: z.string(),
  organisationCountry: z.enum(["NG", "US"]),
  reportingCurrency: z.enum(["NGN", "USD"]),
  jurisdictions: z.array(z.string()),
  roleKey: z.string(),
  roleLabel: z.string(),
  userClass: z.enum(["INTERNAL", "EXTERNAL"]),
  title: z.string().nullable(),
  permissions: z.array(z.enum(PERMISSIONS)),
  /** null means every property in the organisation. */
  scopePropertyIds: z.array(z.string().uuid()).nullable(),
});

const sessionSchema = z.object({
  user: z.object({
    id: z.string().uuid(),
    name: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
    avatarUrl: z.string().nullable(),
    userClass: z.enum(["INTERNAL", "EXTERNAL"]),
  }),
  memberships: z.array(membershipSchema),
});

interface SessionRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  avatar_url: string | null;
  user_class: "INTERNAL" | "EXTERNAL";
  memberships: unknown;
}

export async function sessionRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/session", { schema: { response: { 200: sessionSchema } } }, async (request) => {
    const auth = await fastify.requireAuth(request);

    return readAsUser(contextFrom(request), async (client) => {
      const { rows } = await client.query<SessionRow>(
        `
          select
            u.id, u.name, u.email, u.phone, u.avatar_url, u.user_class,
            coalesce(
              (
                select json_agg(m_row order by m_row->>'organisationName')
                from (
                  select json_build_object(
                    'membershipId',           m.id,
                    'organisationId',         o.id,
                    'organisationName',       o.name,
                    'organisationLegalName',  o.legal_name,
                    'organisationSlug',       o.slug,
                    'organisationLogoUrl',    o.logo_url,
                    'organisationBrandColor', o.brand_color,
                    'organisationCountry',    o.country,
                    'reportingCurrency',      o.reporting_currency,
                    'jurisdictions',          coalesce(
                      (select array_agg(oj.jurisdiction_code order by oj.jurisdiction_code)
                       from public.organisation_jurisdictions oj
                       where oj.organisation_id = o.id), '{}'
                    ),
                    'roleKey',   r.key,
                    'roleLabel', r.label,
                    'userClass', r.user_class,
                    'title',     m.title,
                    'permissions', coalesce(
                      (select array_agg(rp.permission order by rp.permission)
                       from public.role_permissions rp
                       where rp.role_id = m.role_id), '{}'
                    ),
                    'scopePropertyIds', case when m.scope_all then null else coalesce(
                      (select array_agg(s.property_id)
                       from public.membership_property_scope s
                       where s.membership_id = m.id), '{}'
                    ) end
                  ) as m_row
                  from public.memberships m
                  join public.roles r         on r.id = m.role_id
                  join public.organisations o on o.id = m.organisation_id
                  where m.user_id = u.id
                    and m.active
                    and o.archived_at is null
                ) sub
              ),
              '[]'::json
            ) as memberships
          from public.users u
          where u.id = $1
          `,
        [auth.id],
      );

      const row = rows[0];
      if (!row) {
        // Verified token, but no profile row. That means the account exists
        // in auth but was never provisioned, or has been removed. Either
        // way there is no session to return.
        throw notFound("Profile");
      }

      return {
        user: {
          id: row.id,
          name: row.name,
          email: row.email,
          phone: row.phone,
          avatarUrl: row.avatar_url,
          userClass: row.user_class,
        },
        memberships: row.memberships as z.infer<typeof membershipSchema>[],
      };
    });
  });
}
