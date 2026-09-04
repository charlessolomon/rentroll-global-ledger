import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requireVisibility } from "../../lib/access.js";
import { notFound } from "../../lib/errors.js";

/**
 * Properties, units and people.
 *
 * Every query here relies on RLS for filtering rather than adding a WHERE
 * clause for scope. The transaction runs as `authenticated` with the caller's
 * identity, so a scoped agent's SELECT simply returns fewer rows — the scope
 * is ABSENT, not hidden, which is exactly the behaviour the spec asks for and
 * is impossible to forget to apply.
 *
 * Money crosses this boundary as decimal STRINGS. Every numeric is cast with
 * ::text: json_build_object renders numeric as a JSON number, which is an IEEE
 * double once parsed, and that is precisely what numeric(20,4) exists to keep
 * out of a ledger.
 */

const orgParams = z.object({ organisationId: z.string().uuid() });
const moneySchema = z.object({ amount: z.string(), currency: z.enum(["NGN", "USD"]) });

const propertySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  addressLine: z.string(),
  city: z.string(),
  region: z.string(),
  jurisdictionCode: z.string(),
  propertyType: z.string(),
  coverPhotoUrl: z.string().nullable(),
  yearBuilt: z.number().int().nullable(),
  description: z.string(),
  applicationFeeMode: z.enum(["none", "fixed", "custom"]),
  applicationFee: moneySchema.nullable(),
  applicationSlug: z.string(),
  unitCount: z.number().int(),
  occupiedCount: z.number().int(),
  rentRoll: z.array(z.object({ currency: z.enum(["NGN", "USD"]), amount: z.string() })),
});

export async function portfolioRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------- properties

  app.get(
    "/organisations/:organisationId/properties",
    {
      schema: {
        params: orgParams,
        response: { 200: z.object({ properties: z.array(propertySchema) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "property.view");

        const { rows } = await client.query(
          `
          select
            p.id, p.name, p.address_line, p.city, p.region, p.jurisdiction_code,
            p.property_type, p.cover_photo_url, p.year_built, p.description,
            p.application_fee_mode, p.application_fee_amount::text as fee_amount,
            p.application_fee_currency, p.application_slug, p.applications_open,
            (select count(*) from public.units u
              where u.property_id = p.id and u.archived_at is null)::int as unit_count,
            (select count(*) from public.units u
              where u.property_id = p.id and u.status = 'occupied')::int as occupied_count,
            -- Annualised contracted rent, GROUPED BY CURRENCY. Computed here
            -- because the multiplier depends on the rent cycle, and a client
            -- that fetched every unit to work it out would also be fetching
            -- rows it has no other reason to hold.
            coalesce((
              select json_agg(json_build_object('currency', x.currency, 'amount', x.total::text)
                              order by x.currency)
              from (
                select t.rent_currency as currency,
                       sum(t.rent_amount * (12.0 / case t.rent_cycle
                             when 'annual' then 12 when 'biannual' then 6
                             when 'quarterly' then 3 else 1 end)) as total
                from public.tenancies t
                where t.property_id = p.id and t.status in ('active','expiring')
                group by t.rent_currency
              ) x
            ), '[]'::json) as rent_roll
          from public.properties p
          where p.archived_at is null
          order by p.name
          `,
        );

        return { properties: rows.map(toProperty) };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/properties/:propertyId",
    {
      schema: {
        params: orgParams.extend({ propertyId: z.string().uuid() }),
        response: {
          200: z.object({
            property: propertySchema,
            gallery: z.array(z.any()),
            units: z.array(z.any()),
            owners: z.array(z.any()),
            documents: z.array(z.any()),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, propertyId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "property.view");

        const { rows } = await client.query(
          `
          select
            p.id, p.name, p.address_line, p.city, p.region, p.jurisdiction_code,
            p.property_type, p.cover_photo_url, p.year_built, p.description,
            p.application_fee_mode, p.application_fee_amount::text as fee_amount,
            p.application_fee_currency, p.application_slug, p.applications_open,
            (select count(*) from public.units u where u.property_id = p.id
              and u.archived_at is null)::int as unit_count,
            (select count(*) from public.units u where u.property_id = p.id
              and u.status = 'occupied')::int as occupied_count,
            coalesce((
              select json_agg(json_build_object('currency', x.currency, 'amount', x.total::text)
                              order by x.currency)
              from (
                select t.rent_currency as currency,
                       sum(t.rent_amount * (12.0 / case t.rent_cycle
                             when 'annual' then 12 when 'biannual' then 6
                             when 'quarterly' then 3 else 1 end)) as total
                from public.tenancies t
                where t.property_id = p.id and t.status in ('active','expiring')
                group by t.rent_currency
              ) x
            ), '[]'::json) as rent_roll
          from public.properties p
          where p.id = $1
          `,
          [propertyId],
        );

        const property = rows[0];
        // Out of scope and non-existent are the SAME answer on purpose. An
        // agent scoped to two properties must not be able to probe for a third.
        if (!property) throw notFound("Property");

        const units = await client.query(
          `
          select u.id, u.label, u.bedrooms, u.bathrooms, u.size_sqm::text as size_sqm,
                 u.market_rent_amount::text as rent_amount, u.market_rent_currency,
                 u.rent_cycle, u.amenities, u.status,
                 t.id as tenancy_id, pa.name as tenant_name,
                 -- Photography is the content, so a unit carries its own gallery
                 -- rather than borrowing the property's cover.
                 coalesce((
                   select json_agg(m.storage_path order by m.sort_order, m.created_at)
                   from public.media_assets m where m.unit_id = u.id
                 ), '[]'::json) as photos
          from public.units u
          left join public.tenancies t
                 on t.unit_id = u.id and t.status in ('active','expiring')
          left join public.parties pa on pa.id = t.party_id
          where u.property_id = $1 and u.archived_at is null
          order by u.label
          `,
          [propertyId],
        );

        const gallery = await client.query(
          `
          select m.id, m.storage_path, m.caption, m.width, m.height
          from public.media_assets m
          where m.property_id = $1
          order by m.sort_order, m.created_at
          `,
          [propertyId],
        );

        const owners = await client.query(
          `
          select o.id, o.share_percent::text as share_percent, o.from_date, o.to_date,
                 pa.id as party_id, pa.name, pa.email, pa.avatar_url,
                 pa.reporting_currency
          from public.ownerships o
          join public.parties pa on pa.id = o.party_id
          where o.property_id = $1
          order by o.share_percent desc
          `,
          [propertyId],
        );

        const documents = await client.query(
          `
          select d.id, d.document_type, d.title, d.reference, d.issued_on, d.expires_on,
                 (d.expires_on - current_date) as days_until_expiry
          from public.property_documents d
          where d.property_id = $1
          order by d.expires_on nulls last
          `,
          [propertyId],
        );

        return {
          property: toProperty(property),
          gallery: gallery.rows.map((m) => ({
            id: m.id,
            url: m.storage_path,
            caption: m.caption,
            width: m.width,
            height: m.height,
          })),
          units: units.rows.map((u) => ({
            id: u.id,
            label: u.label,
            bedrooms: u.bedrooms,
            bathrooms: u.bathrooms,
            sizeSqm: u.size_sqm,
            marketRent: { amount: u.rent_amount, currency: u.market_rent_currency },
            rentCycle: u.rent_cycle,
            amenities: u.amenities,
            status: u.status,
            tenancyId: u.tenancy_id,
            tenantName: u.tenant_name,
            photos: (u.photos ?? []) as string[],
          })),
          owners: owners.rows.map((o) => ({
            id: o.id,
            partyId: o.party_id,
            name: o.name,
            email: o.email,
            avatarUrl: o.avatar_url,
            reportingCurrency: o.reporting_currency,
            sharePercent: o.share_percent,
            from: o.from_date,
            to: o.to_date,
          })),
          documents: documents.rows.map((d) => ({
            id: d.id,
            documentType: d.document_type,
            title: d.title,
            reference: d.reference,
            issuedOn: d.issued_on,
            expiresOn: d.expires_on,
            daysUntilExpiry: d.days_until_expiry,
          })),
        };
      });
    },
  );

  // ------------------------------------------------------------- people

  app.get(
    "/organisations/:organisationId/parties",
    {
      schema: {
        params: orgParams,
        querystring: z.object({ stage: z.string().optional() }),
        response: { 200: z.object({ parties: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "property.view");

        const { rows } = await client.query(
          `
          select pa.id, pa.name, pa.email, pa.phone, pa.avatar_url, pa.stage,
                 pa.country, pa.reporting_currency, pa.employer,
                 pa.monthly_income_amount::text as income_amount,
                 pa.monthly_income_currency,
                 (select count(*) from public.tenancies t where t.party_id = pa.id)::int as tenancy_count,
                 (select count(*) from public.ownerships o where o.party_id = pa.id)::int as ownership_count
          from public.parties pa
          where ($1::text is null or pa.stage = $1::public.party_stage)
          order by pa.name
          `,
          [request.query.stage ?? null],
        );

        return {
          parties: rows.map((p) => ({
            id: p.id,
            name: p.name,
            email: p.email,
            phone: p.phone,
            avatarUrl: p.avatar_url,
            stage: p.stage,
            country: p.country,
            reportingCurrency: p.reporting_currency,
            employer: p.employer,
            monthlyIncome: p.income_amount
              ? { amount: p.income_amount, currency: p.monthly_income_currency }
              : null,
            tenancyCount: p.tenancy_count,
            ownershipCount: p.ownership_count,
          })),
        };
      });
    },
  );
}

function toProperty(row: Record<string, unknown>) {
  return {
    id: row["id"] as string,
    name: row["name"] as string,
    addressLine: row["address_line"] as string,
    city: row["city"] as string,
    region: row["region"] as string,
    jurisdictionCode: row["jurisdiction_code"] as string,
    propertyType: row["property_type"] as string,
    coverPhotoUrl: (row["cover_photo_url"] as string | null) ?? null,
    yearBuilt: (row["year_built"] as number | null) ?? null,
    description: row["description"] as string,
    applicationFeeMode: row["application_fee_mode"] as "none" | "fixed" | "custom",
    applicationFee: row["fee_amount"]
      ? {
          amount: row["fee_amount"] as string,
          currency: row["application_fee_currency"] as "NGN" | "USD",
        }
      : null,
    applicationSlug: row["application_slug"] as string,
    // Whether the public form actually accepts submissions. The staff screen
    // shows the shareable link and its QR beside this, and printing a QR for a
    // closed property is a wasted print run.
    applicationsOpen: row["applications_open"] as boolean,
    unitCount: row["unit_count"] as number,
    occupiedCount: row["occupied_count"] as number,
    rentRoll: (row["rent_roll"] ?? []) as Array<{ currency: "NGN" | "USD"; amount: string }>,
  };
}
