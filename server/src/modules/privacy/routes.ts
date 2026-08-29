import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, type Queryable } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";

/**
 * SUBJECT ACCESS — the person's own copy of what is held about them.
 *
 * Required in both markets this product serves. Nigeria's Data Protection Act
 * 2023 gives a data subject the right to a copy of their personal data;
 * California's CCPA and the GDPR (which reaches any Nigerian agency letting to
 * EU residents) say the same thing in different words. None of them accept
 * "email support and we'll get back to you" as a mechanism.
 *
 * IT RUNS AS THE CALLER. Every query below goes through `readAsUser`, so
 * row-level security decides what is in the file. That is not a convenience —
 * it is the correctness argument. An export assembled with elevated privileges
 * would be a second, parallel implementation of every access rule in the
 * product, and the first one to drift would hand one tenant another tenant's
 * ledger. Here the export cannot contain a row the person could not already
 * read through the API.
 *
 * WHAT IS DELIBERATELY ABSENT. The national identity number: it is never
 * stored, so there is nothing to return (see lib/identity.ts). Password
 * material: this service never sees it. Other people's personal data: a
 * conversation returns the caller's own messages, not the counterparty's, since
 * a subject access request is not a route to someone else's correspondence.
 */

/**
 * One export. `generatedAt` and the section keys are stable, because a person
 * comparing this year's file with last year's should not have to guess whether
 * a renamed key means data was removed.
 */
const exportResponse = z.object({
  generatedAt: z.string(),
  subject: z.object({
    userId: z.string(),
    name: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    userClass: z.string().nullable(),
    createdAt: z.string().nullable(),
  }),
  notice: z.string(),
  organisations: z.array(z.record(z.unknown())),
  personRecords: z.array(z.record(z.unknown())),
  tenancies: z.array(z.record(z.unknown())),
  charges: z.array(z.record(z.unknown())),
  payments: z.array(z.record(z.unknown())),
  applications: z.array(z.record(z.unknown())),
  identityChecks: z.array(z.record(z.unknown())),
  documents: z.array(z.record(z.unknown())),
  messages: z.array(z.record(z.unknown())),
  notifications: z.array(z.record(z.unknown())),
});

/** Runs a query and returns its rows, or an empty array if the relation is empty. */
async function rowsOf(
  client: Queryable,
  sql: string,
  params: unknown[] = [],
): Promise<Array<Record<string, unknown>>> {
  const { rows } = await client.query(sql, params);
  return rows as Array<Record<string, unknown>>;
}

export async function privacyRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  /**
   * The caller's own data, across every organisation they appear in.
   *
   * No organisation parameter: a tenant who has rented from two agencies has
   * one set of rights, not two, and should not have to know the agencies' ids
   * to exercise them. The transaction declares no organisation, so policies
   * resolve against the caller alone.
   */
  app.get(
    "/me/data-export",
    {
      schema: {
        response: { 200: exportResponse },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);

      const payload = await readAsUser(contextFrom(request, null), async (client) => {
        const [profile] = await rowsOf(
          client,
          `select id, name, email::text as email, phone, user_class, created_at
             from public.users where id = $1`,
          [auth.id],
        );

        const organisations = await rowsOf(
          client,
          `select o.id, o.name, m.created_at as member_since, r.key as role
             from public.memberships m
             join public.organisations o on o.id = m.organisation_id
             join public.roles r on r.id = m.role_id
            where m.user_id = $1`,
          [auth.id],
        );

        // The party rows are the person as the AGENCY holds them, which can
        // differ from the account profile — a letting agent may have recorded a
        // second phone number. Both are the person's data and both belong here.
        const personRecords = await rowsOf(
          client,
          `select id, organisation_id, name, email::text as email, phone, stage,
                  country, reporting_currency, employer,
                  monthly_income_amount::text as monthly_income_amount,
                  monthly_income_currency, created_at, updated_at
             from public.parties where user_id = $1`,
          [auth.id],
        );

        const tenancies = await rowsOf(
          client,
          `select t.id, t.organisation_id, t.property_id, t.unit_id, t.start_date,
                  t.end_date, t.rent_amount::text as rent_amount, t.rent_currency,
                  t.rent_cycle, t.status, t.created_at
             from public.tenancies t
             join public.parties p on p.id = t.party_id
            where p.user_id = $1`,
          [auth.id],
        );

        const charges = await rowsOf(
          client,
          `select c.id, c.tenancy_id, c.kind, c.amount::text as amount, c.currency,
                  c.due_date, c.created_at
             from public.charges c
             join public.tenancies t on t.id = c.tenancy_id
             join public.parties p on p.id = t.party_id
            where p.user_id = $1`,
          [auth.id],
        );

        const payments = await rowsOf(
          client,
          `select pay.id, pay.tenancy_id, pay.amount::text as amount, pay.currency,
                  pay.received_on, pay.method, pay.reference, pay.created_at
             from public.payments pay
             join public.tenancies t on t.id = pay.tenancy_id
             join public.parties p on p.id = t.party_id
            where p.user_id = $1`,
          [auth.id],
        );

        const applications = await rowsOf(
          client,
          `select a.id, a.organisation_id, a.property_id, a.unit_id, a.status,
                  a.submitted_on, a.decided_on, a.decision_note, a.created_at
             from public.applications a
             join public.parties p on p.id = a.party_id
            where p.user_id = $1`,
          [auth.id],
        );

        // OUTCOMES ONLY. The number itself is never stored anywhere in this
        // product, so there is nothing here to return and nothing to redact.
        const identityChecks = await rowsOf(
          client,
          `select v.id, v.outcome, v.matched_fields, v.provider, v.provider_reference,
                  v.checked_at, v.consent_text_version
             from public.identity_verifications v
             join public.parties p on p.id = v.party_id
            where p.user_id = $1`,
          [auth.id],
        );

        const documents = await rowsOf(
          client,
          `select distinct d.id, d.organisation_id, d.document_type, d.title,
                  d.created_at, s.signed_at, s.signature_method, s.signer_role,
                  s.consent_at, s.consent_text_version
             from public.documents d
             join public.document_signatures s on s.document_id = d.id
             join public.parties p on p.id = s.party_id
            where p.user_id = $1`,
          [auth.id],
        );

        // The caller's OWN messages. A subject access request is not a route to
        // the other side of a conversation.
        const messages = await rowsOf(
          client,
          `select m.id, m.conversation_id, m.body, m.channel, m.created_at
             from public.messages m
            where m.author_user_id = $1`,
          [auth.id],
        );

        const notifications = await rowsOf(
          client,
          `select n.id, n.channel, n.destination, n.rendered_subject, n.rendered_body,
                  n.state, n.scheduled_for, n.sent_at
             from public.notifications n
             join public.parties p on p.id = n.party_id
            where p.user_id = $1`,
          [auth.id],
        );

        return {
          generatedAt: new Date().toISOString(),
          subject: {
            userId: auth.id,
            name: (profile?.["name"] as string) ?? null,
            email: (profile?.["email"] as string) ?? null,
            phone: (profile?.["phone"] as string) ?? null,
            userClass: (profile?.["user_class"] as string) ?? null,
            createdAt: profile?.["created_at"]
              ? new Date(profile["created_at"] as string).toISOString()
              : null,
          },
          notice:
            "This file contains the personal data held about you by the agencies " +
            "listed under 'organisations'. Financial records and the audit trail " +
            "are retained for as long as the law requires, and are not deleted on " +
            "request. Your national identity number is never stored by this " +
            "service and therefore does not appear here.",
          organisations,
          personRecords,
          tenancies,
          charges,
          payments,
          applications,
          identityChecks,
          documents,
          messages,
          notifications,
        };
      });

      // Offered as a download rather than rendered: this is a file someone
      // keeps, and the filename is what makes it findable a year later.
      void reply.header(
        "content-disposition",
        `attachment; filename="personal-data-${new Date().toISOString().slice(0, 10)}.json"`,
      );

      return payload;
    },
  );
}
