import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser, withElevated } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import {
  loadOrgContext,
  requirePermission,
  requireVisibility,
  isInternal,
} from "../../lib/access.js";
import { badRequest, notFound } from "../../lib/errors.js";
import { findOrInviteAccount } from "../../lib/accounts.js";
import { env } from "../../env.js";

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

/**
 * An invitation names a person, a role and — for a scoped role — the exact
 * properties they may reach.
 *
 * scopePropertyIds distinguishes three states deliberately, and they are not
 * the same thing:
 *   absent / null   unrestricted within the organisation
 *   []              a member who reaches no property at all
 *   [ids]           exactly those
 */
const inviteBody = z
  .object({
    email: z.string().email().max(320),
    name: z.string().trim().min(1).max(200),
    roleKey: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
    title: z.string().trim().max(120).optional(),
    scopePropertyIds: z.array(z.string().uuid()).max(500).nullable().optional(),
    /** Links an owner or tenant to the person record their portal reads from. */
    partyId: z.string().uuid().optional(),
  })
  .strict();

export async function organisationRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/organisations/:organisationId",
    { schema: { params: orgIdParams, response: { 200: organisationSchema } } },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth, organisationId);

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
        const context = await loadOrgContext(client, auth, organisationId);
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
        const context = await loadOrgContext(client, auth, organisationId);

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

  /**
   * Invite someone into this organisation.
   *
   * This is how every account after the first one comes into existence. The
   * very first administrator of a brand new organisation cannot arrive this
   * way — they have nobody to invite them — and is created by
   * scripts/provision-org.mjs instead.
   *
   * user.invite is a STEP-UP permission (lib/access.ts): it is the
   * privilege-escalation route, since anyone who can invite can invite
   * themselves an administrator. requirePermission enforces the second factor
   * as well as the grant, so there is nothing extra to remember here.
   *
   * THREE TRANSACTIONS, IN THIS ORDER, AND THE ORDER IS THE POINT:
   *
   *   1. authorise    before any account exists. Refusing after creating a
   *                   login would leave a usable account behind for someone
   *                   who was never permitted to make one.
   *   2. account      GoTrue, outside any transaction — it is an HTTP call,
   *                   and holding a Postgres transaction open across one ties
   *                   a pooled connection to a third party's latency.
   *   3. rows         the membership goes in as the CALLER, so RLS re-checks
   *                   user.invite on the INSERT. Only the public.users row is
   *                   written elevated, because that table has no insert
   *                   policy for `authenticated` by design.
   *
   * Between 2 and 3 there is a window where an account exists with no
   * membership. That person sees "not set up in any organisation yet" on
   * sign-in and nothing else — no data, no standing. Re-running the invite
   * adopts the account and completes it, which is why every step is an upsert.
   */
  app.post(
    "/organisations/:organisationId/members",
    {
      schema: {
        params: orgIdParams,
        body: inviteBody,
        response: {
          200: z.object({
            membershipId: z.string().uuid(),
            userId: z.string().uuid(),
            email: z.string(),
            /** False when the person already had an account and was simply added. */
            invitationSent: z.boolean(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;
      const email = body.email.trim().toLowerCase();

      // ------------------------------------------------- 1. authorise
      const { roleId, roleUserClass } = await readAsUser(
        contextFrom(request, organisationId),
        async (client) => {
          const context = await loadOrgContext(client, auth, organisationId);
          requirePermission(context, "user.invite");

          const { rows: roleRows } = await client.query<{
            id: string;
            user_class: "INTERNAL" | "EXTERNAL";
          }>(
            `select id, user_class from public.roles
             where key = $1 and (organisation_id is null or organisation_id = $2)
             order by organisation_id nulls last
             limit 1`,
            [body.roleKey, organisationId],
          );
          const role = roleRows[0];
          if (!role) throw badRequest(`There is no role called "${body.roleKey}".`);

          // A scope is a list of properties in THIS organisation. Passing an id
          // from another one must not silently widen anything, and must not
          // confirm that the id exists either.
          if (body.scopePropertyIds && body.scopePropertyIds.length > 0) {
            const { rows: propertyRows } = await client.query<{ id: string }>(
              "select id from public.properties where organisation_id = $1 and id = any($2::uuid[])",
              [organisationId, body.scopePropertyIds],
            );
            if (propertyRows.length !== body.scopePropertyIds.length) {
              throw badRequest("One or more of those properties is not in this organisation.");
            }
          }

          // Linking a party is how an owner or a tenant gets a portal at all:
          // owner and portal routes resolve the signed-in person through
          // parties.user_id. It is meaningless for staff.
          if (body.partyId) {
            if (role.user_class !== "EXTERNAL") {
              throw badRequest(
                `A party can only be linked to an external role (owner, tenant, vendor). ` +
                  `"${body.roleKey}" is internal.`,
              );
            }
            const { rows: partyRows } = await client.query<{ user_id: string | null }>(
              "select user_id from public.parties where id = $1 and organisation_id = $2",
              [body.partyId, organisationId],
            );
            const party = partyRows[0];
            if (!party) throw notFound("Person");
          }

          return { roleId: role.id, roleUserClass: role.user_class };
        },
      );

      // ------------------------------------------------- 2. account
      const redirectTo = env.corsAllowedOrigins[0];
      const account = await findOrInviteAccount(
        email,
        body.name.trim(),
        redirectTo ? `${redirectTo}/app` : undefined,
      );

      // ------------------------------------------------- 3. rows
      await withElevated(
        contextFrom(request, organisationId),
        async (client) => {
          // public.users has no insert policy for `authenticated` — profiles
          // are created by the platform, never by another member — so this one
          // statement is elevated. It writes identity only: no membership, no
          // permission, nothing that grants access on its own.
          await client.query(
            `insert into public.users (id, name, email, user_class)
             values ($1, $2, $3, $4)
             on conflict (id) do update set
               name  = excluded.name,
               email = excluded.email`,
            [account.id, body.name.trim(), email, roleUserClass],
          );
        },
        "Creating the profile row for an invited account: public.users is written by the platform and has no insert policy for authenticated.",
      );

      const membershipId = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "user.invite");

        const scopeAll = body.scopePropertyIds === null || body.scopePropertyIds === undefined;

        const { rows } = await client.query<{ id: string }>(
          `insert into public.memberships (organisation_id, user_id, role_id, title, scope_all)
           values ($1, $2, $3, $4, $5)
           on conflict (organisation_id, user_id) do update set
             role_id   = excluded.role_id,
             title     = excluded.title,
             scope_all = excluded.scope_all,
             active    = true
           returning id`,
          [organisationId, account.id, roleId, body.title?.trim() ?? null, scopeAll],
        );

        const membership = rows[0];
        // The TypeScript check passed and RLS refused. The two layers
        // disagreeing is a defect, not a routine denial.
        if (!membership) {
          request.log.error(
            { organisationId, userId: auth.id },
            "user.invite granted in application layer but refused by RLS",
          );
          throw notFound("Organisation");
        }

        // Rebuilt wholesale rather than merged: an invite that names two
        // properties means those two, and leaving a third behind from a
        // previous scope would silently widen access on what reads as a
        // narrowing edit.
        await client.query(
          "delete from public.membership_property_scope where membership_id = $1",
          [membership.id],
        );
        if (!scopeAll && body.scopePropertyIds && body.scopePropertyIds.length > 0) {
          await client.query(
            `insert into public.membership_property_scope (membership_id, property_id)
             select $1, unnest($2::uuid[])`,
            [membership.id, body.scopePropertyIds],
          );
        }

        if (body.partyId) {
          await client.query(
            "update public.parties set user_id = $1 where id = $2 and organisation_id = $3",
            [account.id, body.partyId, organisationId],
          );
        }

        return membership.id;
      });

      return {
        membershipId,
        userId: account.id,
        email: account.email,
        invitationSent: account.invited,
      };
    },
  );
}
