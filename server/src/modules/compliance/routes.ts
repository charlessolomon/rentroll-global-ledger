import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission, requireVisibility } from "../../lib/access.js";
import { badRequest, forbidden, notFound, unprocessable } from "../../lib/errors.js";
import {
  CONSENT_TEXT,
  CONSENT_TEXT_VERSION,
  identityProvider,
  isWellFormedNin,
} from "../../lib/identity.js";

/**
 * The compliance surfaces: identity verification, screening criteria and
 * adverse action.
 *
 * These are three separate systems and are deliberately not merged:
 *
 *   IDENTITY   — about the PERSON, during application, Nigeria (NIMC/NIN).
 *   SCREENING  — about the DECISION, US jurisdictions only, FCRA-shaped.
 *   ADVERSE    — about TELLING someone, triggered by any less favourable
 *                outcome, not only a denial.
 *
 * Each is gated on the jurisdiction rule row. A Lagos agency never sees an FCRA
 * screen; a Texas manager never sees a NIN field. That gating is read from
 * `jurisdiction_rules`, never from a country string in code.
 */

const params = z.object({ organisationId: z.string().uuid() });

export async function complianceRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------- identity

  /** The consent text, versioned. Shown before the NIN field appears. */
  app.get(
    "/reference/identity-consent",
    {
      schema: {
        response: { 200: z.object({ version: z.string(), text: z.string() }) },
      },
    },
    async (request) => {
      await fastify.requireAuth(request);
      return { version: CONSENT_TEXT_VERSION, text: CONSENT_TEXT };
    },
  );

  /**
   * Run an identity check.
   *
   * THE NIN ARRIVES IN THE BODY AND LEAVES IN NOBODY'S HANDS. It is passed to
   * the provider, compared, and dropped when this function returns. It is not
   * written to `identity_verifications`, not echoed in the response, and not
   * logged — the logger redacts `*.nin` (app.ts) so even an accidental
   * `request.log.info({ body })` cannot leak it.
   *
   * A check is refused without recorded consent. The table enforces the same
   * thing (`identity_verifications_requires_consent`), so a caller that bypassed
   * this endpoint still could not persist an unconsented result.
   */
  app.post(
    "/organisations/:organisationId/identity-checks",
    {
      schema: {
        params,
        body: z.object({
          partyId: z.string().uuid(),
          applicationId: z.string().uuid().nullable().optional(),
          // Never persisted. See the note above.
          nin: z.string().min(1).max(20),
          consentGiven: z.literal(true, {
            errorMap: () => ({ message: "An identity check requires recorded consent." }),
          }),
          consentTextVersion: z.string().max(40),
        }),
        response: {
          200: z.object({
            outcome: z.string(),
            matchedFields: z.array(z.string()),
            provider: z.string(),
            providerReference: z.string().nullable(),
            checkedAt: z.string(),
            unavailableReason: z.string().optional(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      if (!isWellFormedNin(body.nin)) {
        throw badRequest("A National Identification Number is eleven digits.");
      }

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "application.review");

        const partyRows = await client.query<{
          id: string;
          name: string;
          phone: string | null;
          country: string;
        }>("select id, name, phone, country from public.parties where id = $1", [body.partyId]);
        const party = partyRows.rows[0];
        if (!party) throw notFound("Person");

        // Gated on the jurisdiction rule, not on a hardcoded country check.
        const ruleRows = await client.query<{ identity_verification_enabled: boolean }>(
          `
          select bool_or(r.identity_verification_enabled) as identity_verification_enabled
          from public.organisation_jurisdictions oj
          cross join lateral public.jurisdiction_rule_at(oj.jurisdiction_code, current_date) r
          where oj.organisation_id = $1
          `,
          [organisationId],
        );
        if (!ruleRows.rows[0]?.identity_verification_enabled) {
          throw forbidden("Identity verification does not apply in this jurisdiction.");
        }

        const provider = identityProvider();
        const result = await provider.verify({
          nin: body.nin,
          claimed: {
            name: party.name,
            ...(party.phone ? { phone: party.phone } : {}),
          },
        });

        // WHAT IS PERSISTED. Note the absence of the number in this statement:
        // outcome, which fields matched, the provider, its reference, when, and
        // the consent record. There is no column for the value and no attempt
        // to add one.
        await client.query(
          `
          insert into public.identity_verifications
            (organisation_id, party_id, application_id, provider, provider_reference,
             outcome, matched_fields, consent_given, consent_at, consent_text_version,
             checked_at)
          values ($1, $2, $3, $4, $5, $6::public.verification_outcome, $7, true, now(), $8, $9::timestamptz)
          `,
          [
            organisationId,
            body.partyId,
            body.applicationId ?? null,
            result.provider,
            result.providerReference,
            result.outcome,
            result.matchedFields,
            body.consentTextVersion,
            result.checkedAt,
          ],
        );

        return result;
      });
    },
  );

  // ------------------------------------------------------------- screening criteria

  /**
   * SCREENING CRITERIA — written, versioned, per property.
   *
   * Every decision records which VERSION was applied. That is what makes
   * "applied consistently to every applicant" a provable claim rather than an
   * assertion, and it is why criteria are never edited in place: publishing
   * closes the current version and opens a new one.
   */
  app.get(
    "/organisations/:organisationId/screening-criteria",
    {
      schema: {
        params,
        querystring: z.object({ propertyId: z.string().uuid().optional() }),
        response: { 200: z.object({ criteria: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requireVisibility(context, "application.view");

        const { rows } = await client.query(
          `
          select sc.id, sc.property_id, sc.version, sc.body,
                 sc.income_multiple::text as income_multiple,
                 sc.minimum_credit_score, sc.effective_from, sc.effective_to,
                 p.name as property_name, u.name as published_by_name
          from public.screening_criteria sc
          left join public.properties p on p.id = sc.property_id
          left join public.users u on u.id = sc.published_by
          where ($1::uuid is null or sc.property_id = $1 or sc.property_id is null)
          order by sc.property_id nulls first, sc.version desc
          `,
          [request.query.propertyId ?? null],
        );

        return {
          criteria: rows.map((c) => ({
            id: c.id,
            propertyId: c.property_id,
            propertyName: c.property_name,
            version: c.version,
            body: c.body,
            incomeMultiple: c.income_multiple,
            minimumCreditScore: c.minimum_credit_score,
            effectiveFrom: c.effective_from,
            effectiveTo: c.effective_to,
            publishedByName: c.published_by_name,
            isCurrent: c.effective_to === null,
          })),
        };
      });
    },
  );

  /** Publish a new version. The previous one is closed, never overwritten. */
  app.post(
    "/organisations/:organisationId/screening-criteria",
    {
      schema: {
        params,
        body: z.object({
          propertyId: z.string().uuid().nullable().optional(),
          body: z.string().min(10).max(10_000),
          incomeMultiple: z
            .string()
            .regex(/^\d+(\.\d{1,2})?$/)
            .nullable()
            .optional(),
          minimumCreditScore: z.number().int().min(0).max(1000).nullable().optional(),
        }),
        response: { 201: z.object({ id: z.string().uuid(), version: z.number().int() }) },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "org.settings");

        const today = new Date().toISOString().slice(0, 10);

        // Close the version currently in force. A decision made yesterday keeps
        // pointing at the version that was in force yesterday.
        await client.query(
          `
          update public.screening_criteria
             set effective_to = $3::date
           where organisation_id = $1
             and property_id is not distinct from $2
             and effective_to is null
          `,
          [organisationId, body.propertyId ?? null, today],
        );

        const versionRows = await client.query<{ next: number }>(
          `
          select coalesce(max(version), 0) + 1 as next
          from public.screening_criteria
          where organisation_id = $1 and property_id is not distinct from $2
          `,
          [organisationId, body.propertyId ?? null],
        );
        const version = versionRows.rows[0]?.next ?? 1;

        const inserted = await client.query<{ id: string }>(
          `
          insert into public.screening_criteria
            (organisation_id, property_id, version, body, income_multiple,
             minimum_credit_score, effective_from, published_by)
          values ($1, $2, $3, $4, $5::numeric, $6, $7::date, $8)
          returning id
          `,
          [
            organisationId,
            body.propertyId ?? null,
            version,
            body.body,
            body.incomeMultiple ?? null,
            body.minimumCreditScore ?? null,
            today,
            auth.id,
          ],
        );

        const row = inserted.rows[0];
        if (!row) throw unprocessable("The criteria could not be published.");
        return { id: row.id, version };
      });

      reply.code(201);
      return result;
    },
  );

  // ------------------------------------------------------------- adverse action

  app.get(
    "/organisations/:organisationId/applications/:applicationId/adverse-actions",
    {
      schema: {
        params: params.extend({ applicationId: z.string().uuid() }),
        response: { 200: z.object({ actions: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, applicationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requireVisibility(context, "application.view");

        const { rows } = await client.query(
          `
          select aa.id, aa.reason, aa.stage, aa.consumer_report_used,
                 aa.reporting_agency_name, aa.reporting_agency_contact,
                 aa.screening_criteria_id, aa.evidence_note,
                 aa.delivered_via, aa.delivered_on, aa.created_at,
                 sc.version as criteria_version,
                 u.name as created_by_name
          from public.adverse_actions aa
          left join public.screening_criteria sc on sc.id = aa.screening_criteria_id
          left join public.users u on u.id = aa.created_by
          where aa.application_id = $1
          order by aa.created_at
          `,
          [applicationId],
        );

        return {
          actions: rows.map((a) => ({
            id: a.id,
            reason: a.reason,
            stage: a.stage,
            consumerReportUsed: a.consumer_report_used,
            reportingAgencyName: a.reporting_agency_name,
            reportingAgencyContact: a.reporting_agency_contact,
            screeningCriteriaId: a.screening_criteria_id,
            criteriaVersion: a.criteria_version,
            evidenceNote: a.evidence_note,
            deliveredVia: a.delivered_via,
            deliveredOn: a.delivered_on,
            createdAt: a.created_at,
            createdByName: a.created_by_name,
          })),
        };
      });
    },
  );

  /**
   * Record an adverse action notice.
   *
   * ADVERSE ACTION TRIGGERS ON ANY LESS FAVOURABLE OUTCOME, not only a denial:
   * requiring a co-signer, increasing the deposit, or offering worse terms than
   * advertised all qualify. The `reason` enum carries all four, and the UI
   * offers all four, because an agent who thinks this is only about denials
   * will miss three of them.
   *
   * WHERE A CONSUMER REPORT WAS USED THE WORKFLOW IS TWO STEPS: a pre-adverse
   * notice with a copy of the report and a waiting period, then a final notice.
   * This endpoint refuses a final notice that has no pre-adverse notice before
   * it, and refuses either without the reporting agency's details — the notice
   * is not valid without them.
   */
  app.post(
    "/organisations/:organisationId/applications/:applicationId/adverse-actions",
    {
      schema: {
        params: params.extend({ applicationId: z.string().uuid() }),
        body: z.object({
          reason: z.enum([
            "denial",
            "cosigner_required",
            "increased_deposit",
            "less_favourable_terms",
          ]),
          stage: z.enum(["pre_adverse", "final"]),
          consumerReportUsed: z.boolean().default(false),
          reportingAgencyName: z.string().max(200).nullable().optional(),
          reportingAgencyContact: z.string().max(400).nullable().optional(),
          screeningCriteriaId: z.string().uuid().nullable().optional(),
          evidenceNote: z.string().max(4000).nullable().optional(),
          deliveredVia: z.enum(["email", "post", "hand", "sms"]).nullable().optional(),
        }),
        response: { 201: z.object({ id: z.string().uuid(), stage: z.string() }) },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, applicationId } = request.params;
      const body = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "application.review");

        const appRows = await client.query<{ id: string; property_id: string }>(
          "select id, property_id from public.applications where id = $1",
          [applicationId],
        );
        const application = appRows.rows[0];
        if (!application) throw notFound("Application");

        // Gated on the property's own jurisdiction. Adverse action is a US
        // requirement; raising one against a Lagos application is a mistake.
        const ruleRows = await client.query<{ screening_enabled: boolean }>(
          `
          select r.screening_enabled
          from public.properties p
          cross join lateral public.jurisdiction_rule_at(p.jurisdiction_code, current_date) r
          where p.id = $1
          `,
          [application.property_id],
        );
        if (!ruleRows.rows[0]?.screening_enabled) {
          throw forbidden("Adverse action does not apply in this property's jurisdiction.");
        }

        // The notice must name the agency and say it did not make the decision.
        // Without those details the notice does not do its job, so it is not
        // accepted at all. The table's own constraint agrees.
        if (body.consumerReportUsed) {
          if (!body.reportingAgencyName || !body.reportingAgencyContact) {
            throw unprocessable(
              "A notice based on a consumer report must name the reporting agency and give its contact details.",
            );
          }
        }

        // THE TWO-STEP WORKFLOW. A final notice cannot be the first thing the
        // applicant hears when a report was relied on — the waiting period after
        // the pre-adverse notice is the applicant's chance to dispute.
        if (body.stage === "final" && body.consumerReportUsed) {
          const priorRows = await client.query<{ count: string }>(
            `
            select count(*)::text as count
            from public.adverse_actions
            where application_id = $1 and stage = 'pre_adverse'
            `,
            [applicationId],
          );
          if (Number(priorRows.rows[0]?.count ?? "0") === 0) {
            throw unprocessable(
              "A final adverse action notice requires a pre-adverse action notice first, " +
                "with a copy of the report and a waiting period for the applicant to dispute it.",
            );
          }
        }

        const inserted = await client.query<{ id: string }>(
          `
          insert into public.adverse_actions
            (organisation_id, application_id, reason, stage, consumer_report_used,
             reporting_agency_name, reporting_agency_contact, screening_criteria_id,
             evidence_note, delivered_via, delivered_on, created_by)
          values ($1, $2, $3::public.adverse_action_reason, $4::public.adverse_action_stage,
                  $5, $6, $7, $8, $9, $10, case when $10 is null then null else now() end, $11)
          returning id
          `,
          [
            organisationId,
            applicationId,
            body.reason,
            body.stage,
            body.consumerReportUsed,
            body.reportingAgencyName ?? null,
            body.reportingAgencyContact ?? null,
            body.screeningCriteriaId ?? null,
            body.evidenceNote ?? null,
            body.deliveredVia ?? null,
            auth.id,
          ],
        );

        const row = inserted.rows[0];
        if (!row) throw unprocessable("The notice could not be recorded.");
        return { id: row.id, stage: body.stage };
      });

      reply.code(201);
      return result;
    },
  );
}
