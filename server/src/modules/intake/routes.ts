import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withElevated, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import {
  loadOrgContext,
  requireInScope,
  requireInternal,
  requirePermission,
} from "../../lib/access.js";
import { conflict, forbidden, notFound, unauthenticated, unprocessable } from "../../lib/errors.js";
import { isAllowedContentType, putObject } from "../../lib/storage.js";
import { env } from "../../env.js";

const params = z.object({ organisationId: z.string().uuid() });

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

const address = z.union([
  z.string().min(3).max(320),
  z.object({ address: z.string().min(3).max(320), name: z.string().max(200).optional() }),
]);

const inboundBody = z.object({
  messageId: z.string().max(500).optional(),
  from: address,
  subject: z.string().max(1000).default(""),
  text: z.string().max(200_000).default(""),
  attachments: z
    .array(
      z.object({
        filename: z.string().max(300).default("attachment"),
        contentType: z.string().max(120),
        contentBase64: z.string(),
      }),
    )
    .max(20)
    .default([]),
});

export function hashInboundToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function parseSender(from: z.infer<typeof address>): { email: string; name: string | null } {
  if (typeof from !== "string") {
    return { email: from.address.trim().toLowerCase(), name: from.name?.trim() || null };
  }
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);
  if (match) {
    return { email: match[2]!.trim().toLowerCase(), name: match[1]!.trim() || null };
  }
  return { email: from.trim().toLowerCase(), name: null };
}

export async function intakeRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.post(
    "/inbound/email/:token",
    {
      bodyLimit: 40 * 1024 * 1024,
      config: {
        rateLimit: { max: env.PUBLIC_RATE_LIMIT_MAX, timeWindow: env.PUBLIC_RATE_LIMIT_WINDOW_MS },
      },
      schema: {
        params: z.object({ token: z.string().min(20).max(200) }),
        body: inboundBody,
        response: { 202: z.object({ id: z.string().uuid().nullable(), duplicate: z.boolean() }) },
      },
    },
    async (request, reply) => {
      const body = request.body;
      const tokenHash = hashInboundToken(request.params.token);
      const sender = parseSender(body.from);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sender.email)) {
        throw unprocessable("The sender address is not a usable email address.");
      }

      const organisationId = await withElevated(
        { userId: null, requestId: request.id },
        async (client) => {
          const { rows } = await client.query<{ id: string }>(
            "select id from public.organisations where inbound_email_token_hash = $1",
            [tokenHash],
          );
          return rows[0]?.id ?? null;
        },
        "An inbound email webhook has no user. The organisation is resolved only from the " +
          "hash of an unguessable per-organisation token in the URL.",
      );
      if (!organisationId) throw unauthenticated("Unknown intake address.");

      const attachmentPaths: string[] = [];
      for (const attachment of body.attachments.slice(0, MAX_ATTACHMENTS)) {
        const contentType = attachment.contentType.split(";")[0]!.trim().toLowerCase();
        if (!isAllowedContentType(contentType)) continue;
        const bytes = Buffer.from(attachment.contentBase64, "base64");
        if (bytes.byteLength === 0 || bytes.byteLength > MAX_ATTACHMENT_BYTES) continue;
        attachmentPaths.push(await putObject(organisationId, "document", contentType, bytes));
      }

      const inserted = await withElevated(
        { userId: null, requestId: request.id },
        async (client) => {
          const { rows } = await client.query<{ id: string }>(
            `
            insert into public.inbound_application_emails
              (organisation_id, message_id, from_address, from_name, subject, body_text,
               attachment_paths)
            values ($1, $2, $3, $4, $5, $6, $7)
            on conflict (organisation_id, message_id) do nothing
            returning id
            `,
            [
              organisationId,
              body.messageId ?? null,
              sender.email,
              sender.name,
              body.subject.slice(0, 500),
              body.text.slice(0, 50_000),
              attachmentPaths,
            ],
          );
          return rows[0]?.id ?? null;
        },
        "Stores an inbound email for the organisation resolved from its intake token.",
      );

      reply.code(202);
      return { id: inserted, duplicate: inserted === null };
    },
  );

  app.get(
    "/organisations/:organisationId/inbound-applications",
    {
      schema: {
        params,
        querystring: z.object({
          status: z.enum(["new", "converted", "dismissed", "all"]).default("new"),
        }),
        response: { 200: z.object({ emails: z.array(z.any()), available: z.boolean() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "application.review");
        if (context.propertyScope !== null) return { emails: [], available: false };

        const { rows } = await client.query(
          `
          select e.id, e.from_address::text as from_address, e.from_name, e.subject, e.body_text,
                 e.attachment_paths, e.received_at, e.status, e.application_id, e.handled_at,
                 u.name as handled_by_name
            from public.inbound_application_emails e
            left join public.users u on u.id = e.handled_by
           where ($1 = 'all' or e.status = $1)
           order by e.received_at desc
           limit 200
          `,
          [request.query.status],
        );

        return {
          available: true,
          emails: rows.map((row) => ({
            id: row.id,
            fromAddress: row.from_address,
            fromName: row.from_name,
            subject: row.subject,
            body: row.body_text,
            attachmentPaths: row.attachment_paths,
            receivedAt: new Date(row.received_at).toISOString(),
            status: row.status,
            applicationId: row.application_id,
            handledAt: row.handled_at ? new Date(row.handled_at).toISOString() : null,
            handledByName: row.handled_by_name,
          })),
        };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/inbound-applications/:emailId/convert",
    {
      schema: {
        params: params.extend({ emailId: z.string().uuid() }),
        body: z.object({
          propertyId: z.string().uuid(),
          unitId: z.string().uuid().optional(),
          name: z.string().trim().min(1).max(200),
          phone: z.string().trim().max(40).optional(),
        }),
        response: { 200: z.object({ applicationId: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, emailId } = request.params;
      const body = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "application.review");
        requireInScope(context, body.propertyId);
        if (context.propertyScope !== null) {
          throw forbidden(
            "Emailed applications are handled by staff with access to every property.",
          );
        }

        const { rows: emailRows } = await client.query<{ from_address: string; status: string }>(
          `select from_address::text as from_address, status
             from public.inbound_application_emails where id = $1 for update`,
          [emailId],
        );
        const email = emailRows[0];
        if (!email) throw notFound("Email");
        if (email.status !== "new") throw conflict("This email has already been handled.");

        const { rows: propertyRows } = await client.query<{
          id: string;
          application_fee_mode: string;
          application_fee_amount: string | null;
          application_fee_currency: string | null;
          country: string;
          currency: string;
        }>(
          `
          select p.id, p.application_fee_mode::text as application_fee_mode,
                 p.application_fee_amount::text as application_fee_amount,
                 p.application_fee_currency::text as application_fee_currency,
                 j.country::text as country, j.currency::text as currency
            from public.properties p
            join public.jurisdictions j on j.code = p.jurisdiction_code
           where p.id = $1
          `,
          [body.propertyId],
        );
        const property = propertyRows[0];
        if (!property) throw notFound("Property");

        if (body.unitId) {
          const unit = await client.query(
            "select 1 from public.units where id = $1 and property_id = $2",
            [body.unitId, body.propertyId],
          );
          if (unit.rows.length === 0) throw notFound("Unit");
        }

        const { rows: partyRows } = await client.query<{ id: string }>(
          `
          insert into public.parties
            (organisation_id, name, email, phone, stage, country, reporting_currency)
          values ($1, $2, $3, $4, 'applicant', $5::public.country_code, $6::public.currency_code)
          on conflict (organisation_id, email) where email is not null do update
            set name  = coalesce(nullif(public.parties.name, ''), excluded.name),
                phone = coalesce(public.parties.phone, excluded.phone)
          returning id
          `,
          [
            organisationId,
            body.name,
            email.from_address,
            body.phone || null,
            property.country,
            property.currency,
          ],
        );
        const partyId = partyRows[0]?.id;
        if (!partyId) throw unprocessable("Could not create the applicant.");

        const charged = property.application_fee_mode !== "none" && property.application_fee_amount;
        const { rows: applicationRows } = await client.query<{ id: string }>(
          `
          insert into public.applications
            (organisation_id, property_id, unit_id, party_id, status, fee_status,
             fee_amount, fee_currency, current_step, answers, source)
          values ($1, $2, $3, $4, 'incomplete', $5::public.application_fee_status,
                  $6::numeric, $7::public.currency_code, 'contact', '{}'::jsonb, 'email')
          returning id
          `,
          [
            organisationId,
            body.propertyId,
            body.unitId ?? null,
            partyId,
            charged ? "unpaid" : "not_required",
            charged ? property.application_fee_amount : null,
            charged ? property.application_fee_currency : null,
          ],
        );
        const applicationId = applicationRows[0]?.id;
        if (!applicationId) throw unprocessable("Could not create the application.");

        await client.query(
          `
          update public.inbound_application_emails
             set status = 'converted', application_id = $2, handled_by = $3, handled_at = now()
           where id = $1
          `,
          [emailId, applicationId, auth.id],
        );

        return { applicationId };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/inbound-applications/:emailId/dismiss",
    {
      schema: {
        params: params.extend({ emailId: z.string().uuid() }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, emailId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "application.review");

        const { rows } = await client.query<{ id: string }>(
          `
          update public.inbound_application_emails
             set status = 'dismissed', handled_by = $2, handled_at = now()
           where id = $1 and status = 'new'
          returning id
          `,
          [emailId, auth.id],
        );
        const row = rows[0];
        if (!row) throw notFound("Email");
        return { id: row.id };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/inbound-email",
    {
      schema: {
        params,
        response: { 200: z.object({ configured: z.boolean() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "org.settings");
        const { rows } = await client.query<{ configured: boolean }>(
          `select inbound_email_token_hash is not null as configured
             from public.organisations where id = $1`,
          [organisationId],
        );
        return { configured: rows[0]?.configured ?? false };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/inbound-email/rotate",
    {
      schema: {
        params,
        response: { 200: z.object({ webhookPath: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const token = randomBytes(32).toString("base64url");

      await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "org.settings");
        requireInternal(context);
        const { rowCount } = await client.query(
          "update public.organisations set inbound_email_token_hash = $2 where id = $1",
          [organisationId, hashInboundToken(token)],
        );
        if (!rowCount) throw notFound("Organisation");
      });

      return { webhookPath: `/v1/inbound/email/${token}` };
    },
  );
}
