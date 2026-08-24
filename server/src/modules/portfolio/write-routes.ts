import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { withUser, type Queryable } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requireInScope, requirePermission } from "../../lib/access.js";
import { conflict, notFound, unprocessable } from "../../lib/errors.js";

/**
 * CREATING AND EDITING THE PORTFOLIO.
 *
 * Everything before this module could read a property. Nothing could make one —
 * which meant the product could not be set up from scratch at all, only
 * demonstrated against seeded data.
 *
 * Four rules shape what follows:
 *
 *   THE JURISDICTION MUST BE ONE THE ORGANISATION HAS ENABLED. A property is
 *   the thing that decides which fee stack, which compliance rows and which
 *   government touchpoints apply, so a Lagos agency creating a Texas property
 *   by typo would silently acquire FCRA screens and lose stamp duty. Refused
 *   here with a message naming what they do have.
 *
 *   THE APPLICATION SLUG IS NEVER REUSED. It appears in a public URL that
 *   needs no login. Reusing one would make an old link resolve to a different
 *   property — someone's application landing on a stranger's flat.
 *
 *   ARCHIVE, NEVER DELETE. A property carries tenancies, charges, payments and
 *   an audit trail. `archived_at` takes it out of every list while leaving the
 *   history that references it intact.
 *
 *   SCOPE IS CHECKED ON EDIT, NOT ONLY ON READ. An agent scoped to two
 *   properties cannot edit a third, and finds it absent rather than forbidden.
 */

const orgParams = z.object({ organisationId: z.string().uuid() });

const PROPERTY_TYPES = [
  "apartment_block",
  "detached",
  "terrace",
  "duplex",
  "condo",
  "land",
] as const;

const RENT_CYCLES = ["annual", "biannual", "quarterly", "monthly"] as const;
const UNIT_STATUSES = ["occupied", "vacant", "notice", "offline"] as const;

/** Money in, as a decimal string. Never a JS number — see lib/db.ts. */
const decimal = z.string().regex(/^\d+(\.\d{1,4})?$/, "Money must be a decimal string.");

/**
 * Turns a property name into a URL-safe slug.
 *
 * Deliberately lossy and deliberately conservative: anything that is not a
 * lowercase letter or digit becomes a hyphen, runs collapse, and the result is
 * trimmed to the column's 80-character limit. A name of pure punctuation would
 * yield an empty string, so the caller supplies a fallback.
 */
function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/**
 * Finds a slug nobody has ever used.
 *
 * Checks against EVERY property, including archived ones and those in other
 * organisations, because the slug is globally unique and a public URL must
 * never resolve to a property other than the one it was issued for. The suffix
 * walk is bounded; past the bound it falls back to a random tail rather than
 * looping.
 */
async function uniqueSlug(client: Queryable, base: string): Promise<string> {
  const root = slugify(base) || "property";

  for (let attempt = 0; attempt < 25; attempt += 1) {
    const candidate = attempt === 0 ? root : `${root}-${attempt + 1}`;
    const { rows } = await client.query<{ taken: boolean }>(
      `select exists (select 1 from public.properties where application_slug = $1) as taken`,
      [candidate],
    );
    if (!rows[0]?.taken) return candidate;
  }

  return `${root}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Refuses a jurisdiction the organisation has not enabled, and says which it has. */
async function assertJurisdictionEnabled(
  client: Queryable,
  organisationId: string,
  jurisdictionCode: string,
): Promise<void> {
  const { rows } = await client.query<{ enabled: boolean; available: string[] }>(
    `
    select
      exists (
        select 1 from public.organisation_jurisdictions oj
        where oj.organisation_id = $1 and oj.jurisdiction_code = $2
      ) as enabled,
      coalesce((
        select array_agg(oj.jurisdiction_code order by oj.jurisdiction_code)
        from public.organisation_jurisdictions oj
        where oj.organisation_id = $1
      ), '{}') as available
    `,
    [organisationId, jurisdictionCode],
  );

  const row = rows[0];
  if (row?.enabled) return;

  const available = row?.available ?? [];
  throw unprocessable(
    available.length > 0
      ? `This organisation does not operate in ${jurisdictionCode}. It operates in ${available.join(", ")}.`
      : `This organisation has no jurisdictions enabled yet. Add one under Settings before creating a property.`,
    { jurisdictionCode, available },
  );
}

/**
 * The fee mode and the amount have to agree.
 *
 * The database enforces this too (properties_fee_shape), but a check
 * constraint surfaces as "that change is not allowed", which tells an agent
 * nothing about which of the two fields to fix.
 */
function normaliseFee(input: {
  applicationFeeMode: "none" | "fixed" | "custom";
  applicationFeeAmount?: string | undefined;
  applicationFeeCurrency?: "NGN" | "USD" | undefined;
}): { amount: string | null; currency: string | null } {
  if (input.applicationFeeMode === "none") {
    return { amount: null, currency: null };
  }

  if (!input.applicationFeeAmount || !input.applicationFeeCurrency) {
    throw unprocessable(
      "An application fee of this kind needs both an amount and a currency. " +
        "Choose 'no fee' if this property should not charge one.",
    );
  }

  return { amount: input.applicationFeeAmount, currency: input.applicationFeeCurrency };
}

export async function portfolioWriteRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------- properties

  app.post(
    "/organisations/:organisationId/properties",
    {
      schema: {
        params: orgParams,
        body: z.object({
          name: z.string().min(1).max(200),
          addressLine: z.string().min(1).max(300),
          city: z.string().min(1).max(120),
          region: z.string().min(1).max(120),
          jurisdictionCode: z.string().min(2).max(10),
          propertyType: z.enum(PROPERTY_TYPES),
          description: z.string().max(4000).default(""),
          yearBuilt: z.number().int().min(1800).max(2100).optional(),
          coverPhotoUrl: z.string().max(600).optional(),
          applicationFeeMode: z.enum(["none", "fixed", "custom"]).default("none"),
          applicationFeeAmount: decimal.optional(),
          applicationFeeCurrency: z.enum(["NGN", "USD"]).optional(),
          applicationsOpen: z.boolean().default(true),
        }),
        response: {
          200: z.object({ id: z.string().uuid(), applicationSlug: z.string() }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "property.create");

        await assertJurisdictionEnabled(client, organisationId, input.jurisdictionCode);
        const fee = normaliseFee(input);
        const applicationSlug = await uniqueSlug(client, input.name);

        const { rows } = await client.query<{ id: string; application_slug: string }>(
          `
          insert into public.properties
            (organisation_id, jurisdiction_code, name, address_line, city, region,
             property_type, description, year_built, cover_photo_url,
             application_fee_mode, application_fee_amount, application_fee_currency,
             application_slug, applications_open)
          values ($1, $2, $3, $4, $5, $6, $7::public.property_type, $8, $9, $10,
                  $11::public.application_fee_mode, $12, $13::public.currency_code, $14, $15)
          returning id, application_slug
          `,
          [
            organisationId,
            input.jurisdictionCode,
            input.name,
            input.addressLine,
            input.city,
            input.region,
            input.propertyType,
            input.description,
            input.yearBuilt ?? null,
            input.coverPhotoUrl ?? null,
            input.applicationFeeMode,
            fee.amount,
            fee.currency,
            applicationSlug,
            input.applicationsOpen,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Property");

        // A scoped agent who creates a property must be able to see it
        // afterwards. Without this the row exists, RLS excludes it from their
        // scope, and the create appears to have silently failed.
        if (context.propertyScope !== null) {
          await client.query(
            `
            insert into public.membership_property_scope (membership_id, property_id)
            values ($1, $2)
            on conflict do nothing
            `,
            [context.membershipId, row.id],
          );
        }

        return { id: row.id, applicationSlug: row.application_slug };
      });
    },
  );

  app.patch(
    "/organisations/:organisationId/properties/:propertyId",
    {
      schema: {
        params: orgParams.extend({ propertyId: z.string().uuid() }),
        body: z.object({
          name: z.string().min(1).max(200).optional(),
          addressLine: z.string().min(1).max(300).optional(),
          city: z.string().min(1).max(120).optional(),
          region: z.string().min(1).max(120).optional(),
          propertyType: z.enum(PROPERTY_TYPES).optional(),
          description: z.string().max(4000).optional(),
          yearBuilt: z.number().int().min(1800).max(2100).nullable().optional(),
          coverPhotoUrl: z.string().max(600).nullable().optional(),
          applicationFeeMode: z.enum(["none", "fixed", "custom"]).optional(),
          applicationFeeAmount: decimal.nullable().optional(),
          applicationFeeCurrency: z.enum(["NGN", "USD"]).nullable().optional(),
          applicationsOpen: z.boolean().optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, propertyId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "property.edit");
        requireInScope(context, propertyId);

        // The jurisdiction is deliberately NOT editable. It decides the fee
        // stack, the compliance rows and the government touchpoints, and
        // tenancies already raised under the old one would silently reinterpret
        // themselves. Archive and re-create instead.

        // The fee mode and amount move together, so the current row is needed
        // to validate a partial update of either one.
        const { rows: currentRows } = await client.query<{
          application_fee_mode: "none" | "fixed" | "custom";
          fee_amount: string | null;
          application_fee_currency: "NGN" | "USD" | null;
        }>(
          `select application_fee_mode, application_fee_amount::text as fee_amount,
                  application_fee_currency
             from public.properties where id = $1`,
          [propertyId],
        );

        const current = currentRows[0];
        if (!current) throw notFound("Property");

        const mode = input.applicationFeeMode ?? current.application_fee_mode;
        const fee = normaliseFee({
          applicationFeeMode: mode,
          applicationFeeAmount:
            input.applicationFeeAmount === undefined
              ? (current.fee_amount ?? undefined)
              : (input.applicationFeeAmount ?? undefined),
          applicationFeeCurrency:
            input.applicationFeeCurrency === undefined
              ? (current.application_fee_currency ?? undefined)
              : (input.applicationFeeCurrency ?? undefined),
        });

        const { rows } = await client.query<{ id: string }>(
          `
          update public.properties
             set name             = coalesce($2, name),
                 address_line     = coalesce($3, address_line),
                 city             = coalesce($4, city),
                 region           = coalesce($5, region),
                 property_type    = coalesce($6::public.property_type, property_type),
                 description      = coalesce($7, description),
                 year_built       = case when $8::boolean then $9::int else year_built end,
                 cover_photo_url  = case when $10::boolean then $11::text else cover_photo_url end,
                 application_fee_mode     = $12::public.application_fee_mode,
                 application_fee_amount   = $13,
                 application_fee_currency = $14::public.currency_code,
                 applications_open        = coalesce($15, applications_open)
           where id = $1
           returning id
          `,
          [
            propertyId,
            input.name ?? null,
            input.addressLine ?? null,
            input.city ?? null,
            input.region ?? null,
            input.propertyType ?? null,
            input.description ?? null,
            // A nullable field needs "was it sent at all" separately from its
            // value, so that clearing it and leaving it alone stay distinct.
            input.yearBuilt !== undefined,
            input.yearBuilt ?? null,
            input.coverPhotoUrl !== undefined,
            input.coverPhotoUrl ?? null,
            mode,
            fee.amount,
            fee.currency,
            input.applicationsOpen ?? null,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Property");
        return { id: row.id };
      });
    },
  );

  /**
   * Archives a property.
   *
   * Refused while a tenancy is still live on it. A property archived out from
   * under an active tenancy would leave charges accruing against something no
   * screen lists — the tenant keeps owing rent on a building that has vanished
   * from the product.
   */
  app.post(
    "/organisations/:organisationId/properties/:propertyId/archive",
    {
      schema: {
        params: orgParams.extend({ propertyId: z.string().uuid() }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, propertyId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "property.edit");
        requireInScope(context, propertyId);

        const { rows: liveRows } = await client.query<{ live: number }>(
          `
          select count(*)::int as live
          from public.tenancies
          where property_id = $1 and status in ('active', 'expiring', 'pending_signature')
          `,
          [propertyId],
        );

        const live = liveRows[0]?.live ?? 0;
        if (live > 0) {
          throw conflict(
            `This property still has ${live} live tenanc${live === 1 ? "y" : "ies"}. ` +
              "End them before archiving it.",
          );
        }

        const { rows } = await client.query<{ id: string }>(
          `
          update public.properties
             set archived_at = now(), applications_open = false
           where id = $1 and archived_at is null
           returning id
          `,
          [propertyId],
        );

        const row = rows[0];
        if (!row) throw notFound("Property");
        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------------- units

  app.post(
    "/organisations/:organisationId/properties/:propertyId/units",
    {
      schema: {
        params: orgParams.extend({ propertyId: z.string().uuid() }),
        body: z.object({
          label: z.string().min(1).max(80),
          bedrooms: z.number().int().min(0).max(50).default(0),
          bathrooms: z.number().int().min(0).max(50).default(0),
          sizeSqm: z.number().positive().max(100_000).optional(),
          marketRentAmount: decimal,
          marketRentCurrency: z.enum(["NGN", "USD"]),
          rentCycle: z.enum(RENT_CYCLES),
          amenities: z.array(z.string().max(60)).max(40).default([]),
          status: z.enum(UNIT_STATUSES).default("vacant"),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, propertyId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "unit.edit");
        requireInScope(context, propertyId);

        // A duplicate label is a unique-constraint violation, which surfaces as
        // "that record already exists" — true but unhelpful when the agent is
        // looking at a form with six fields on it.
        const { rows: existing } = await client.query<{ id: string }>(
          `select id from public.units where property_id = $1 and label = $2`,
          [propertyId, input.label],
        );
        if (existing[0]) {
          throw conflict(`This property already has a unit called "${input.label}".`);
        }

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.units
            (organisation_id, property_id, label, bedrooms, bathrooms, size_sqm,
             market_rent_amount, market_rent_currency, rent_cycle, amenities, status)
          values ($1, $2, $3, $4, $5, $6,
                  $7, $8::public.currency_code, $9::public.rent_cycle, $10, $11::public.unit_status)
          returning id
          `,
          [
            organisationId,
            propertyId,
            input.label,
            input.bedrooms,
            input.bathrooms,
            input.sizeSqm ?? null,
            input.marketRentAmount,
            input.marketRentCurrency,
            input.rentCycle,
            input.amenities,
            input.status,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Unit");
        return { id: row.id };
      });
    },
  );

  app.patch(
    "/organisations/:organisationId/units/:unitId",
    {
      schema: {
        params: orgParams.extend({ unitId: z.string().uuid() }),
        body: z.object({
          label: z.string().min(1).max(80).optional(),
          bedrooms: z.number().int().min(0).max(50).optional(),
          bathrooms: z.number().int().min(0).max(50).optional(),
          sizeSqm: z.number().positive().max(100_000).nullable().optional(),
          marketRentAmount: decimal.optional(),
          marketRentCurrency: z.enum(["NGN", "USD"]).optional(),
          rentCycle: z.enum(RENT_CYCLES).optional(),
          amenities: z.array(z.string().max(60)).max(40).optional(),
          status: z.enum(UNIT_STATUSES).optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, unitId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "unit.edit");

        const { rows: unitRows } = await client.query<{ property_id: string; status: string }>(
          `select property_id, status from public.units where id = $1`,
          [unitId],
        );
        const unit = unitRows[0];
        if (!unit) throw notFound("Unit");
        requireInScope(context, unit.property_id);

        // Occupancy is derived from tenancies. Letting an agent hand-set a unit
        // to vacant while somebody lives in it would put the unit list and the
        // tenancy list into permanent disagreement.
        if (
          input.status !== undefined &&
          unit.status === "occupied" &&
          input.status !== "occupied"
        ) {
          const { rows: liveRows } = await client.query<{ live: number }>(
            `
            select count(*)::int as live from public.tenancies
            where unit_id = $1 and status in ('active', 'expiring')
            `,
            [unitId],
          );
          if ((liveRows[0]?.live ?? 0) > 0) {
            throw conflict(
              "This unit has a live tenancy, so it cannot be marked anything but occupied. " +
                "End the tenancy first.",
            );
          }
        }

        const { rows } = await client.query<{ id: string }>(
          `
          update public.units
             set label                = coalesce($2, label),
                 bedrooms             = coalesce($3, bedrooms),
                 bathrooms            = coalesce($4, bathrooms),
                 size_sqm             = case when $5::boolean then $6::numeric else size_sqm end,
                 market_rent_amount   = coalesce($7, market_rent_amount),
                 market_rent_currency = coalesce($8::public.currency_code, market_rent_currency),
                 rent_cycle           = coalesce($9::public.rent_cycle, rent_cycle),
                 amenities            = coalesce($10, amenities),
                 status               = coalesce($11::public.unit_status, status)
           where id = $1
           returning id
          `,
          [
            unitId,
            input.label ?? null,
            input.bedrooms ?? null,
            input.bathrooms ?? null,
            input.sizeSqm !== undefined,
            input.sizeSqm ?? null,
            input.marketRentAmount ?? null,
            input.marketRentCurrency ?? null,
            input.rentCycle ?? null,
            input.amenities ?? null,
            input.status ?? null,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Unit");
        return { id: row.id };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/units/:unitId/archive",
    {
      schema: {
        params: orgParams.extend({ unitId: z.string().uuid() }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, unitId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "unit.edit");

        const { rows: unitRows } = await client.query<{ property_id: string }>(
          `select property_id from public.units where id = $1`,
          [unitId],
        );
        const unit = unitRows[0];
        if (!unit) throw notFound("Unit");
        requireInScope(context, unit.property_id);

        const { rows: liveRows } = await client.query<{ live: number }>(
          `
          select count(*)::int as live from public.tenancies
          where unit_id = $1 and status in ('active', 'expiring', 'pending_signature')
          `,
          [unitId],
        );
        if ((liveRows[0]?.live ?? 0) > 0) {
          throw conflict("This unit has a live tenancy. End it before archiving the unit.");
        }

        const { rows } = await client.query<{ id: string }>(
          `
          update public.units
             set archived_at = now(), status = 'offline'
           where id = $1 and archived_at is null
           returning id
          `,
          [unitId],
        );

        const row = rows[0];
        if (!row) throw notFound("Unit");
        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------------- photography

  /**
   * Attaches an uploaded photograph to a property or a unit.
   *
   * PHOTOGRAPHY IS THE CONTENT in this product — a property with no cover and a
   * unit with no gallery are why a listing gets ignored — so this is a
   * first-class write rather than a settings detail. The path must already have
   * been signed and uploaded through the media module; nothing here accepts
   * file bytes.
   */
  app.post(
    "/organisations/:organisationId/media",
    {
      schema: {
        params: orgParams,
        body: z
          .object({
            propertyId: z.string().uuid().optional(),
            unitId: z.string().uuid().optional(),
            storagePath: z.string().min(1).max(400),
            caption: z.string().max(300).optional(),
            sortOrder: z.number().int().min(0).max(9999).default(0),
          })
          .refine((value) => (value.propertyId === undefined) !== (value.unitId === undefined), {
            message: "A photograph belongs to exactly one of a property or a unit.",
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
        requirePermission(context, "property.edit");

        // Scope is checked against whichever subject was named — for a unit,
        // via the property it sits in.
        if (input.propertyId) {
          requireInScope(context, input.propertyId);
        } else if (input.unitId) {
          const { rows } = await client.query<{ property_id: string }>(
            `select property_id from public.units where id = $1`,
            [input.unitId],
          );
          const unit = rows[0];
          if (!unit) throw notFound("Unit");
          requireInScope(context, unit.property_id);
        }

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.media_assets
            (organisation_id, property_id, unit_id, storage_path, caption, sort_order, uploaded_by)
          values ($1, $2, $3, $4, $5, $6, $7)
          returning id
          `,
          [
            organisationId,
            input.propertyId ?? null,
            input.unitId ?? null,
            input.storagePath,
            input.caption ?? null,
            input.sortOrder,
            auth.id,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Photograph");
        return { id: row.id };
      });
    },
  );

  app.delete(
    "/organisations/:organisationId/media/:mediaId",
    {
      schema: {
        params: orgParams.extend({ mediaId: z.string().uuid() }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, mediaId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "property.edit");

        const { rows } = await client.query<{ id: string }>(
          `delete from public.media_assets where id = $1 returning id`,
          [mediaId],
        );

        const row = rows[0];
        if (!row) throw notFound("Photograph");
        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------------- ownership

  /**
   * Records who owns a property, and what share.
   *
   * CO-OWNERSHIP MUST WORK: several rows for one property, summing to no more
   * than 100% at any instant. The database enforces the sum
   * (assert_ownership_shares); the check here is only so the message names the
   * figure that is already committed.
   */
  app.post(
    "/organisations/:organisationId/properties/:propertyId/ownerships",
    {
      schema: {
        params: orgParams.extend({ propertyId: z.string().uuid() }),
        body: z.object({
          partyId: z.string().uuid(),
          sharePercent: z.number().positive().max(100),
          fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          toDate: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .nullable()
            .optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, propertyId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "property.edit");
        requireInScope(context, propertyId);

        const { rows: heldRows } = await client.query<{ held: string }>(
          `
          select coalesce(sum(share_percent), 0)::text as held
          from public.ownerships
          where property_id = $1
            and (to_date is null or to_date > $2::date)
          `,
          [propertyId, input.fromDate],
        );

        const held = Number(heldRows[0]?.held ?? "0");
        if (held + input.sharePercent > 100.0001) {
          throw unprocessable(
            `${held}% of this property is already owned, so a further ${input.sharePercent}% ` +
              `would exceed 100%. At most ${(100 - held).toFixed(2)}% is available.`,
          );
        }

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.ownerships
            (organisation_id, party_id, property_id, share_percent, from_date, to_date)
          values ($1, $2, $3, $4, $5::date, $6::date)
          returning id
          `,
          [
            organisationId,
            input.partyId,
            propertyId,
            input.sharePercent,
            input.fromDate,
            input.toDate ?? null,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Ownership");
        return { id: row.id };
      });
    },
  );

  /**
   * Ends an ownership.
   *
   * Sets an end date rather than deleting the row: an owner statement issued
   * last year was issued to whoever owned it then, and deleting the link would
   * orphan that history.
   */
  app.post(
    "/organisations/:organisationId/ownerships/:ownershipId/end",
    {
      schema: {
        params: orgParams.extend({ ownershipId: z.string().uuid() }),
        body: z.object({
          toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, ownershipId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "property.edit");

        const { rows } = await client.query<{ id: string }>(
          `
          update public.ownerships
             set to_date = $2::date
           where id = $1
           returning id
          `,
          [ownershipId, request.body.toDate],
        );

        const row = rows[0];
        if (!row) throw notFound("Ownership");
        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------------- people

  /**
   * Creates a person: an owner, a tenant-to-be, a contact.
   *
   * ONE PERSON RECORD THROUGHOUT. This is the same `parties` row an application
   * creates and the same one a tenancy attaches to — `stage` advances, the row
   * does not get duplicated. Creating someone here as an owner and later
   * letting to them means one record with two relationships, not two people.
   */
  app.post(
    "/organisations/:organisationId/parties",
    {
      schema: {
        params: orgParams,
        body: z
          .object({
            name: z.string().min(1).max(200),
            email: z.string().email().max(320).optional(),
            phone: z.string().max(40).optional(),
            stage: z
              .enum(["applicant", "prospect", "approved", "tenant", "owner", "vendor"])
              .default("prospect"),
            country: z.enum(["NG", "US"]).optional(),
            reportingCurrency: z.enum(["NGN", "USD"]).optional(),
            employer: z.string().max(200).optional(),
            monthlyIncomeAmount: decimal.optional(),
            monthlyIncomeCurrency: z.enum(["NGN", "USD"]).optional(),
          })
          .refine((value) => value.email !== undefined || value.phone !== undefined, {
            // The database says the same thing. Saying it here names the two
            // fields rather than reporting a constraint name.
            message:
              "A person needs an email address or a phone number — without one they cannot be sent a receipt, a reminder or a notice.",
          })
          .refine(
            (value) =>
              (value.monthlyIncomeAmount === undefined) ===
              (value.monthlyIncomeCurrency === undefined),
            { message: "An income figure needs its currency." },
          ),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "property.edit");

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.parties
            (organisation_id, name, email, phone, stage, country, reporting_currency,
             employer, monthly_income_amount, monthly_income_currency)
          values ($1, $2, $3, $4, $5::public.party_stage, $6::public.country_code,
                  $7::public.currency_code, $8, $9, $10::public.currency_code)
          returning id
          `,
          [
            organisationId,
            input.name,
            input.email ?? null,
            input.phone ?? null,
            input.stage,
            input.country ?? null,
            input.reportingCurrency ?? null,
            input.employer ?? null,
            input.monthlyIncomeAmount ?? null,
            input.monthlyIncomeCurrency ?? null,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Person");
        return { id: row.id };
      });
    },
  );

  app.patch(
    "/organisations/:organisationId/parties/:partyId",
    {
      schema: {
        params: orgParams.extend({ partyId: z.string().uuid() }),
        body: z.object({
          name: z.string().min(1).max(200).optional(),
          email: z.string().email().max(320).nullable().optional(),
          phone: z.string().max(40).nullable().optional(),
          stage: z
            .enum(["applicant", "prospect", "approved", "tenant", "owner", "vendor"])
            .optional(),
          country: z.enum(["NG", "US"]).nullable().optional(),
          reportingCurrency: z.enum(["NGN", "USD"]).nullable().optional(),
          employer: z.string().max(200).nullable().optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, partyId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "property.edit");

        const { rows } = await client.query<{ id: string }>(
          `
          update public.parties
             set name  = coalesce($2, name),
                 email = case when $3::boolean then $4::extensions.citext else email end,
                 phone = case when $5::boolean then $6::text else phone end,
                 stage = coalesce($7::public.party_stage, stage),
                 country = case when $8::boolean then $9::public.country_code else country end,
                 reporting_currency =
                   case when $10::boolean then $11::public.currency_code else reporting_currency end,
                 employer = case when $12::boolean then $13::text else employer end
           where id = $1
           returning id
          `,
          [
            partyId,
            input.name ?? null,
            input.email !== undefined,
            input.email ?? null,
            input.phone !== undefined,
            input.phone ?? null,
            input.stage ?? null,
            input.country !== undefined,
            input.country ?? null,
            input.reportingCurrency !== undefined,
            input.reportingCurrency ?? null,
            input.employer !== undefined,
            input.employer ?? null,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Person");
        return { id: row.id };
      });
    },
  );
}
