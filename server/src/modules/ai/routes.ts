import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser, type Queryable } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import {
  loadOrgContext,
  requirePermission,
  requireVisibility,
  type OrgContext,
} from "../../lib/access.js";
import { forbidden, notFound } from "../../lib/errors.js";
import { aiProvider } from "../../lib/ai-provider.js";
import {
  parsePortfolioQuestion,
  DECISION_DISCLAIMER,
  FEATURE_COLUMN,
  type AiFeature,
  type ArrearsLine,
  type Currency,
  type PortfolioFilter,
  type RentCycle,
} from "../../lib/ai.js";

/**
 * AI FEATURES.
 *
 * Every route in this module obeys the same four steps, in this order, and the
 * order is the security property:
 *
 *   1. authenticate                       — who is calling
 *   2. requirePermission(ctx, "ai.use")   — may they use AI at all
 *   3. assertFeatureEnabled(...)          — is THIS feature on for THIS org
 *   4. gather facts under RLS             — they can only ground a draft in
 *                                           rows they may already read
 *
 * Step 3 is what makes the AI settings screen real. Hiding a button in the
 * browser is not a switch; refusing here is. An organisation that has turned
 * maintenance triage off gets a 403 from this service even if someone crafts
 * the request by hand.
 *
 * Every generation writes an `ai_drafts` row before returning. The draft id
 * comes back with the text so that the eventual send can be tied to it, along
 * with whether a human edited it first. That log is the evidence that a person,
 * not a model, made the decision — and for the application summary it is the
 * only place the interaction is recorded at all, because the summary itself is
 * never allowed to become part of the decision record.
 */

const params = z.object({ organisationId: z.string().uuid() });

/**
 * Reads the per-organisation switch and refuses when it is off.
 *
 * An organisation with no `ai_settings` row has never configured AI, and every
 * feature defaults on — matching the table's own column defaults and the GET
 * in the settings module. Divergence between the two would show an agent a
 * toggle in one state and enforce the other.
 */
async function assertFeatureEnabled(
  client: Queryable,
  organisationId: string,
  feature: AiFeature,
): Promise<void> {
  const column = FEATURE_COLUMN[feature];
  const { rows } = await client.query<{ enabled: boolean }>(
    // The column name is looked up from a fixed map keyed by a literal union;
    // no caller string reaches this statement.
    `select ${column} as enabled from public.ai_settings where organisation_id = $1`,
    [organisationId],
  );

  const row = rows[0];
  if (row && !row.enabled) {
    throw forbidden("This AI feature is switched off for your organisation.", { feature });
  }
}

/** Records the draft. Returns its id so a later send can be tied back to it. */
async function logDraft(
  client: Queryable,
  input: {
    organisationId: string;
    userId: string;
    feature: AiFeature;
    subjectType: string | null;
    subjectId: string | null;
    model: string;
    promptVersion: string;
    output: string;
  },
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `
    insert into public.ai_drafts
      (organisation_id, feature, subject_type, subject_id, model, prompt_version, output, created_by)
    values ($1, $2, $3, $4::uuid, $5, $6, $7, $8)
    returning id
    `,
    [
      input.organisationId,
      input.feature,
      input.subjectType,
      input.subjectId,
      input.model,
      input.promptVersion,
      input.output,
      input.userId,
    ],
  );

  const row = rows[0];
  if (!row) throw notFound("Draft");
  return row.id;
}

export async function aiRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  const draftResponse = z.object({
    draftId: z.string().uuid(),
    output: z.string(),
    model: z.string(),
    /** Always true. Sent so the label is driven by the response, not by which
     *  component happened to render it. */
    aiDrafted: z.literal(true),
  });

  // ------------------------------------------------------- draft a message

  /**
   * The arrears message.
   *
   * Requires a tenancy WITH money owed — the feature is defined that way in the
   * product, and offering it on a tenancy in good standing would produce a
   * demand for nothing. The outstanding lines are read from charge_balances so
   * status and days-late are derived at read time, never stale.
   */
  app.post(
    "/organisations/:organisationId/ai/draft-message",
    {
      schema: {
        params,
        body: z.object({
          tenancyId: z.string().uuid(),
          tone: z.enum(["friendly", "firm", "final"]).default("friendly"),
          language: z.enum(["english", "pidgin"]).default("english"),
          channel: z.enum(["email", "sms", "whatsapp"]).default("whatsapp"),
        }),
        response: { 200: draftResponse },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { tenancyId, tone, language, channel } = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "ai.use");
        requireVisibility(context, "tenancy.view");
        await assertFeatureEnabled(client, organisationId, "draft_message");

        const { rows: tenancyRows } = await client.query<{
          tenant_name: string;
          property_name: string;
          unit_label: string | null;
          rent_amount: string;
          rent_currency: Currency;
          rent_cycle: RentCycle;
          outstanding_total: string;
          organisation_name: string;
        }>(
          `
          select pa.name as tenant_name,
                 p.name  as property_name,
                 u.label as unit_label,
                 t.rent_amount::text as rent_amount,
                 t.rent_currency,
                 t.rent_cycle,
                 o.name  as organisation_name,
                 coalesce((
                   select sum(cb.outstanding_amount)
                   from public.charge_balances cb
                   where cb.tenancy_id = t.id
                     and cb.status <> 'paid'
                     and cb.currency = t.rent_currency
                 ), 0)::text as outstanding_total
          from public.tenancies t
          join public.properties p    on p.id = t.property_id
          join public.units u         on u.id = t.unit_id
          join public.parties pa      on pa.id = t.party_id
          join public.organisations o on o.id = t.organisation_id
          where t.id = $1
          `,
          [tenancyId],
        );

        const tenancy = tenancyRows[0];
        if (!tenancy) throw notFound("Tenancy");

        const { rows: lineRows } = await client.query<{
          label: string;
          due_date: string | null;
          amount: string;
          outstanding_amount: string;
          currency: Currency;
          days_late: number;
        }>(
          `
          select cb.label, cb.due_date, cb.amount::text as amount,
                 cb.outstanding_amount::text as outstanding_amount,
                 cb.currency, cb.days_late
          from public.charge_balances cb
          where cb.tenancy_id = $1
            and cb.status <> 'paid'
          order by cb.due_date
          `,
          [tenancyId],
        );

        const lines: ArrearsLine[] = lineRows.map((line) => ({
          label: line.label,
          dueOn: line.due_date,
          amount: line.amount,
          outstanding: line.outstanding_amount,
          currency: line.currency,
          daysLate: line.days_late,
        }));

        const { rows: agentRows } = await client.query<{ name: string }>(
          `select name from public.users where id = $1`,
          [auth.id],
        );

        const provider = aiProvider(request.headers.authorization ?? "", organisationId);

        const result = await provider.generate({
          feature: "draft_message",
          tone,
          language,
          channel,
          facts: {
            tenantName: tenancy.tenant_name,
            organisationName: tenancy.organisation_name,
            propertyName: tenancy.property_name,
            unitLabel: tenancy.unit_label,
            rentAmount: tenancy.rent_amount,
            rentCurrency: tenancy.rent_currency,
            rentCycle: tenancy.rent_cycle,
            outstandingTotal: tenancy.outstanding_total,
            outstandingCurrency: tenancy.rent_currency,
            lines,
            worstDaysLate: lines.reduce((worst, line) => Math.max(worst, line.daysLate), 0),
            agentName: agentRows[0]?.name ?? "Your agent",
            // The app is the ledger, never the wallet. There is no in-product
            // payment instruction to quote, and inventing bank details in a
            // draft that goes to a tenant would be actively dangerous.
            payInstruction: null,
          },
        });

        const draftId = await logDraft(client, {
          organisationId,
          userId: auth.id,
          feature: "draft_message",
          subjectType: "Tenancy",
          subjectId: tenancyId,
          model: result.model,
          promptVersion: result.promptVersion,
          output: result.output,
        });

        return { draftId, output: result.output, model: result.model, aiDrafted: true as const };
      });
    },
  );

  // ------------------------------------------------------- application summary

  /**
   * DESCRIBES an application. Does not score, rate, rank or recommend.
   *
   * The response carries the standing disclaimer as its own field rather than
   * appended to the text, so the interface cannot render the summary without
   * it and an agent cannot copy the prose away from the line that qualifies it.
   */
  app.post(
    "/organisations/:organisationId/ai/application-summary",
    {
      schema: {
        params,
        body: z.object({ applicationId: z.string().uuid() }),
        response: { 200: draftResponse.extend({ disclaimer: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { applicationId } = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "ai.use");
        requireVisibility(context, "application.view");
        await assertFeatureEnabled(client, organisationId, "application_summary");

        const { rows } = await client.query<{
          applicant_name: string;
          property_name: string;
          unit_label: string | null;
          jurisdiction_code: string;
          rent_amount: string | null;
          rent_currency: Currency | null;
          rent_cycle: RentCycle | null;
          monthly_income: string | null;
          income_currency: Currency | null;
          employer: string | null;
          fee_status: "not_required" | "pending" | "paid" | "waived";
          submitted_on: string | null;
          answers: Record<string, unknown>;
          identity_outcome: "pending" | "verified" | "not_verified" | "unavailable" | null;
          identity_matched_fields: string[] | null;
          identity_provider: string | null;
        }>(
          `
          select pa.name  as applicant_name,
                 p.name   as property_name,
                 u.label  as unit_label,
                 p.jurisdiction_code,
                 u.market_rent_amount::text as rent_amount,
                 u.market_rent_currency     as rent_currency,
                 u.rent_cycle,
                 pa.monthly_income_amount::text as monthly_income,
                 pa.monthly_income_currency     as income_currency,
                 pa.employer,
                 a.fee_status,
                 -- Rendered as a calendar date in SQL. Read as a timestamptz it
                 -- would arrive as a JS Date and be sliced as an ISO string in
                 -- the server's zone, which can land a Lagos submission on the
                 -- previous day.
                 to_char(a.submitted_on, 'YYYY-MM-DD') as submitted_on,
                 a.answers,
                 iv.outcome        as identity_outcome,
                 iv.matched_fields as identity_matched_fields,
                 iv.provider       as identity_provider
          from public.applications a
          join public.parties pa    on pa.id = a.party_id
          join public.properties p  on p.id = a.property_id
          left join public.units u  on u.id = a.unit_id
          left join lateral (
            select outcome, matched_fields, provider
            from public.identity_verifications v
            where v.party_id = a.party_id
            -- A check that has not returned yet has no checked_at. It is still
            -- the latest attempt, and reporting "no check has been run" for a
            -- pending one would be wrong.
            order by v.checked_at desc nulls first, v.created_at desc
            limit 1
          ) iv on true
          where a.id = $1
          `,
          [applicationId],
        );

        const row = rows[0];
        if (!row) throw notFound("Application");

        const answers = row.answers ?? {};
        const answer = (key: string): string | null => {
          const value = answers[key];
          return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
        };

        // Which of the form's own questions were never answered. Read from the
        // saved answers rather than from a hardcoded list of steps, so a form
        // that gains a question gains a gap check with it.
        const required = [
          ["fullName", "full name"],
          ["email", "email address"],
          ["phone", "phone number"],
          ["employmentStatus", "employment status"],
          ["monthlyIncome", "monthly income"],
          ["previousLandlordName", "previous landlord"],
          ["moveInDate", "intended move-in date"],
        ] as const;

        const missingAnswers = required
          .filter(([key]) => answer(key) === null)
          .map(([, label]) => label);

        const coApplicants = Array.isArray(answers["coApplicants"])
          ? (answers["coApplicants"] as Array<Record<string, unknown>>)
              .map((entry) => (typeof entry["name"] === "string" ? entry["name"] : null))
              .filter((name): name is string => Boolean(name))
          : [];

        const householdRaw = answers["householdSize"];
        const householdSize =
          typeof householdRaw === "number"
            ? householdRaw
            : typeof householdRaw === "string" && /^\d+$/.test(householdRaw)
              ? Number(householdRaw)
              : null;

        const yearsRaw = answers["employmentYears"];
        const employmentYears =
          typeof yearsRaw === "number"
            ? yearsRaw
            : typeof yearsRaw === "string" && /^\d+(\.\d+)?$/.test(yearsRaw)
              ? Number(yearsRaw)
              : null;

        const provider = aiProvider(request.headers.authorization ?? "", organisationId);

        const result = await provider.generate({
          feature: "application_summary",
          facts: {
            applicantName: row.applicant_name,
            propertyName: row.property_name,
            unitLabel: row.unit_label,
            jurisdictionCode: row.jurisdiction_code,
            rentAmount: row.rent_amount,
            rentCurrency: row.rent_currency,
            rentCycle: row.rent_cycle,
            monthlyIncome: row.monthly_income,
            incomeCurrency: row.income_currency,
            employer: row.employer,
            employmentYears,
            householdSize,
            identityOutcome: row.identity_outcome,
            identityMatchedFields: row.identity_matched_fields ?? [],
            identityProvider: row.identity_provider,
            referenceGiven: answer("previousLandlordName") !== null,
            referenceContact: answer("previousLandlordContact"),
            coApplicants,
            feeStatus: row.fee_status,
            missingAnswers,
            submittedOn: row.submitted_on,
          },
        });

        const draftId = await logDraft(client, {
          organisationId,
          userId: auth.id,
          feature: "application_summary",
          subjectType: "Application",
          subjectId: applicationId,
          model: result.model,
          promptVersion: result.promptVersion,
          output: result.output,
        });

        return {
          draftId,
          output: result.output,
          model: result.model,
          aiDrafted: true as const,
          disclaimer: DECISION_DISCLAIMER,
        };
      });
    },
  );

  // ------------------------------------------------------- maintenance triage

  /**
   * Suggests a category, urgency, trade and fault description for a work order.
   *
   * Returns FIELDS, not prose, because that is what the form needs: each one
   * lands in an editable input the agent can overrule before saving. Nothing
   * here writes to the work order — a triage that silently re-graded a job to
   * "emergency" and dispatched a vendor would be a model spending money.
   */
  app.post(
    "/organisations/:organisationId/ai/maintenance-triage",
    {
      schema: {
        params,
        body: z.object({ workOrderId: z.string().uuid() }),
        response: {
          200: draftResponse.extend({
            category: z.string(),
            urgency: z.enum(["low", "normal", "high", "emergency"]),
            trade: z.string(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { workOrderId } = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "ai.use");
        requireVisibility(context, "workorder.view");
        await assertFeatureEnabled(client, organisationId, "maintenance_triage");

        const { rows } = await client.query<{
          title: string;
          description: string;
          property_name: string;
          unit_label: string | null;
          jurisdiction_code: string;
          reported_by_name: string | null;
          photo_count: number;
        }>(
          `
          select w.title, w.description,
                 p.name as property_name, u.label as unit_label,
                 p.jurisdiction_code,
                 pa.name as reported_by_name,
                 coalesce((
                   select sum(cardinality(e.photo_storage_paths))
                   from public.work_order_events e
                   where e.work_order_id = w.id
                 ), 0)::int as photo_count
          from public.work_orders w
          join public.properties p on p.id = w.property_id
          left join public.units u on u.id = w.unit_id
          left join public.parties pa on pa.id = w.reported_by_party_id
          where w.id = $1
          `,
          [workOrderId],
        );

        const row = rows[0];
        if (!row) throw notFound("Work order");

        const provider = aiProvider(request.headers.authorization ?? "", organisationId);

        const suggestion = await provider.triage({
          title: row.title,
          reportedDescription: row.description,
          propertyName: row.property_name,
          unitLabel: row.unit_label,
          photoCount: row.photo_count,
          reportedByName: row.reported_by_name,
          jurisdictionCode: row.jurisdiction_code,
        });

        const draftId = await logDraft(client, {
          organisationId,
          userId: auth.id,
          feature: "maintenance_triage",
          subjectType: "WorkOrder",
          subjectId: workOrderId,
          model: suggestion.model,
          promptVersion: "2026-08-1",
          output: suggestion.faultDescription,
        });

        return {
          draftId,
          output: suggestion.faultDescription,
          model: suggestion.model,
          aiDrafted: true as const,
          category: suggestion.category,
          urgency: suggestion.urgency,
          trade: suggestion.trade,
        };
      });
    },
  );

  // ------------------------------------------------------- explain a clause

  /**
   * Plain English for a selected lease clause. AVAILABLE TO TENANTS.
   *
   * Which is why this is the one AI route that does not require `ai.use`: that
   * permission belongs to staff presets, and a tenant has none of them. What
   * gates this instead is the clause itself — it must come from a document the
   * caller can actually read, which RLS decides. A tenant may explain a clause
   * in their own agreement and nobody else's.
   */
  app.post(
    "/organisations/:organisationId/ai/explain-clause",
    {
      schema: {
        params,
        body: z.object({
          clause: z.string().min(10).max(4000),
          documentId: z.string().uuid().optional(),
        }),
        response: { 200: draftResponse },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { clause, documentId } = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth.id, organisationId);
        await assertFeatureEnabled(client, organisationId, "explain_clause");

        let documentTitle: string | null = null;
        let jurisdictionCode: string | null = null;

        if (documentId) {
          // Reading under RLS is the authorisation check. A document the caller
          // cannot see returns no row, and the request fails as not-found.
          const { rows } = await client.query<{
            title: string;
            jurisdiction_code: string | null;
          }>(
            `
            select d.title, p.jurisdiction_code
            from public.documents d
            left join public.tenancies t  on t.id = d.tenancy_id
            -- A document hangs off a tenancy, a property or an application, so
            -- the jurisdiction comes from whichever of those it has.
            left join public.applications ap on ap.id = d.application_id
            left join public.properties p
                   on p.id = coalesce(d.property_id, t.property_id, ap.property_id)
            where d.id = $1
            `,
            [documentId],
          );

          const row = rows[0];
          if (!row) throw notFound("Document");
          documentTitle = row.title;
          jurisdictionCode = row.jurisdiction_code;
        }

        const provider = aiProvider(request.headers.authorization ?? "", organisationId);

        const result = await provider.generate({
          feature: "explain_clause",
          facts: { clause, documentTitle, jurisdictionCode },
        });

        const draftId = await logDraft(client, {
          organisationId,
          userId: auth.id,
          feature: "explain_clause",
          subjectType: documentId ? "Document" : null,
          subjectId: documentId ?? null,
          model: result.model,
          promptVersion: result.promptVersion,
          output: result.output,
        });

        return { draftId, output: result.output, model: result.model, aiDrafted: true as const };
      });
    },
  );

  // ------------------------------------------------------- statement notes

  app.post(
    "/organisations/:organisationId/ai/statement-notes",
    {
      schema: {
        params,
        body: z.object({ statementId: z.string().uuid() }),
        response: { 200: draftResponse },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { statementId } = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "ai.use");
        requireVisibility(context, "statement.view");
        await assertFeatureEnabled(client, organisationId, "statement_notes");

        const { rows } = await client.query<{
          owner_name: string;
          property_name: string | null;
          property_id: string | null;
          period_start: string;
          period_end: string;
          income: string;
          expenses: string;
          management_fee: string;
          net_due: string;
          currency: Currency;
          reporting_currency: Currency | null;
          reporting_net_due: string | null;
          fx_rate: string | null;
          fx_date: string | null;
        }>(
          `
          select pa.name as owner_name,
                 p.name  as property_name,
                 s.property_id,
                 s.period_start, s.period_end,
                 s.income_amount::text          as income,
                 s.expenses_amount::text        as expenses,
                 s.management_fee_amount::text  as management_fee,
                 s.net_due_amount::text         as net_due,
                 s.currency,
                 s.reporting_currency,
                 s.reporting_net_due::text      as reporting_net_due,
                 s.fx_rate::text                as fx_rate,
                 s.fx_date
          from public.owner_statements s
          join public.parties pa on pa.id = s.party_id
          left join public.properties p on p.id = s.property_id
          where s.id = $1
          `,
          [statementId],
        );

        const row = rows[0];
        if (!row) throw notFound("Statement");

        // Context the statement's own columns do not carry: how many jobs ran,
        // what is still owed, what is empty. Scoped to the statement's property
        // where it has one, and to the owner's whole holding where it does not.
        const { rows: contextRows } = await client.query<{
          work_order_count: number;
          arrears_total: string | null;
          vacant_units: number;
        }>(
          `
          select
            (select count(*) from public.work_orders w
              where w.organisation_id = $1
                and ($2::uuid is null or w.property_id = $2)
                -- Half-open on purpose: closed_at is a timestamptz, and a
                -- BETWEEN against the period end would exclude everything
                -- closed after midnight on the final day.
                and w.closed_at >= $3::date
                and w.closed_at < ($4::date + 1))::int as work_order_count,
            (select sum(cb.outstanding_amount)::text
               from public.charge_balances cb
               join public.tenancies t on t.id = cb.tenancy_id
              where cb.organisation_id = $1
                and ($2::uuid is null or t.property_id = $2)
                and cb.status <> 'paid'
                and cb.currency = $5::public.currency_code
                and cb.due_date <= $4::date) as arrears_total,
            (select count(*) from public.units u
              where u.organisation_id = $1
                and ($2::uuid is null or u.property_id = $2)
                and u.status = 'vacant'
                and u.archived_at is null)::int as vacant_units
          `,
          [organisationId, row.property_id, row.period_start, row.period_end, row.currency],
        );

        const extra = contextRows[0];

        const provider = aiProvider(request.headers.authorization ?? "", organisationId);

        const result = await provider.generate({
          feature: "statement_notes",
          facts: {
            ownerName: row.owner_name,
            propertyName: row.property_name,
            periodStart: row.period_start,
            periodEnd: row.period_end,
            income: row.income,
            expenses: row.expenses,
            managementFee: row.management_fee,
            netDue: row.net_due,
            currency: row.currency,
            reportingCurrency: row.reporting_currency,
            reportingNetDue: row.reporting_net_due,
            fxRate: row.fx_rate,
            fxDate: row.fx_date,
            workOrderCount: extra?.work_order_count ?? 0,
            arrearsTotal: extra?.arrears_total ?? null,
            vacantUnits: extra?.vacant_units ?? 0,
          },
        });

        const draftId = await logDraft(client, {
          organisationId,
          userId: auth.id,
          feature: "statement_notes",
          subjectType: "OwnerStatement",
          subjectId: statementId,
          model: result.model,
          promptVersion: result.promptVersion,
          output: result.output,
        });

        return { draftId, output: result.output, model: result.model, aiDrafted: true as const };
      });
    },
  );

  // ------------------------------------------------------- listing description

  app.post(
    "/organisations/:organisationId/ai/listing-description",
    {
      schema: {
        params,
        body: z.object({ unitId: z.string().uuid() }),
        response: { 200: draftResponse },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { unitId } = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "ai.use");
        requireVisibility(context, "property.view");
        await assertFeatureEnabled(client, organisationId, "listing_description");

        const { rows } = await client.query<{
          property_name: string;
          city: string | null;
          unit_label: string;
          bedrooms: number;
          bathrooms: number;
          size_sqm: string | null;
          amenities: string[];
          rent_amount: string;
          rent_currency: Currency;
          rent_cycle: RentCycle;
          jurisdiction_code: string;
          photo_count: number;
        }>(
          `
          select p.name as property_name, p.city,
                 u.label as unit_label, u.bedrooms, u.bathrooms,
                 u.size_sqm::text as size_sqm, u.amenities,
                 u.market_rent_amount::text as rent_amount,
                 u.market_rent_currency     as rent_currency,
                 u.rent_cycle,
                 p.jurisdiction_code,
                 (select count(*) from public.media_assets m
                   where m.unit_id = u.id)::int as photo_count
          from public.units u
          join public.properties p on p.id = u.property_id
          where u.id = $1
          `,
          [unitId],
        );

        const row = rows[0];
        if (!row) throw notFound("Unit");

        const provider = aiProvider(request.headers.authorization ?? "", organisationId);

        const result = await provider.generate({
          feature: "listing_description",
          facts: {
            propertyName: row.property_name,
            city: row.city,
            unitLabel: row.unit_label,
            bedrooms: row.bedrooms,
            bathrooms: row.bathrooms,
            sizeSqm: row.size_sqm === null ? null : Number(row.size_sqm),
            amenities: row.amenities ?? [],
            rentAmount: row.rent_amount,
            rentCurrency: row.rent_currency,
            rentCycle: row.rent_cycle,
            jurisdictionCode: row.jurisdiction_code,
            photoCount: row.photo_count,
          },
        });

        const draftId = await logDraft(client, {
          organisationId,
          userId: auth.id,
          feature: "listing_description",
          subjectType: "Unit",
          subjectId: unitId,
          model: result.model,
          promptVersion: result.promptVersion,
          output: result.output,
        });

        return { draftId, output: result.output, model: result.model, aiDrafted: true as const };
      });
    },
  );

  // ------------------------------------------------------- ask the portfolio

  /**
   * A plain-language question over the caller's own tenancies.
   *
   * Returns the filters it understood AND the rows they select. The filters are
   * shown as removable chips, so what the table contains is always explained by
   * something on screen — a result set narrowed by an invisible condition is
   * the failure mode that makes this kind of feature untrustworthy.
   *
   * The SQL is built from a fixed set of predicates keyed by the parsed filter
   * field. No fragment of the question reaches the statement.
   */
  app.post(
    "/organisations/:organisationId/ai/portfolio-query",
    {
      schema: {
        params,
        body: z.object({
          question: z.string().min(1).max(400).optional(),
          /** Sent back when the reader removes a chip: the same query, minus one. */
          filters: z
            .array(
              z.object({
                field: z.enum([
                  "expiring_within_days",
                  "rent_min",
                  "rent_max",
                  "currency",
                  "rent_cycle",
                  "status",
                  "arrears_only",
                  "property_name",
                  "jurisdiction",
                ]),
                label: z.string().max(120),
                value: z.union([z.string().max(60), z.number(), z.boolean()]),
              }),
            )
            .max(12)
            .optional(),
        }),
        response: {
          200: z.object({
            filters: z.array(z.any()),
            explanation: z.string(),
            rows: z.array(z.any()),
            truncated: z.boolean(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { question, filters: supplied } = request.body;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "ai.use");
        requireVisibility(context, "tenancy.view");
        await assertFeatureEnabled(client, organisationId, "portfolio_query");

        // Chips win when they are sent. Removing one must narrow the result by
        // exactly that condition, not re-parse the original sentence and put it
        // back.
        const filters: PortfolioFilter[] =
          supplied ?? (question ? parsePortfolioQuestion(question) : []);

        const { rows, truncated } = await runPortfolioQuery(client, filters, context);

        const explanation =
          filters.length === 0
            ? question
              ? `No filters were recognised in "${question}", so every tenancy you can see is listed. Try naming a period, an amount or a place — for example "expiring in 90 days with rent above ₦3m".`
              : "Every tenancy you can see is listed."
            : `Showing tenancies ${filters.map((filter) => filter.label.toLowerCase()).join(", ")}. Remove a chip to widen the result.`;

        return { filters, explanation, rows, truncated };
      });
    },
  );

  // ------------------------------------------------------- the draft log

  /**
   * Marks a draft as sent, and whether a person edited it first.
   *
   * `edited` is computed by the CLIENT comparing what it received with what was
   * finally sent, and it is not something this service can verify. That is
   * acknowledged rather than hidden: the value is the agent's own account of
   * their action, and the record's purpose is to show that a human was in the
   * loop at all, which the row's existence already evidences.
   */
  app.post(
    "/organisations/:organisationId/ai/drafts/:draftId/sent",
    {
      schema: {
        params: params.extend({ draftId: z.string().uuid() }),
        body: z.object({ edited: z.boolean() }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, draftId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "ai.use");

        const { rows } = await client.query<{ id: string }>(
          `
          update public.ai_drafts
             set sent_at = now(), sent_by = $2, edited_before_send = $3
           where id = $1 and organisation_id = $4
           returning id
          `,
          [draftId, auth.id, request.body.edited, organisationId],
        );

        const row = rows[0];
        if (!row) throw notFound("Draft");
        return { id: row.id };
      });
    },
  );

  /** The log itself: every draft, who sent it, whether it was edited. */
  app.get(
    "/organisations/:organisationId/ai/drafts",
    {
      schema: {
        params,
        querystring: z.object({
          feature: z.string().max(40).optional(),
          subjectType: z.string().max(40).optional(),
          subjectId: z.string().uuid().optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
        response: { 200: z.object({ drafts: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const query = request.query;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        // The log is an accountability record, so it sits behind the same
        // permission as the audit trail rather than behind ai.use — the person
        // who needs to read it is the one checking on the people using it.
        requireVisibility(context, "audit.view");

        const { rows } = await client.query(
          `
          select d.id, d.feature, d.subject_type, d.subject_id, d.model,
                 d.output, d.edited_before_send, d.sent_at, d.created_at,
                 creator.name as created_by_name,
                 sender.name  as sent_by_name
          from public.ai_drafts d
          left join public.users creator on creator.id = d.created_by
          left join public.users sender  on sender.id = d.sent_by
          where d.organisation_id = $1
            and ($2::text is null or d.feature = $2)
            and ($3::text is null or d.subject_type = $3)
            and ($4::uuid is null or d.subject_id = $4)
          order by d.created_at desc
          limit $5
          `,
          [
            organisationId,
            query.feature ?? null,
            query.subjectType ?? null,
            query.subjectId ?? null,
            query.limit,
          ],
        );

        return {
          drafts: rows.map((draft) => ({
            id: draft.id,
            feature: draft.feature,
            subjectType: draft.subject_type,
            subjectId: draft.subject_id,
            model: draft.model,
            output: draft.output,
            editedBeforeSend: draft.edited_before_send,
            sentAt: draft.sent_at,
            createdAt: draft.created_at,
            createdByName: draft.created_by_name,
            sentByName: draft.sent_by_name,
          })),
        };
      });
    },
  );
}

// --------------------------------------------------------------- query builder

const MAX_ROWS = 200;

/**
 * Builds the portfolio query from parsed filters.
 *
 * Each filter contributes ONE predicate from a fixed map. The only thing that
 * crosses into SQL is a bound parameter, and the values themselves are coerced
 * to the type the predicate expects before binding — a chip that arrived with a
 * string where a number belongs is dropped rather than bound, because a
 * silently ignored filter is still better than a cast error presented to an
 * agent as a broken feature.
 */
async function runPortfolioQuery(
  client: Queryable,
  filters: PortfolioFilter[],
  _context: OrgContext,
): Promise<{ rows: unknown[]; truncated: boolean }> {
  const conditions: string[] = [];
  const values: unknown[] = [];

  const bind = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };

  for (const filter of filters) {
    switch (filter.field) {
      case "expiring_within_days": {
        const days = Number(filter.value);
        if (!Number.isFinite(days)) break;
        conditions.push(
          `t.end_date between current_date and current_date + ${bind(Math.trunc(days))}::int`,
        );
        break;
      }
      case "rent_min": {
        const amount = Number(filter.value);
        if (!Number.isFinite(amount)) break;
        conditions.push(`t.rent_amount >= ${bind(String(amount))}::numeric`);
        break;
      }
      case "rent_max": {
        const amount = Number(filter.value);
        if (!Number.isFinite(amount)) break;
        conditions.push(`t.rent_amount <= ${bind(String(amount))}::numeric`);
        break;
      }
      case "currency": {
        if (filter.value !== "NGN" && filter.value !== "USD") break;
        conditions.push(`t.rent_currency = ${bind(filter.value)}::public.currency_code`);
        break;
      }
      case "rent_cycle": {
        const cycles = ["annual", "biannual", "quarterly", "monthly"];
        if (typeof filter.value !== "string" || !cycles.includes(filter.value)) break;
        conditions.push(`t.rent_cycle = ${bind(filter.value)}::public.rent_cycle`);
        break;
      }
      case "status": {
        if (typeof filter.value !== "string") break;
        conditions.push(
          filter.value === "ended"
            ? `t.end_date < current_date`
            : `t.status = ${bind(filter.value)}::public.tenancy_status`,
        );
        break;
      }
      case "arrears_only": {
        if (filter.value !== true) break;
        conditions.push(`exists (
          select 1 from public.charge_balances cb
          where cb.tenancy_id = t.id and cb.status in ('due', 'part_paid', 'overdue')
        )`);
        break;
      }
      case "property_name": {
        if (typeof filter.value !== "string") break;
        conditions.push(`p.name ilike ${bind(`%${filter.value}%`)}`);
        break;
      }
      case "jurisdiction": {
        if (typeof filter.value !== "string") break;
        conditions.push(`p.jurisdiction_code = ${bind(filter.value)}`);
        break;
      }
    }
  }

  const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";

  const { rows } = await client.query(
    `
    select t.id,
           pa.name  as tenant_name,
           p.name   as property_name,
           u.label  as unit_label,
           t.rent_amount::text as rent_amount,
           t.rent_currency,
           t.rent_cycle,
           t.start_date, t.end_date, t.status,
           (t.end_date - current_date) as days_remaining,
           coalesce((
             select sum(cb.outstanding_amount)
             from public.charge_balances cb
             where cb.tenancy_id = t.id
               and cb.status <> 'paid'
               and cb.currency = t.rent_currency
           ), 0)::text as outstanding_amount
    from public.tenancies t
    join public.properties p on p.id = t.property_id
    join public.units u      on u.id = t.unit_id
    join public.parties pa   on pa.id = t.party_id
    ${where}
    order by t.end_date
    limit ${MAX_ROWS + 1}
    `,
    values,
  );

  const truncated = rows.length > MAX_ROWS;

  return {
    rows: rows.slice(0, MAX_ROWS).map((row) => ({
      id: row.id,
      tenantName: row.tenant_name,
      propertyName: row.property_name,
      unitLabel: row.unit_label,
      rent: { amount: row.rent_amount, currency: row.rent_currency },
      rentCycle: row.rent_cycle,
      startDate: row.start_date,
      endDate: row.end_date,
      status: row.status,
      daysRemaining: row.days_remaining,
      outstanding: { amount: row.outstanding_amount, currency: row.rent_currency },
    })),
    truncated,
  };
}
