import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { withElevated } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { badRequest, forbidden, notFound, unprocessable } from "../../lib/errors.js";
import { env } from "../../env.js";
import { notificationProvider } from "../../lib/notify.js";
import { incomeProviderConfigured, incomeVerificationSupported } from "../../lib/income.js";
import {
  CODE_TTL_MINUTES,
  MAX_ATTEMPTS,
  codeMatches,
  codeMessage,
  generateCode,
  hashCode,
} from "../../lib/contact-codes.js";

/**
 * THE PUBLIC APPLICATION FORM.
 *
 * The only unauthenticated write surface in the product. Everything here is
 * reachable by anyone with a link, which changes what each protection is for.
 *
 * NO CALLER, SO NO RLS. An applicant has no account, no membership and no JWT,
 * so RLS cannot scope them — there is no identity for a policy to test. Every
 * route below therefore runs elevated, and the safety comes from three things
 * instead:
 *
 *   1. The SLUG is the capability. It is the only way in, it names exactly one
 *      property, and every write is pinned to that property's organisation —
 *      taken from the slug lookup, never from the request body. A caller cannot
 *      name an organisation.
 *   2. The RESUME TOKEN is unguessable and scopes a caller to ONE draft. It is
 *      never derived from the application id, so holding one tells you nothing
 *      about any other.
 *   3. RATE LIMITING is tighter here than anywhere else, because this endpoint
 *      accepts writes with no login at all.
 *
 * SAVES PROGRESS, WORKS ON A BAD CONNECTION. Each step PATCHes the answers it
 * collected and returns immediately. Nothing is held client-side waiting for a
 * final submit, so a dropped connection at step four costs step four, not the
 * whole application.
 */

const ELEVATED_REASON =
  "The public application form is reachable without a login. An applicant has no " +
  "membership and no JWT, so RLS has no identity to scope by. Access is instead " +
  "bounded by the property slug (which pins the organisation server-side) and by " +
  "an unguessable resume token scoping the caller to a single draft. No value " +
  "that decides WHERE a row lands is ever taken from the request body.";

/** Answers are free-form per jurisdiction, so the shape is deliberately open —
 *  but bounded, so a public endpoint cannot be used to store arbitrary bulk. */
const answersSchema = z
  .record(z.string().max(80), z.unknown())
  .refine((value) => JSON.stringify(value).length <= 32_000, {
    message: "Those answers are too large.",
  });

export async function publicRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  /**
   * A tighter bucket than the global one, keyed by IP.
   *
   * The global limiter buckets authenticated callers by user id and everyone
   * else by IP; here there is never a user id, so this is the only thing
   * standing between the form and someone scripting it.
   */
  const publicRateLimit = {
    max: env.PUBLIC_RATE_LIMIT_MAX,
    timeWindow: env.PUBLIC_RATE_LIMIT_WINDOW_MS,
  };

  // ------------------------------------------------------------- the property

  /**
   * What the form needs to render itself: the property, its fee, and the
   * organisation's brand.
   *
   * A TENANT SEES THEIR AGENT'S NAME, NOT OURS. This returns the organisation's
   * logo, colour and licence badge so the public form is branded as Ashgrove
   * Estates, not as Rentroll.
   *
   * Deliberately narrow. It exposes no unit list, no rent roll, no owner and no
   * count of anything — a property's public face, not its record.
   */
  app.get(
    "/public/apply/:slug",
    {
      config: { rateLimit: publicRateLimit },
      schema: {
        params: z.object({ slug: z.string().max(80) }),
        response: { 200: z.object({ property: z.any(), organisation: z.any() }) },
      },
    },
    async (request) => {
      const { slug } = request.params;

      return withElevated(
        contextFrom(request),
        async (client) => {
          const { rows } = await client.query(
            `
            select p.id, p.name, p.address_line, p.city, p.region, p.property_type,
                   p.cover_photo_url, p.description, p.jurisdiction_code,
                   p.application_fee_mode,
                   p.application_fee_amount::text as fee_amount,
                   p.application_fee_currency, p.applications_open,
                   o.id as org_id, o.name as org_name, o.logo_url, o.brand_color,
                   o.support_email, o.support_phone,
                   -- The identity step only appears where the jurisdiction says
                   -- it applies. A Texas applicant is never asked for a NIN.
                   r.identity_verification_enabled,
                   r.screening_enabled,
                   j.country::text as country
            from public.properties p
            join public.organisations o on o.id = p.organisation_id
            join public.jurisdictions j on j.code = p.jurisdiction_code
            cross join lateral public.jurisdiction_rule_at(p.jurisdiction_code, current_date) r
            where p.application_slug = $1 and p.archived_at is null
            `,
            [slug],
          );

          const row = rows[0];
          if (!row) throw notFound("Property");
          if (!row.applications_open) {
            throw forbidden("This property is not accepting applications at the moment.");
          }

          // The LASRERA badge, where the organisation holds a current licence.
          const licence = await client.query(
            `select body, registration_number
               from public.organisation_licences
              where organisation_id = $1 and expires_on >= current_date
              limit 1`,
            [row.org_id],
          );

          return {
            property: {
              id: row.id,
              name: row.name,
              addressLine: row.address_line,
              city: row.city,
              region: row.region,
              propertyType: row.property_type,
              coverPhotoUrl: row.cover_photo_url,
              description: row.description,
              jurisdictionCode: row.jurisdiction_code,
              applicationFeeMode: row.application_fee_mode,
              applicationFee: row.fee_amount
                ? { amount: row.fee_amount, currency: row.application_fee_currency }
                : null,
              identityVerificationEnabled: row.identity_verification_enabled ?? false,
              screeningEnabled: row.screening_enabled ?? false,
              incomeVerificationEnabled:
                incomeVerificationSupported(row.country) && incomeProviderConfigured(),
            },
            organisation: {
              name: row.org_name,
              logoUrl: row.logo_url,
              brandColor: row.brand_color,
              supportEmail: row.support_email,
              supportPhone: row.support_phone,
              licence: licence.rows[0]
                ? {
                    body: licence.rows[0].body,
                    registrationNumber: licence.rows[0].registration_number,
                  }
                : null,
            },
          };
        },
        ELEVATED_REASON,
      );
    },
  );

  // ------------------------------------------------------- confirm the contact

  /**
   * Send a confirmation code to the address the applicant typed.
   *
   * THIS IS THE STEP THAT MAKES THE EMAIL A PROVEN CLAIM. Before it existed,
   * `start` treated "knows the address" as proof of identity and handed back
   * the saved answers and resume token of whoever owned it — so a public slug
   * plus a guessed email was a complete read AND write of a stranger's
   * application. The code closes that by moving the proof into a channel only
   * the applicant controls.
   *
   * ALWAYS 202, WHATEVER HAPPENS. The response is identical whether the address
   * has an application in progress, has never been seen, or is malformed. An
   * endpoint that answers differently is an oracle: it would let the same
   * attacker enumerate which addresses have applied to which property, which is
   * most of what the leak was worth in the first place.
   */
  app.post(
    "/public/apply/:slug/code",
    {
      config: { rateLimit: publicRateLimit },
      schema: {
        params: z.object({ slug: z.string().max(80) }),
        body: z.object({
          email: z.string().email().max(200),
          channel: z.enum(["email", "whatsapp"]).default("email"),
          /** Required for WhatsApp; ignored for email. */
          phone: z.string().max(40).optional(),
        }),
        response: {
          202: z.object({
            sent: z.literal(true),
            channel: z.enum(["email", "whatsapp"]),
            expiresInMinutes: z.number(),
          }),
        },
      },
    },
    async (request, reply) => {
      const { slug } = request.params;
      const email = request.body.email.trim().toLowerCase();
      const channel = request.body.channel;

      // Everything that could differ between a known and an unknown address is
      // done inside this block, and none of it changes the reply.
      const issued = await withElevated(
        contextFrom(request),
        async (client) => {
          const { rows } = await client.query<{
            id: string;
            organisation_id: string;
            applications_open: boolean;
            organisation_name: string;
          }>(
            `select p.id, p.organisation_id, p.applications_open, o.name as organisation_name
               from public.properties p
               join public.organisations o on o.id = p.organisation_id
              where p.application_slug = $1 and p.archived_at is null`,
            [slug],
          );

          const property = rows[0];
          if (!property || !property.applications_open) return null;

          const code = generateCode();

          // Replaces any live code for this person and property. Re-requesting
          // must not leave two valid codes standing, and must not reset the
          // attempt ceiling by accumulating fresh rows beside the exhausted one.
          await client.query(
            `
            insert into public.application_contact_codes
              (organisation_id, property_id, email, channel, code_hash, expires_at)
            values ($1, $2, $3, $4, $5, now() + ($6 || ' minutes')::interval)
            on conflict (property_id, email) do update
              set code_hash   = excluded.code_hash,
                  channel     = excluded.channel,
                  expires_at  = excluded.expires_at,
                  attempts    = 0,
                  consumed_at = null,
                  created_at  = now()
            `,
            [
              property.organisation_id,
              property.id,
              email,
              channel,
              hashCode(code, property.id),
              String(CODE_TTL_MINUTES),
            ],
          );

          return { code, property };
        },
        ELEVATED_REASON,
      );

      if (issued) {
        const { subject, body } = codeMessage(issued.code, issued.property.organisation_name);
        const destination = channel === "whatsapp" ? (request.body.phone ?? "") : email;

        if (destination) {
          const result = await notificationProvider()
            .send({
              channel,
              destination,
              subject,
              body,
              reference: `apply-code-${issued.property.id}`,
            })
            .catch((error: unknown) => ({
              delivered: false,
              providerReference: null,
              error: String(error),
            }));

          // The code itself is never logged. Whether it went out is, because a
          // silent transport failure looks identical to a mistyped address from
          // the applicant's side.
          if (!result.delivered) {
            request.log.warn(
              { channel, propertyId: issued.property.id, error: result.error },
              "application confirmation code could not be delivered",
            );
          }

          // Development runs on the mock transport, which sends nothing. Without
          // this the form is untestable locally, because the code exists only as
          // a hash. Production never reaches here: env.ts refuses to boot with no
          // email transport configured.
          if (!env.isProduction && notificationProvider().name === "mock") {
            request.log.info(
              { email, code: issued.code },
              "DEV ONLY — confirmation code, because the mock transport sends nothing",
            );
          }
        }
      }

      reply.code(202);
      return { sent: true as const, channel, expiresInMinutes: CODE_TTL_MINUTES };
    },
  );

  // ------------------------------------------------------------- start / resume

  /**
   * Begin an application, or pick one up again.
   *
   * ONE PERSON RECORD THROUGHOUT starts here. The party is matched on email
   * within the organisation, so someone who applied for a different unit last
   * month is the same person — not a second profile that has to be reconciled
   * when they are eventually approved.
   *
   * GATED ON THE CONFIRMATION CODE. Nothing below runs — no party is created,
   * no application is created, and above all no existing application's answers
   * or resume token are returned — until the caller proves they control the
   * address by presenting the code sent to it.
   *
   * Returns a resume token. That token is the applicant's only credential, and
   * it is generated server-side.
   */
  app.post(
    "/public/apply/:slug/start",
    {
      config: { rateLimit: publicRateLimit },
      schema: {
        params: z.object({ slug: z.string().max(80) }),
        body: z.object({
          name: z.string().min(1).max(200),
          email: z.string().email().max(200),
          phone: z.string().max(40).optional(),
          /** The code sent to `email` by POST /public/apply/:slug/code. */
          code: z.string().min(1).max(16),
        }),
        response: {
          201: z.object({
            applicationId: z.string().uuid(),
            resumeToken: z.string(),
            currentStep: z.string().nullable(),
            answers: z.any(),
          }),
        },
      },
    },
    async (request, reply) => {
      const { slug } = request.params;
      const body = request.body;

      const result = await withElevated(
        contextFrom(request),
        async (client) => {
          const propertyRows = await client.query<{
            id: string;
            organisation_id: string;
            applications_open: boolean;
            application_fee_mode: string;
            application_fee_amount: string | null;
            application_fee_currency: string | null;
          }>(
            `select id, organisation_id, applications_open, application_fee_mode,
                    application_fee_amount::text as application_fee_amount,
                    application_fee_currency
               from public.properties
              where application_slug = $1 and archived_at is null`,
            [slug],
          );
          const property = propertyRows.rows[0];
          if (!property) throw notFound("Property");
          if (!property.applications_open) {
            throw forbidden("This property is not accepting applications at the moment.");
          }

          // The organisation comes from the SLUG, never from the body.
          const organisationId = property.organisation_id;

          /**
           * THE GATE. Everything after this line is reachable only by someone
           * who received the code at the address they are claiming.
           *
           * The attempt is counted BEFORE the comparison, and in the same
           * statement that reads the row. Counting afterwards — or in a second
           * round trip — lets a caller fire five hundred parallel guesses that
           * all read `attempts = 0` before any of them writes, which is a
           * ceiling in name only.
           */
          const email = body.email.trim().toLowerCase();

          const codeRows = await client.query<{ code_hash: string; exhausted: boolean }>(
            `
            update public.application_contact_codes
               set attempts = attempts + 1
             where property_id = $1
               and email = $2
               and consumed_at is null
               and expires_at > now()
               and attempts < $3
            returning code_hash, attempts >= $3 as exhausted
            `,
            [property.id, email, MAX_ATTEMPTS],
          );

          const issued = codeRows.rows[0];

          // No live code, or the ceiling is spent. Deliberately the SAME error
          // either way: distinguishing them tells a guesser whether to keep
          // going or to request a fresh code, which is the one hint worth
          // withholding.
          if (!issued || !codeMatches(body.code, issued.code_hash, property.id)) {
            throw forbidden(
              "That confirmation code is not right, or it has expired. Request a new one.",
            );
          }

          // Single use. A code that stays valid after it has worked is a
          // standing credential sitting in a mailbox.
          await client.query(
            `update public.application_contact_codes
                set consumed_at = now()
              where property_id = $1 and email = $2`,
            [property.id, email],
          );

          const partyRows = await client.query<{ id: string }>(
            `
            insert into public.parties
              (organisation_id, name, email, phone, stage, country, reporting_currency)
            values ($1, $2, $3, $4, 'applicant', 'NG', 'NGN')
            -- The predicate is repeated because parties_email_unique is a
            -- PARTIAL index. Postgres will not infer a partial index unless the
            -- conflict target restates its WHERE clause.
            on conflict (organisation_id, email) where email is not null do update
              set name  = coalesce(nullif(excluded.name, ''), public.parties.name),
                  phone = coalesce(excluded.phone, public.parties.phone)
            returning id
            `,
            [organisationId, body.name, email, body.phone ?? null],
          );
          const partyId = partyRows.rows[0]?.id;
          if (!partyId) throw unprocessable("Could not start that application.");

          // Resume an unfinished application for the same person and property
          // rather than starting a second one beside it.
          const existing = await client.query<{
            id: string;
            resume_token: string;
            current_step: string | null;
            answers: unknown;
          }>(
            `select id, resume_token, current_step, answers
               from public.applications
              where property_id = $1 and party_id = $2 and status = 'incomplete'
              limit 1`,
            [property.id, partyId],
          );

          if (existing.rows[0]) {
            return {
              applicationId: existing.rows[0].id,
              resumeToken: existing.rows[0].resume_token,
              currentStep: existing.rows[0].current_step,
              answers: existing.rows[0].answers ?? {},
            };
          }

          const feeStatus = property.application_fee_mode === "none" ? "not_required" : "unpaid";

          const inserted = await client.query<{ id: string; resume_token: string }>(
            `
            insert into public.applications
              (organisation_id, property_id, party_id, status, fee_status,
               fee_amount, fee_currency, current_step, answers)
            values ($1, $2, $3, 'incomplete', $4::public.application_fee_status,
                    $5::numeric, $6::public.currency_code, 'contact', '{}'::jsonb)
            returning id, resume_token
            `,
            [
              organisationId,
              property.id,
              partyId,
              feeStatus,
              property.application_fee_amount,
              property.application_fee_currency,
            ],
          );

          const row = inserted.rows[0];
          if (!row) throw unprocessable("Could not start that application.");

          return {
            applicationId: row.id,
            resumeToken: row.resume_token,
            currentStep: "contact",
            answers: {},
          };
        },
        ELEVATED_REASON,
      );

      reply.code(201);
      return result;
    },
  );

  // ------------------------------------------------------------- save progress

  /**
   * Save one step's answers.
   *
   * MERGES rather than replaces, so a step that only collected two fields
   * cannot wipe the four collected before it — which is exactly what would
   * happen on a flaky connection if the client sent the whole object each time.
   *
   * A submitted application is frozen. Someone holding an old resume token
   * cannot rewrite what an agent has already read and decided on.
   */
  app.patch(
    "/public/applications/:applicationId",
    {
      config: { rateLimit: publicRateLimit },
      schema: {
        params: z.object({ applicationId: z.string().uuid() }),
        body: z.object({
          resumeToken: z.string().min(16).max(200),
          currentStep: z.string().max(40).optional(),
          answers: answersSchema.optional(),
        }),
        response: { 200: z.object({ currentStep: z.string().nullable(), answers: z.any() }) },
      },
    },
    async (request) => {
      const { applicationId } = request.params;
      const body = request.body;

      return withElevated(
        contextFrom(request),
        async (client) => {
          const { rows } = await client.query<{
            current_step: string | null;
            answers: unknown;
          }>(
            `
            update public.applications
               set answers = answers || coalesce($3::jsonb, '{}'::jsonb),
                   current_step = coalesce($4, current_step),
                   updated_at = now()
             where id = $1
               and resume_token = $2
               and status = 'incomplete'
            returning current_step, answers
            `,
            [
              applicationId,
              body.resumeToken,
              body.answers ? JSON.stringify(body.answers) : null,
              body.currentStep ?? null,
            ],
          );

          // A wrong token and a submitted application are the SAME answer, so
          // neither can be probed for.
          if (!rows[0]) throw notFound("Application");

          return { currentStep: rows[0].current_step, answers: rows[0].answers ?? {} };
        },
        ELEVATED_REASON,
      );
    },
  );

  /** Read a draft back, for resuming on another device. */
  app.get(
    "/public/applications/:applicationId",
    {
      config: { rateLimit: publicRateLimit },
      schema: {
        params: z.object({ applicationId: z.string().uuid() }),
        querystring: z.object({ resumeToken: z.string().min(16).max(200) }),
        response: {
          200: z.object({
            status: z.string(),
            currentStep: z.string().nullable(),
            answers: z.any(),
          }),
        },
      },
    },
    async (request) => {
      const { applicationId } = request.params;

      return withElevated(
        contextFrom(request),
        async (client) => {
          const { rows } = await client.query(
            `select status, current_step, answers
               from public.applications
              where id = $1 and resume_token = $2`,
            [applicationId, request.query.resumeToken],
          );
          if (!rows[0]) throw notFound("Application");
          return {
            status: rows[0].status,
            currentStep: rows[0].current_step,
            answers: rows[0].answers ?? {},
          };
        },
        ELEVATED_REASON,
      );
    },
  );

  // ------------------------------------------------------------- co-applicants

  /**
   * Co-applicants live in the answers blob, not as their own party rows.
   *
   * A co-applicant is a claim the lead applicant is making, not yet a person
   * the organisation has any relationship with. Creating party rows for them at
   * this point would mean anyone with a public link could write arbitrary
   * people into a customer's CRM. They become real records if and when the
   * application is approved.
   */
  app.post(
    "/public/applications/:applicationId/co-applicants",
    {
      config: { rateLimit: publicRateLimit },
      schema: {
        params: z.object({ applicationId: z.string().uuid() }),
        body: z.object({
          resumeToken: z.string().min(16).max(200),
          coApplicants: z
            .array(
              z.object({
                name: z.string().min(1).max(200),
                email: z.string().email().max(200).optional(),
                phone: z.string().max(40).optional(),
                relationship: z.string().max(80).optional(),
              }),
            )
            .max(5),
        }),
        response: { 200: z.object({ count: z.number().int() }) },
      },
    },
    async (request) => {
      const { applicationId } = request.params;
      const body = request.body;

      return withElevated(
        contextFrom(request),
        async (client) => {
          const { rows } = await client.query(
            `
            update public.applications
               set answers = jsonb_set(answers, '{coApplicants}', $3::jsonb, true),
                   updated_at = now()
             where id = $1 and resume_token = $2 and status = 'incomplete'
            returning id
            `,
            [applicationId, body.resumeToken, JSON.stringify(body.coApplicants)],
          );
          if (!rows[0]) throw notFound("Application");
          return { count: body.coApplicants.length };
        },
        ELEVATED_REASON,
      );
    },
  );

  // ------------------------------------------------------------- submit

  /**
   * Submit.
   *
   * Advances the person from `applicant` to `prospect` — still one record, one
   * stage further along. The agent's review queue is what turns a prospect into
   * an approved person, and the New Tenancy wizard is what turns that into a
   * tenant.
   */
  app.post(
    "/public/applications/:applicationId/submit",
    {
      config: { rateLimit: publicRateLimit },
      schema: {
        params: z.object({ applicationId: z.string().uuid() }),
        body: z.object({ resumeToken: z.string().min(16).max(200) }),
        response: { 200: z.object({ id: z.string().uuid(), status: z.string() }) },
      },
    },
    async (request) => {
      const { applicationId } = request.params;

      return withElevated(
        contextFrom(request),
        async (client) => {
          const current = await client.query<{
            answers: Record<string, unknown>;
            party_id: string;
          }>(
            `select answers, party_id from public.applications
              where id = $1 and resume_token = $2 and status = 'incomplete'`,
            [applicationId, request.body.resumeToken],
          );
          const application = current.rows[0];
          if (!application) throw notFound("Application");

          // The minimum an agent needs to act on it at all. Checked here rather
          // than only in the browser, because the browser is not a gate.
          const answers = application.answers ?? {};
          const missing = ["employer", "monthlyIncome", "moveInDate"].filter(
            (key) => answers[key] === undefined || answers[key] === "",
          );
          if (missing.length > 0) {
            throw badRequest(
              `This application is not finished. Still needed: ${missing.join(", ")}.`,
            );
          }

          const { rows } = await client.query<{ id: string; status: string }>(
            `update public.applications
                set status = 'submitted', submitted_on = now(), current_step = 'submitted'
              where id = $1 and resume_token = $2
             returning id, status`,
            [applicationId, request.body.resumeToken],
          );
          const row = rows[0];
          if (!row) throw notFound("Application");

          // ONE PERSON RECORD: a stage change, never a second profile.
          await client.query(
            `update public.parties set stage = 'prospect'
              where id = $1 and stage = 'applicant'`,
            [application.party_id],
          );

          return { id: row.id, status: row.status };
        },
        ELEVATED_REASON,
      );
    },
  );
}
