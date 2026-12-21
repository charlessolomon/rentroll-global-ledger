import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { createClient } from "@supabase/supabase-js";
import { readAsUser, withElevated } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { badRequest, conflict, internal, unprocessable } from "../../lib/errors.js";
import {
  isPlatformAdmin,
  recordPlatformAction,
  requirePlatformAdmin,
  requirePlatformAssurance,
} from "../../lib/platform.js";
import { env } from "../../env.js";

const PLATFORM_READ_REASON =
  "A platform owner holds no membership in the organisations they administer, so RLS returns " +
  "them nothing. This reads ORGANISATION METADATA AND AGGREGATE COUNTS ONLY — never a " +
  "property, tenancy, person, payment, message or document row — after the caller has been " +
  "confirmed as a platform owner, and every write is written to platform_audit.";

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export async function platformRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/platform/me",
    { schema: { response: { 200: z.object({ platformAdmin: z.boolean() }) } } },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const platformAdmin = await readAsUser({ ...contextFrom(request) }, async (client) =>
        isPlatformAdmin(client, auth.id),
      );
      return { platformAdmin };
    },
  );

  app.get(
    "/platform/organisations",
    { schema: { response: { 200: z.object({ organisations: z.array(z.any()) }) } } },
    async (request) => {
      const auth = await fastify.requireAuth(request);

      return withElevated(
        contextFrom(request),
        async (client) => {
          await requirePlatformAdmin(client, {
            userId: auth.id,
            assuranceLevel: auth.assuranceLevel,
          });

          const { rows } = await client.query(
            `
            select o.id, o.slug, o.name, o.legal_name, o.country::text as country,
                   o.reporting_currency::text as reporting_currency,
                   o.support_email, o.support_phone, o.archived_at, o.created_at,
                   coalesce(j.codes, '{}') as jurisdictions,
                   coalesce(m.member_count, 0)::int as member_count,
                   coalesce(p.property_count, 0)::int as property_count,
                   coalesce(t.tenancy_count, 0)::int as tenancy_count,
                   lic.expires_on::text as licence_expires_on,
                   lic.registration_number as licence_number
              from public.organisations o
              left join lateral (
                select array_agg(oj.jurisdiction_code order by oj.jurisdiction_code) as codes
                  from public.organisation_jurisdictions oj
                 where oj.organisation_id = o.id
              ) j on true
              left join lateral (
                select count(*) as member_count from public.memberships ms
                 where ms.organisation_id = o.id and ms.active
              ) m on true
              left join lateral (
                select count(*) as property_count from public.properties pr
                 where pr.organisation_id = o.id and pr.archived_at is null
              ) p on true
              left join lateral (
                select count(*) as tenancy_count from public.tenancies te
                 where te.organisation_id = o.id and te.status in ('active', 'expiring')
              ) t on true
              left join lateral (
                select ol.expires_on, ol.registration_number
                  from public.organisation_licences ol
                 where ol.organisation_id = o.id
                 order by ol.expires_on desc nulls last
                 limit 1
              ) lic on true
             order by o.created_at desc
            `,
          );

          return {
            organisations: rows.map((row) => ({
              id: row.id,
              slug: row.slug,
              name: row.name,
              legalName: row.legal_name,
              country: row.country,
              reportingCurrency: row.reporting_currency,
              supportEmail: row.support_email,
              supportPhone: row.support_phone,
              jurisdictions: row.jurisdictions,
              memberCount: row.member_count,
              propertyCount: row.property_count,
              tenancyCount: row.tenancy_count,
              licenceExpiresOn: row.licence_expires_on,
              licenceNumber: row.licence_number,
              archivedAt: row.archived_at,
              createdAt: row.created_at,
            })),
          };
        },
        PLATFORM_READ_REASON,
      );
    },
  );

  app.get(
    "/platform/audit",
    {
      schema: {
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
        response: { 200: z.object({ entries: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);

      return withElevated(
        contextFrom(request),
        async (client) => {
          await requirePlatformAdmin(client, {
            userId: auth.id,
            assuranceLevel: auth.assuranceLevel,
          });

          const { rows } = await client.query(
            `
            select pa.id, pa.action, pa.detail, pa.occurred_at,
                   pa.organisation_id, o.name as organisation_name, u.name as actor_name
              from public.platform_audit pa
              left join public.organisations o on o.id = pa.organisation_id
              left join public.users u on u.id = pa.actor_user_id
             order by pa.occurred_at desc
             limit $1
            `,
            [request.query.limit],
          );

          return {
            entries: rows.map((row) => ({
              id: row.id,
              action: row.action,
              detail: row.detail,
              occurredAt: row.occurred_at,
              organisationId: row.organisation_id,
              organisationName: row.organisation_name,
              actorName: row.actor_name,
            })),
          };
        },
        PLATFORM_READ_REASON,
      );
    },
  );

  app.post(
    "/platform/organisations",
    {
      schema: {
        body: z.object({
          name: z.string().trim().min(2).max(200),
          legalName: z.string().trim().max(200).optional(),
          slug: z
            .string()
            .trim()
            .regex(/^[a-z0-9][a-z0-9-]*$/)
            .max(60)
            .optional(),
          country: z.enum(["NG", "US"]),
          reportingCurrency: z.enum(["NGN", "USD"]),
          jurisdictions: z.array(z.string().max(10)).min(1).max(10),
          supportEmail: z.string().email().optional(),
          supportPhone: z.string().max(40).optional(),
          brandColor: z
            .string()
            .regex(/^#[0-9a-fA-F]{6}$/)
            .optional(),
          adminName: z.string().trim().min(2).max(200),
          adminEmail: z.string().email(),
        }),
        response: {
          200: z.object({
            organisationId: z.string().uuid(),
            slug: z.string(),
            adminUserId: z.string().uuid(),
            invitationSent: z.boolean(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const body = request.body;
      const slug = body.slug ?? slugify(body.name);
      if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) {
        throw badRequest("That name does not produce a usable slug. Provide one explicitly.");
      }

      const adminEmail = body.adminEmail.trim().toLowerCase();

      await withElevated(
        contextFrom(request),
        async (client) => {
          await requirePlatformAdmin(client, {
            userId: auth.id,
            assuranceLevel: auth.assuranceLevel,
          });
          requirePlatformAssurance({ userId: auth.id, assuranceLevel: auth.assuranceLevel });

          const { rows: codes } = await client.query<{ code: string }>(
            "select code from public.jurisdictions where code = any($1::text[])",
            [body.jurisdictions],
          );
          const known = new Set(codes.map((row) => row.code));
          const missing = body.jurisdictions.filter((code) => !known.has(code));
          if (missing.length > 0) {
            throw unprocessable(`Unknown jurisdiction(s): ${missing.join(", ")}.`);
          }

          const { rows: existing } = await client.query<{ id: string }>(
            "select id from public.organisations where slug = $1",
            [slug],
          );
          if (existing[0]) {
            throw conflict(`An organisation already uses the slug "${slug}".`);
          }
        },
        PLATFORM_READ_REASON,
      );

      const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const { data: existingList, error: listError } = await admin.auth.admin.listUsers({
        page: 1,
        perPage: 200,
      });
      if (listError) throw internal("Could not reach the authentication service.", listError);

      const found = existingList.users.find(
        (user) => (user.email ?? "").toLowerCase() === adminEmail,
      );

      let authUserId = found?.id ?? null;
      let invitationSent = false;

      if (!authUserId) {
        const { data: invited, error: inviteError } =
          await admin.auth.admin.inviteUserByEmail(adminEmail);
        if (inviteError || !invited?.user) {
          throw internal("Could not invite the first administrator.", inviteError);
        }
        authUserId = invited.user.id;
        invitationSent = true;
      }

      const organisationId = await withElevated(
        contextFrom(request),
        async (client) => {
          await client.query(
            `insert into public.users (id, name, email, user_class)
             values ($1, $2, $3, 'INTERNAL')
             on conflict (id) do update set
               name = excluded.name, email = excluded.email, user_class = 'INTERNAL'`,
            [authUserId, body.adminName, adminEmail],
          );

          const { rows: orgRows } = await client.query<{ id: string }>(
            `insert into public.organisations
               (slug, name, legal_name, brand_color, country, reporting_currency,
                support_email, support_phone)
             values ($1, $2, $3, $4, $5::public.country_code, $6::public.currency_code, $7, $8)
             returning id`,
            [
              slug,
              body.name,
              body.legalName ?? body.name,
              body.brandColor ?? "#1F5C4A",
              body.country,
              body.reportingCurrency,
              body.supportEmail ?? null,
              body.supportPhone ?? null,
            ],
          );
          const newOrganisationId = orgRows[0]?.id;
          if (!newOrganisationId) throw internal("The organisation was not created.");

          for (const code of body.jurisdictions) {
            await client.query(
              `insert into public.organisation_jurisdictions (organisation_id, jurisdiction_code)
               values ($1, $2) on conflict do nothing`,
              [newOrganisationId, code],
            );
          }

          await client.query(
            "insert into public.ai_settings (organisation_id) values ($1) on conflict do nothing",
            [newOrganisationId],
          );

          const { rows: roleRows } = await client.query<{ id: string }>(
            "select id from public.roles where key = 'admin' and organisation_id is null",
          );
          const adminRoleId = roleRows[0]?.id;
          if (!adminRoleId) throw internal("The system admin role is missing.");

          await client.query(
            `insert into public.memberships
               (organisation_id, user_id, role_id, title, scope_all)
             values ($1, $2, $3, 'Administrator', true)
             on conflict (organisation_id, user_id) do update set
               role_id = excluded.role_id, scope_all = true, active = true`,
            [newOrganisationId, authUserId, adminRoleId],
          );

          await recordPlatformAction(client, {
            actorUserId: auth.id,
            action: "organisation.created",
            organisationId: newOrganisationId,
            detail: {
              slug,
              name: body.name,
              country: body.country,
              jurisdictions: body.jurisdictions,
              adminEmail,
              invitationSent,
            },
          });

          return newOrganisationId;
        },
        PLATFORM_READ_REASON,
      );

      return {
        organisationId,
        slug,
        adminUserId: authUserId,
        invitationSent,
      };
    },
  );
}
