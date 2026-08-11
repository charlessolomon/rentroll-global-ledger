import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext } from "../../lib/access.js";

/**
 * Reference data: the law, the fee stacks and the help text.
 *
 * Two things here are easy to get wrong and are handled deliberately.
 *
 * AS OF A DATE. Every read takes an optional `asOf`. The fee stack shown when
 * drafting a tenancy that starts next quarter must be the stack in force on
 * that date, not today's. Defaulting to today silently is how a rule change
 * ends up misapplied at a period boundary.
 *
 * MONEY AS STRINGS. numeric values cross this boundary as decimal strings and
 * are never parsed into JS numbers. A 10% agency fee on ₦4,500,000 must be
 * exact; binary floating point does not make that promise.
 */

const asOfQuery = z.object({
  asOf: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a calendar date as YYYY-MM-DD.")
    .optional(),
});

const jurisdictionSchema = z.object({
  code: z.string(),
  country: z.enum(["NG", "US"]),
  label: z.string(),
  currency: z.enum(["NGN", "USD"]),
  dateFormat: z.string(),
  defaultRentCycle: z.enum(["annual", "biannual", "quarterly", "monthly"]),
  rule: z
    .object({
      id: z.string().uuid(),
      effectiveFrom: z.string(),
      effectiveTo: z.string().nullable(),
      noticePeriodDays: z.number().int(),
      depositCapMonths: z.string().nullable(),
      advanceRentCapMonths: z.string().nullable(),
      applicationFeeCap: z
        .object({ amount: z.string(), currency: z.enum(["NGN", "USD"]) })
        .nullable(),
      screeningEnabled: z.boolean(),
      identityVerificationEnabled: z.boolean(),
      tenancyRegistrationEnabled: z.boolean(),
      agentLicensingEnabled: z.boolean(),
      retentionYears: z.number().int(),
      sourceNote: z.string().nullable(),
      statutoryDeadlines: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          days: z.number().int(),
          anchor: z.enum(["signing", "move_out", "due_date"]),
        }),
      ),
      eSignableDocumentTypes: z.array(z.string()),
    })
    // Null when no rule version covers the requested date — a real state that
    // must surface rather than be papered over with an empty object.
    .nullable(),
});

const feeTypeSchema = z.object({
  id: z.string().uuid(),
  jurisdictionCode: z.string(),
  key: z.string(),
  label: z.string(),
  helpKey: z.string().nullable(),
  basis: z.enum(["percent_of_rent", "fixed", "months_of_rent"]),
  value: z.string(),
  refundable: z.boolean(),
  payableBy: z.enum(["tenant", "owner"]),
  capBasis: z.enum(["percent_of_rent", "fixed", "months_of_rent"]).nullable(),
  capValue: z.string().nullable(),
  effectiveFrom: z.string(),
  /** True when this organisation overrides the platform default for this key. */
  isOrganisationOverride: z.boolean(),
});

export async function referenceRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/reference/jurisdictions",
    {
      schema: {
        querystring: asOfQuery,
        response: {
          200: z.object({ asOf: z.string(), jurisdictions: z.array(jurisdictionSchema) }),
        },
      },
    },
    async (request) => {
      await fastify.requireAuth(request);
      const asOf = request.query.asOf ?? new Date().toISOString().slice(0, 10);

      return readAsUser(contextFrom(request), async (client) => {
        const { rows } = await client.query(
          `
          select
            j.code, j.country, j.label, j.currency, j.date_format, j.default_rent_cycle,
            case when r.id is null then null else json_build_object(
              'id',                            r.id,
              'effectiveFrom',                 r.effective_from,
              'effectiveTo',                   r.effective_to,
              'noticePeriodDays',              r.notice_period_days,
              -- ::text on every numeric. json_build_object renders a numeric as
              -- a JSON *number*, which is an IEEE double by the time it is
              -- parsed — reintroducing exactly the binary floating point that
              -- numeric(20,4) exists to keep out of the ledger. Decimals cross
              -- this boundary as strings and are formatted, never summed, in JS.
              'depositCapMonths',              r.deposit_cap_months::text,
              'advanceRentCapMonths',          r.advance_rent_cap_months::text,
              'applicationFeeCap',             case when r.application_fee_cap_amount is null then null
                                                    else json_build_object(
                                                      'amount',   r.application_fee_cap_amount::text,
                                                      'currency', r.application_fee_cap_currency) end,
              'screeningEnabled',              r.screening_enabled,
              'identityVerificationEnabled',   r.identity_verification_enabled,
              'tenancyRegistrationEnabled',    r.tenancy_registration_enabled,
              'agentLicensingEnabled',         r.agent_licensing_enabled,
              'retentionYears',                r.retention_years,
              'sourceNote',                    r.source_note,
              'statutoryDeadlines', coalesce((
                select json_agg(json_build_object(
                  'key', d.key, 'label', d.label, 'days', d.days, 'anchor', d.anchor
                ) order by d.days)
                from public.jurisdiction_statutory_deadlines d
                where d.jurisdiction_rule_id = r.id), '[]'::json),
              'eSignableDocumentTypes', coalesce((
                select json_agg(e.document_type order by e.document_type)
                from public.jurisdiction_esignable_documents e
                where e.jurisdiction_rule_id = r.id), '[]'::json)
            ) end as rule
          from public.jurisdictions j
          left join lateral public.jurisdiction_rule_at(j.code, $1::date) r on true
          where j.active
          order by j.country, j.code
          `,
          [asOf],
        );

        return {
          asOf,
          jurisdictions: rows.map((row) => ({
            code: row.code,
            country: row.country,
            label: row.label,
            currency: row.currency,
            dateFormat: row.date_format,
            defaultRentCycle: row.default_rent_cycle,
            rule: row.rule,
          })),
        };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/fee-types",
    {
      schema: {
        params: z.object({ organisationId: z.string().uuid() }),
        querystring: asOfQuery.extend({
          jurisdiction: z
            .string()
            .regex(/^[A-Z]{2}-[A-Z]{2,3}$/)
            .optional(),
        }),
        response: {
          200: z.object({ asOf: z.string(), feeTypes: z.array(feeTypeSchema) }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const asOf = request.query.asOf ?? new Date().toISOString().slice(0, 10);

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth.id, organisationId);

        // Resolved through fee_types_at, never a plain select. A plain select
        // returns BOTH the platform default and the organisation's override for
        // the same key, and a tenancy built from that double-charges.
        const { rows } = await client.query(
          `
          select f.*
          from public.organisation_jurisdictions oj
          cross join lateral public.fee_types_at(oj.jurisdiction_code, oj.organisation_id, $2::date) f
          where oj.organisation_id = $1
            and ($3::text is null or oj.jurisdiction_code = $3)
          order by f.jurisdiction_code, f.key
          `,
          [organisationId, asOf, request.query.jurisdiction ?? null],
        );

        return {
          asOf,
          feeTypes: rows.map((row) => ({
            id: row.id,
            jurisdictionCode: row.jurisdiction_code,
            key: row.key,
            label: row.label,
            helpKey: row.help_key,
            basis: row.basis,
            value: row.value,
            refundable: row.refundable,
            payableBy: row.payable_by,
            capBasis: row.cap_basis,
            capValue: row.cap_value,
            effectiveFrom: row.effective_from,
            isOrganisationOverride: row.organisation_id !== null,
          })),
        };
      });
    },
  );

  /**
   * The latest exchange rate for each currency pair.
   *
   * A RATE IS NEVER INVENTED. If no row exists for a pair, it is absent from
   * this response and the client must show native figures rather than converting
   * at a guess. The date travels with the rate because a converted figure is
   * meaningless without knowing when it was quoted.
   *
   * These are for DISPLAY only. A statement stores the rate it used on its own
   * row so it reproduces years later; it never reads from here at render time.
   */
  app.get(
    "/reference/fx-rates",
    {
      schema: {
        response: {
          200: z.object({
            rates: z.array(
              z.object({
                base: z.enum(["NGN", "USD"]),
                quote: z.enum(["NGN", "USD"]),
                rate: z.string(),
                asOf: z.string(),
                source: z.string(),
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      await fastify.requireAuth(request);

      return readAsUser(contextFrom(request), async (client) => {
        const { rows } = await client.query(
          `
          select distinct on (base_currency, quote_currency)
                 base_currency, quote_currency, rate::text as rate, as_of_date, source
          from public.fx_rates
          order by base_currency, quote_currency, as_of_date desc
          `,
        );

        return {
          rates: rows.map((r) => ({
            base: r.base_currency,
            quote: r.quote_currency,
            rate: r.rate,
            asOf: r.as_of_date,
            source: r.source,
          })),
        };
      });
    },
  );

  app.get(
    "/reference/help-terms",
    {
      schema: {
        response: {
          200: z.object({
            helpTerms: z.array(
              z.object({ key: z.string(), term: z.string(), explanation: z.string() }),
            ),
          }),
        },
      },
    },
    async (request) => {
      await fastify.requireAuth(request);

      return readAsUser(contextFrom(request), async (client) => {
        const { rows } = await client.query(
          "select key, term, explanation from public.help_terms order by term",
        );
        return { helpTerms: rows };
      });
    },
  );
}
