import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission, requireVisibility } from "../../lib/access.js";
import { notFound } from "../../lib/errors.js";

/**
 * The notification LOG, read over HTTP.
 *
 * The outbox itself is a cron process (`src/jobs/notifications.ts`) — it decides
 * what to send and sends it, and nothing in this module does either. What lives
 * here is the read side plus two narrow write actions, because the spec's
 * requirement is that "every notification is logged against the record it
 * concerns": an agent looking at a tenancy must be able to see every reminder
 * ever sent about it, and a tenant asking "did you tell me?" must be answerable.
 *
 * WHY THE SEND LOOP IS NOT EXPOSED HERE. An HTTP endpoint that drains the queue
 * would be one behind a load balancer, and two instances draining concurrently
 * is how a tenant gets the same reminder twice. The claim-before-send in the job
 * makes that safe, but the job is also the only thing that should ever run it —
 * so this module can queue and retry, and cannot flush.
 */

const params = z.object({ organisationId: z.string().uuid() });

export async function notificationRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  /**
   * The log, filterable by the record it concerns.
   *
   * `subjectType` + `subjectId` is the pairing that answers "what have we told
   * this tenant about this charge", which is the question that actually gets
   * asked — on a tenancy screen, in a dispute, or when an agent is deciding
   * whether chasing again is reasonable.
   */
  app.get(
    "/organisations/:organisationId/notifications",
    {
      schema: {
        params,
        querystring: z.object({
          subjectType: z.string().max(40).optional(),
          subjectId: z.string().uuid().optional(),
          state: z.enum(["queued", "sending", "sent", "failed", "suppressed"]).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
        response: { 200: z.object({ notifications: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const query = request.query;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        // A tenant may read what was sent to them; RLS decides which rows that
        // is, so the permission here is only the visibility floor.
        requireVisibility(context, "tenancy.view");

        const { rows } = await client.query(
          `
          select n.id, n.alert_key, n.channel, n.state, n.subject_type, n.subject_id,
                 n.destination, n.rendered_subject, n.rendered_body,
                 n.scheduled_for, n.attempts, n.last_error, n.sent_at,
                 n.provider_reference, n.created_at,
                 pa.name as party_name
          from public.notifications n
          left join public.parties pa on pa.id = n.party_id
          where ($1::text is null or n.subject_type = $1)
            and ($2::uuid is null or n.subject_id = $2)
            and ($3::text is null or n.state = $3::public.notification_state)
          order by coalesce(n.sent_at, n.scheduled_for) desc
          limit $4
          `,
          [query.subjectType ?? null, query.subjectId ?? null, query.state ?? null, query.limit],
        );

        return {
          notifications: rows.map((n) => ({
            id: n.id,
            alertKey: n.alert_key,
            channel: n.channel,
            state: n.state,
            subjectType: n.subject_type,
            subjectId: n.subject_id,
            destination: n.destination,
            subject: n.rendered_subject,
            body: n.rendered_body,
            scheduledFor: n.scheduled_for,
            attempts: n.attempts,
            lastError: n.last_error,
            sentAt: n.sent_at,
            providerReference: n.provider_reference,
            createdAt: n.created_at,
            partyName: n.party_name,
          })),
        };
      });
    },
  );

  /**
   * Retry a failed notification.
   *
   * Returns it to the queue for the job to pick up — it does not send. Resets
   * `attempts` because a human has looked at the failure and decided it is worth
   * another go, which is different from the automatic backoff having more
   * budget left.
   *
   * Only a FAILED row can be retried. Re-queueing something already sent would
   * send a tenant a second copy of a reminder they have already had.
   */
  app.post(
    "/organisations/:organisationId/notifications/:notificationId/retry",
    {
      schema: {
        params: params.extend({ notificationId: z.string().uuid() }),
        response: { 200: z.object({ id: z.string().uuid(), state: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, notificationId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "org.settings");

        const { rows } = await client.query<{ id: string; state: string }>(
          `
          update public.notifications
             set state = 'queued', attempts = 0, last_error = null,
                 scheduled_for = now()
           where id = $1 and state = 'failed'
          returning id, state
          `,
          [notificationId],
        );

        // Out of scope, non-existent, and not-failed are one answer: there is
        // nothing here to retry.
        const row = rows[0];
        if (!row) throw notFound("Failed notification");
        return { id: row.id, state: row.state };
      });
    },
  );

  /**
   * Suppress a queued notification.
   *
   * The row is kept and marked `suppressed` rather than deleted, because "we
   * decided not to tell them" is itself part of the record — and because a
   * deleted row would be re-queued by the next scheduling pass, the idempotency
   * constraint having nothing left to collide with.
   */
  app.post(
    "/organisations/:organisationId/notifications/:notificationId/suppress",
    {
      schema: {
        params: params.extend({ notificationId: z.string().uuid() }),
        body: z.object({ reason: z.string().min(1).max(400) }),
        response: { 200: z.object({ id: z.string().uuid(), state: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, notificationId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "org.settings");

        const { rows } = await client.query<{ id: string; state: string }>(
          `
          update public.notifications
             set state = 'suppressed', last_error = $2
           where id = $1 and state in ('queued', 'failed')
          returning id, state
          `,
          [notificationId, `Suppressed: ${request.body.reason}`],
        );

        const row = rows[0];
        if (!row) throw notFound("Queued notification");
        return { id: row.id, state: row.state };
      });
    },
  );

  /**
   * What the outbox looks like right now.
   *
   * Small enough to sit on the admin screen. `oldestQueued` is the number that
   * matters: a queue with a thousand items is fine, a queue whose oldest item is
   * three days old means the cron has stopped and nobody noticed.
   */
  app.get(
    "/organisations/:organisationId/notifications/health",
    {
      schema: {
        params,
        response: {
          200: z.object({
            queued: z.number().int(),
            failed: z.number().int(),
            sentToday: z.number().int(),
            oldestQueuedAt: z.string().nullable(),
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

        const { rows } = await client.query<{
          queued: number;
          failed: number;
          sent_today: number;
          oldest_queued_at: string | null;
        }>(
          `
          select
            count(*) filter (where state = 'queued')::int as queued,
            count(*) filter (where state = 'failed')::int as failed,
            count(*) filter (where state = 'sent'
                             and sent_at >= date_trunc('day', now()))::int as sent_today,
            min(scheduled_for) filter (where state = 'queued') as oldest_queued_at
          from public.notifications
          `,
        );

        const row = rows[0];
        return {
          queued: row?.queued ?? 0,
          failed: row?.failed ?? 0,
          sentToday: row?.sent_today ?? 0,
          oldestQueuedAt: row?.oldest_queued_at
            ? new Date(row.oldest_queued_at).toISOString()
            : null,
        };
      });
    },
  );
}
