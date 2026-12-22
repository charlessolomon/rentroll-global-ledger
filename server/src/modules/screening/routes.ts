import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withElevated, withUser, type Queryable } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission, requireVisibility } from "../../lib/access.js";
import { badRequest, conflict, notFound, unprocessable } from "../../lib/errors.js";
import {
  configuredScreeningProviders,
  providerForPurpose,
  screeningProvider,
  type ScreeningEvent,
  type ScreeningProviderKey,
  type ScreeningPurpose,
} from "../../lib/screening.js";
import {
  assertIncomeSupported,
  assertLinkSessionExists,
  incomeProvider,
  incomeProviderConfigured,
  incomeWebhookUrl,
  verifyPlaidWebhook,
  type PlaidIncomeProvider,
} from "../../lib/income.js";
import { env } from "../../env.js";

const params = z.object({ organisationId: z.string().uuid() });

const PUBLIC_INCOME_REASON =
  "An applicant completing the public form holds no session. The application is matched by its " +
  "resume token first, and only the verified income figure, the employer and the provider's " +
  "reference are written. The Plaid token is exchanged, used once and discarded.";

const WEBHOOK_REASON =
  "A screening webhook arrives with no user. The row is matched by the provider's own " +
  "reference after the signature over the raw body has been verified.";

function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0] ?? "", lastName: parts[0] ?? "" };
  return { firstName: parts[0] ?? "", lastName: parts.slice(1).join(" ") };
}

async function applyEvent(
  client: Queryable,
  event: ScreeningEvent,
  providerKey: ScreeningProviderKey,
): Promise<string | null> {
  const { rows } = await client.query<{ id: string; application_id: string | null }>(
    `
    update public.screening_reports
       set status = $3::public.screening_status,
           result = $4::public.screening_result,
           report_reference = coalesce($5, report_reference),
           provider_url = coalesce($6, provider_url),
           completed_at = case when $3 = 'complete' then now() else completed_at end,
           last_error = null
     where provider = $1::public.screening_provider
       and provider_reference = $2
    returning id, application_id
    `,
    [
      providerKey,
      event.providerReference,
      event.status,
      event.result,
      event.reportReference,
      event.providerUrl,
    ],
  );

  const row = rows[0];
  if (!row) return null;

  if (event.status === "complete" && row.application_id) {
    await client.query(
      `update public.applications
          set background_check_status = $2::public.background_check_status,
              background_check_updated_at = now()
        where id = $1`,
      [row.application_id, event.result === "consider" ? "concerns" : "clear"],
    );
  }

  return row.id;
}

async function applyPlaidWebhook(
  client: Queryable,
  plaid: PlaidIncomeProvider,
  rawBody: string,
): Promise<boolean> {
  let payload: { webhook_type?: string; user_id?: string };
  try {
    payload = JSON.parse(rawBody) as { webhook_type?: string; user_id?: string };
  } catch {
    return false;
  }

  if (payload.webhook_type !== "INCOME" || !payload.user_id) return false;

  const { rows } = await client.query<{ party_id: string }>(
    `select party_id from public.income_provider_users
      where provider = 'plaid' and provider_user_id = $1`,
    [payload.user_id],
  );
  const mapping = rows[0];
  if (!mapping) return false;

  const { rows: pending } = await client.query<{ id: string; days_requested: number | null }>(
    `select id, days_requested from public.income_verifications
      where party_id = $1 and provider = 'plaid'
      order by created_at desc limit 1`,
    [mapping.party_id],
  );
  const target = pending[0];
  if (!target) return false;

  const result = await plaid.fetchIncome({
    providerUserId: payload.user_id,
    daysRequested: target.days_requested ?? undefined,
  });

  await client.query(
    `
    update public.income_verifications
       set status = $2,
           verified_amount = $3::numeric,
           verified_currency = $4::public.currency_code,
           cadence = $5,
           employer_name = $6,
           provider_confidence = $7,
           provider_reference = coalesce($8, provider_reference),
           checked_at = $9::timestamptz,
           days_requested = $10,
           last_error = $11
     where id = $1
    `,
    [
      target.id,
      result.status,
      result.amount,
      result.currency,
      result.cadence,
      result.employerName,
      result.confidence,
      result.providerReference,
      result.checkedAt,
      result.daysRequested,
      result.unavailableReason ?? null,
    ],
  );

  return true;
}

export async function screeningRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/organisations/:organisationId/providers",
    {
      schema: {
        params,
        response: {
          200: z.object({
            screening: z.array(z.any()),
            income: z.object({
              configured: z.boolean(),
              provider: z.string(),
              environment: z.string(),
              note: z.string().nullable(),
            }),
            messaging: z.object({
              smsConfigured: z.boolean(),
              whatsappConfigured: z.boolean(),
              emailConfigured: z.boolean(),
              note: z.string().nullable(),
            }),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "org.settings");

        const smsConfigured = Boolean(
          env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_SMS_FROM,
        );
        const whatsappConfigured = Boolean(
          env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_WHATSAPP_FROM,
        );
        const emailConfigured = Boolean(
          (env.RESEND_API_KEY || (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD)) &&
          env.NOTIFICATION_EMAIL_FROM,
        );

        return {
          screening: configuredScreeningProviders(),
          income: {
            configured: incomeProviderConfigured(),
            provider: "Plaid",
            environment: env.PLAID_ENVIRONMENT,
            note: incomeProviderConfigured()
              ? "United States applications only. Plaid does not operate in Nigeria."
              : "Set PLAID_CLIENT_ID and PLAID_SECRET to verify income from bank data.",
          },
          messaging: {
            smsConfigured,
            whatsappConfigured,
            emailConfigured,
            note:
              whatsappConfigured && !env.TWILIO_WHATSAPP_CONTENT_SID
                ? "WhatsApp is configured without an approved template. Business-initiated messages outside a 24-hour window will be refused until TWILIO_WHATSAPP_CONTENT_SID is set."
                : null,
          },
        };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/applications/:applicationId/screening",
    {
      schema: {
        params: params.extend({ applicationId: z.string().uuid() }),
        response: {
          200: z.object({ screenings: z.array(z.any()), income: z.array(z.any()) }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, applicationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "application.view");

        const { rows } = await client.query(
          `
          select s.id, s.provider::text as provider, s.purpose::text as purpose,
                 s.status::text as status, s.result::text as result,
                 s.provider_url, s.report_reference, s.requested_at, s.completed_at,
                 s.last_error, u.name as requested_by_name
            from public.screening_reports s
            left join public.users u on u.id = s.requested_by
           where s.application_id = $1
           order by s.requested_at desc
          `,
          [applicationId],
        );

        const { rows: incomeRows } = await client.query(
          `
          select i.id, i.provider, i.status, i.verified_amount::text as verified_amount,
                 i.verified_currency, i.cadence, i.employer_name, i.provider_confidence,
                 i.checked_at, i.consent_given, i.last_error
            from public.income_verifications i
           where i.application_id = $1
           order by i.created_at desc
          `,
          [applicationId],
        );

        return {
          screenings: rows.map((row) => ({
            id: row.id,
            provider: row.provider,
            purpose: row.purpose,
            status: row.status,
            result: row.result,
            providerUrl: row.provider_url,
            reportReference: row.report_reference,
            requestedAt: row.requested_at,
            completedAt: row.completed_at,
            lastError: row.last_error,
            requestedByName: row.requested_by_name,
            agency: screeningProvider(row.provider as ScreeningProviderKey).agency,
          })),
          income: incomeRows.map((row) => ({
            id: row.id,
            provider: row.provider,
            status: row.status,
            amount: row.verified_amount
              ? { amount: row.verified_amount, currency: row.verified_currency }
              : null,
            cadence: row.cadence,
            employerName: row.employer_name,
            confidence: row.provider_confidence,
            checkedAt: row.checked_at,
            consentGiven: row.consent_given,
            lastError: row.last_error,
          })),
        };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/applications/:applicationId/screening",
    {
      schema: {
        params: params.extend({ applicationId: z.string().uuid() }),
        body: z.object({ packageKey: z.string().min(1).max(80).default("tenant_standard") }),
        response: {
          200: z.object({
            id: z.string().uuid(),
            provider: z.string(),
            status: z.string(),
            providerUrl: z.string().nullable(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, applicationId } = request.params;

      const prepared = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "application.review");

        const { rows } = await client.query<{
          party_name: string;
          party_email: string | null;
          party_phone: string | null;
          property_id: string;
          jurisdiction_code: string;
          region: string | null;
          country: string;
          screening_enabled: boolean | null;
          criteria_id: string | null;
        }>(
          `
            select pa.name as party_name, pa.email::text as party_email, pa.phone as party_phone,
                   p.id as property_id, p.jurisdiction_code, p.region,
                   j.country::text as country,
                   r.screening_enabled,
                   (select sc.id from public.screening_criteria sc
                     where sc.organisation_id = a.organisation_id
                       and (sc.property_id = p.id or sc.property_id is null)
                       and sc.effective_from <= current_date
                       and (sc.effective_to is null or sc.effective_to > current_date)
                     order by sc.property_id nulls last, sc.version desc
                     limit 1) as criteria_id
              from public.applications a
              join public.parties pa on pa.id = a.party_id
              join public.properties p on p.id = a.property_id
              join public.jurisdictions j on j.code = p.jurisdiction_code
              left join lateral public.jurisdiction_rule_at(p.jurisdiction_code, current_date) r
                     on true
             where a.id = $1
            `,
          [applicationId],
        );

        const row = rows[0];
        if (!row) throw notFound("Application");

        if (!row.screening_enabled) {
          throw unprocessable(
            "Screening is not enabled for this property's jurisdiction. Consumer-report " +
              "screening and adverse action are United States requirements.",
          );
        }
        if (!row.party_email) {
          throw unprocessable(
            "The applicant has no email address. The screening bureau invites them directly, " +
              "so one is required before a report can be ordered.",
          );
        }

        const { rows: openRows } = await client.query<{ id: string }>(
          `select id from public.screening_reports
              where application_id = $1 and status in ('requested', 'pending')`,
          [applicationId],
        );
        if (openRows[0]) {
          throw conflict("A screening is already in progress for this applicant.");
        }

        return row;
      });

      const purpose: ScreeningPurpose = "tenant";
      const providerKey = providerForPurpose(purpose);
      const provider = screeningProvider(providerKey);
      const name = splitName(prepared.party_name);
      const idempotencyKey = `app-${applicationId}-${Date.now()}`;

      const order = await provider.order({
        purpose,
        subjectKind: "applicant",
        subject: {
          firstName: name.firstName,
          lastName: name.lastName,
          email: prepared.party_email as string,
          phone: prepared.party_phone ?? undefined,
          workLocationState: prepared.region ?? undefined,
          workLocationCountry: prepared.country,
        },
        packageKey: request.body.packageKey,
        idempotencyKey,
      });

      return withElevated(
        contextFrom(request, organisationId),
        async (client) => {
          const { rows } = await client.query<{ id: string }>(
            `
            insert into public.screening_reports
              (organisation_id, provider, purpose, subject_kind, application_id, property_id,
               status, provider_reference, provider_url, screening_criteria_id, requested_by)
            values ($1, $2::public.screening_provider, 'tenant', 'applicant', $3, $4,
                    $5::public.screening_status, $6, $7, $8, $9)
            returning id
            `,
            [
              organisationId,
              providerKey,
              applicationId,
              prepared.property_id,
              order.status,
              order.providerReference,
              order.providerUrl,
              prepared.criteria_id,
              auth.id,
            ],
          );

          await client.query(
            `update public.applications
                set background_check_status = 'in_progress',
                    background_check_updated_at = now(),
                    background_check_updated_by = $2
              where id = $1`,
            [applicationId, auth.id],
          );

          return {
            id: rows[0]?.id as string,
            provider: order.provider,
            status: order.status,
            providerUrl: order.providerUrl,
          };
        },
        "The screening row is written after the bureau accepted the order. A staff caller holds " +
          "application.review but screening_reports has no insert policy, because an order is " +
          "placed by this service and never by a client.",
      );
    },
  );

  app.post(
    "/organisations/:organisationId/vendors/:vendorId/screening",
    {
      schema: {
        params: params.extend({ vendorId: z.string().uuid() }),
        body: z.object({ packageKey: z.string().min(1).max(80).default("driver_pro") }),
        response: {
          200: z.object({
            id: z.string().uuid(),
            provider: z.string(),
            status: z.string(),
            providerUrl: z.string().nullable(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, vendorId } = request.params;

      const vendor = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "workorder.close");

        const { rows } = await client.query<{
          name: string;
          email: string | null;
          phone: string | null;
        }>(`select name, email::text as email, phone from public.vendors where id = $1`, [
          vendorId,
        ]);

        const row = rows[0];
        if (!row) throw notFound("Vendor");
        if (!row.email) {
          throw unprocessable(
            "This vendor has no email address. Checkr invites the person directly, so one is " +
              "required before a check can be ordered.",
          );
        }
        return row;
      });

      const providerKey = providerForPurpose("employment");
      const provider = screeningProvider(providerKey);
      const name = splitName(vendor.name);

      const order = await provider.order({
        purpose: "employment",
        subjectKind: "vendor",
        subject: {
          firstName: name.firstName,
          lastName: name.lastName,
          email: vendor.email as string,
          phone: vendor.phone ?? undefined,
        },
        packageKey: request.body.packageKey,
        idempotencyKey: `vendor-${vendorId}-${Date.now()}`,
      });

      return withElevated(
        contextFrom(request, organisationId),
        async (client) => {
          const { rows } = await client.query<{ id: string }>(
            `
            insert into public.screening_reports
              (organisation_id, provider, purpose, subject_kind, vendor_id, status,
               provider_reference, provider_url, requested_by)
            values ($1, $2::public.screening_provider, 'employment', 'vendor', $3,
                    $4::public.screening_status, $5, $6, $7)
            returning id
            `,
            [
              organisationId,
              providerKey,
              vendorId,
              order.status,
              order.providerReference,
              order.providerUrl,
              auth.id,
            ],
          );
          return {
            id: rows[0]?.id as string,
            provider: order.provider,
            status: order.status,
            providerUrl: order.providerUrl,
          };
        },
        "The screening row is written after the bureau accepted the order.",
      );
    },
  );

  app.post(
    "/organisations/:organisationId/screening/:screeningId/refresh",
    {
      schema: {
        params: params.extend({ screeningId: z.string().uuid() }),
        response: { 200: z.object({ status: z.string(), result: z.string().nullable() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, screeningId } = request.params;

      const row = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "application.review");

        const { rows } = await client.query<{
          provider: ScreeningProviderKey;
          provider_reference: string | null;
        }>(
          `select provider::text as provider, provider_reference
             from public.screening_reports where id = $1`,
          [screeningId],
        );
        const found = rows[0];
        if (!found) throw notFound("Screening");
        if (!found.provider_reference) throw badRequest("That order has no provider reference.");
        return found;
      });

      const event = await screeningProvider(row.provider).fetch(row.provider_reference as string);

      return withElevated(
        contextFrom(request, organisationId),
        async (client) => {
          await applyEvent(client, event, row.provider);
          return { status: event.status, result: event.result };
        },
        "Applies a bureau result the caller has already been authorised to read.",
      );
    },
  );

  app.post(
    "/public/applications/:applicationId/income/link",
    {
      config: {
        rateLimit: { max: env.PUBLIC_RATE_LIMIT_MAX, timeWindow: env.PUBLIC_RATE_LIMIT_WINDOW_MS },
      },
      schema: {
        params: z.object({ applicationId: z.string().uuid() }),
        body: z.object({ resumeToken: z.string().min(16).max(200) }),
        response: {
          200: z.object({
            linkToken: z.string(),
            expiresAt: z.string(),
            provider: z.string(),
            daysRequested: z.number().int(),
          }),
        },
      },
    },
    async (request) => {
      const { applicationId } = request.params;

      return withElevated(
        contextFrom(request),
        async (client) => {
          const { rows } = await client.query<{
            organisation_id: string;
            party_id: string;
            party_name: string;
            country: string;
          }>(
            `
            select a.organisation_id, a.party_id, pa.name as party_name,
                   j.country::text as country
              from public.applications a
              join public.parties pa on pa.id = a.party_id
              join public.properties p on p.id = a.property_id
              join public.jurisdictions j on j.code = p.jurisdiction_code
             where a.id = $1 and a.resume_token = $2
            `,
            [applicationId, request.body.resumeToken],
          );

          const row = rows[0];
          if (!row) throw notFound("Application");
          assertIncomeSupported(row.country);

          const provider = incomeProvider();

          const { rows: mapped } = await client.query<{ provider_user_id: string }>(
            `select provider_user_id from public.income_provider_users
              where provider = $1 and party_id = $2`,
            [provider.key, row.party_id],
          );

          const providerUserId = await provider.ensureUser({
            clientUserId: row.party_id,
            existingUserId: mapped[0]?.provider_user_id ?? null,
          });

          await client.query(
            `
            insert into public.income_provider_users
              (organisation_id, party_id, provider, provider_user_id)
            values ($1, $2, $3, $4)
            on conflict (provider, party_id)
              do update set provider_user_id = excluded.provider_user_id
            `,
            [row.organisation_id, row.party_id, provider.key, providerUserId],
          );

          return provider.createLinkSession({
            providerUserId,
            webhookUrl: incomeWebhookUrl(),
          });
        },
        PUBLIC_INCOME_REASON,
      );
    },
  );

  app.post(
    "/public/applications/:applicationId/income/exchange",
    {
      config: {
        rateLimit: { max: env.PUBLIC_RATE_LIMIT_MAX, timeWindow: env.PUBLIC_RATE_LIMIT_WINDOW_MS },
      },
      schema: {
        params: z.object({ applicationId: z.string().uuid() }),
        body: z.object({
          resumeToken: z.string().min(16).max(200),
          publicToken: z.string().min(8).max(400),
          consentGiven: z.literal(true),
        }),
        response: {
          200: z.object({
            status: z.string(),
            amount: z.string().nullable(),
            currency: z.string().nullable(),
            employerName: z.string().nullable(),
          }),
        },
      },
    },
    async (request) => {
      const { applicationId } = request.params;

      const subject = await withElevated(
        contextFrom(request),
        async (client) => {
          const { rows } = await client.query<{
            organisation_id: string;
            party_id: string;
            country: string;
            provider_user_id: string | null;
          }>(
            `
            select a.organisation_id, a.party_id, j.country::text as country,
                   ipu.provider_user_id
              from public.applications a
              join public.properties p on p.id = a.property_id
              join public.jurisdictions j on j.code = p.jurisdiction_code
              left join public.income_provider_users ipu
                     on ipu.party_id = a.party_id and ipu.provider = $3
             where a.id = $1 and a.resume_token = $2
            `,
            [applicationId, request.body.resumeToken, incomeProvider().key],
          );
          const row = rows[0];
          if (!row) throw notFound("Application");
          assertIncomeSupported(row.country);
          return row;
        },
        PUBLIC_INCOME_REASON,
      );

      const provider = incomeProvider();
      const result = await provider.fetchIncome({
        providerUserId: assertLinkSessionExists(subject.provider_user_id),
      });

      return withElevated(
        contextFrom(request),
        async (client) => {
          await client.query(
            `
            insert into public.income_verifications
              (organisation_id, application_id, party_id, provider, provider_reference, status,
               verified_amount, verified_currency, cadence, employer_name, provider_confidence,
               consent_given, consent_at, checked_at, last_error, provider_user_id,
               days_requested)
            values ($1, $2, $3, $4, $5, $6, $7::numeric, $8::public.currency_code, $9, $10, $11,
                    true, now(), $12::timestamptz, $13, $14, $15)
            `,
            [
              subject.organisation_id,
              applicationId,
              subject.party_id,
              provider.key,
              result.providerReference,
              result.status,
              result.amount,
              result.currency,
              result.cadence,
              result.employerName,
              result.confidence,
              result.checkedAt,
              result.unavailableReason ?? null,
              subject.provider_user_id,
              result.daysRequested,
            ],
          );

          if (result.status === "verified" && result.amount && result.currency) {
            await client.query(
              `update public.parties
                  set monthly_income_amount = $2::numeric,
                      monthly_income_currency = $3::public.currency_code,
                      employer = coalesce($4, employer)
                where id = $1`,
              [subject.party_id, result.amount, result.currency, result.employerName],
            );
          }

          return {
            status: result.status,
            amount: result.amount,
            currency: result.currency,
            employerName: result.employerName,
          };
        },
        PUBLIC_INCOME_REASON,
      );
    },
  );
}

export async function screeningWebhookRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_request, body, done) => {
      done(null, { raw: typeof body === "string" ? body : body.toString("utf8") });
    },
  );

  fastify.post<{ Params: { provider: string } }>(
    "/webhooks/screening/:provider",
    async (request, reply) => {
      const raw = (request.body as { raw?: string })?.raw ?? "";

      if (request.params.provider === "plaid") {
        if (!incomeProviderConfigured()) {
          return reply.status(404).send({ received: false });
        }

        const plaid = incomeProvider() as PlaidIncomeProvider;
        const verified = await verifyPlaidWebhook({
          rawBody: raw,
          token: request.headers["plaid-verification"] as string | undefined,
          fetchKey: (keyId) => plaid.webhookVerificationKey(keyId),
        });

        if (!verified) {
          request.log.warn({ provider: "plaid" }, "plaid webhook verification rejected");
          return reply.status(401).send({ received: false });
        }

        const applied = await withElevated(
          contextFrom(request, null),
          async (client) => applyPlaidWebhook(client, plaid, raw),
          WEBHOOK_REASON,
        );

        return reply.status(200).send({ received: true, applied });
      }

      const key = request.params.provider as ScreeningProviderKey;
      if (key !== "checkr" && key !== "rentprep") {
        return reply.status(404).send({ received: false });
      }
      const signature =
        (request.headers["x-checkr-signature"] as string | undefined) ??
        (request.headers["x-rentprep-signature"] as string | undefined) ??
        (request.headers["x-signature"] as string | undefined);

      let provider;
      try {
        provider = screeningProvider(key);
      } catch {
        return reply.status(404).send({ received: false });
      }

      if (!provider.verifyWebhook(raw, signature)) {
        request.log.warn({ provider: key }, "screening webhook signature rejected");
        return reply.status(401).send({ received: false });
      }

      let event: ScreeningEvent | null = null;
      try {
        event = provider.parseWebhook(raw);
      } catch {
        event = null;
      }

      if (!event) return reply.status(200).send({ received: true, applied: false });

      const applied = await withElevated(
        contextFrom(request, null),
        async (client) => applyEvent(client, event as ScreeningEvent, key),
        WEBHOOK_REASON,
      );

      return reply.status(200).send({ received: true, applied: applied !== null });
    },
  );
}
