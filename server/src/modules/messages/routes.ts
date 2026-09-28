import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser, type Queryable } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission, requireVisibility } from "../../lib/access.js";
import { badRequest, notFound, unprocessable } from "../../lib/errors.js";
import { dispatchNow } from "../../lib/outbox.js";
import { env } from "../../env.js";
import { randomUUID } from "node:crypto";

/**
 * MESSAGING — one thread model, five audiences.
 *
 * Tenant messaging, owner updates, vendor coordination and applicant
 * follow-ups all run through here. What differs between them is who is in the
 * thread and what record it hangs off, not the machinery.
 *
 * Two things this module does NOT do, both deliberate:
 *
 *   It does not edit or delete a message. There is no route, because there is
 *   no policy, because a record of what was said to a tenant is worthless if it
 *   can be rewritten. A correction is a new message.
 *
 *   It does not decide who can read a thread. RLS does, through
 *   conversation_visible. The permission checks here are the API's own gate —
 *   they refuse early with a good message — but removing them would not open
 *   anything, which is the property that makes the layering worth having.
 *
 * A message may also be pushed to a real channel (email, SMS, WhatsApp). That
 * goes through the notification outbox rather than a direct send: written in
 * the same transaction as the message, delivered by the worker afterwards, so a
 * rolled-back send cannot have already reached someone's phone.
 */

const params = z.object({ organisationId: z.string().uuid() });
const threadParams = params.extend({ conversationId: z.string().uuid() });

/**
 * Resolves the caller's party id in this organisation, if they have one.
 *
 * Staff normally have none. A tenant, owner, applicant or vendor has exactly
 * one, and it is what identifies them as a participant.
 */
async function partyIdFor(
  client: Queryable,
  userId: string,
  organisationId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ id: string }>(
    `select id from public.parties where user_id = $1 and organisation_id = $2 limit 1`,
    [userId, organisationId],
  );
  return rows[0]?.id ?? null;
}

export async function messageRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------- the inbox

  /**
   * Threads the caller can reach, newest activity first.
   *
   * The unread count is per participant and computed against their own
   * last_read_at, so an agent reading a thread does not clear the tenant's
   * badge — the two are answering each other and both need to see the other's
   * reply arrive.
   */
  app.get(
    "/organisations/:organisationId/conversations",
    {
      schema: {
        params,
        querystring: z.object({
          status: z.enum(["open", "closed", "all"]).default("open"),
          kind: z
            .enum(["tenancy", "application", "work_order", "owner", "property", "general"])
            .optional(),
          tenancyId: z.string().uuid().optional(),
          workOrderId: z.string().uuid().optional(),
          applicationId: z.string().uuid().optional(),
          propertyId: z.string().uuid().optional(),
        }),
        response: { 200: z.object({ conversations: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const query = request.query;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "message.view");

        const partyId = await partyIdFor(client, auth.id, organisationId);

        const { rows } = await client.query(
          `
          select
            c.id, c.kind, c.subject, c.status,
            c.property_id, c.tenancy_id, c.application_id, c.work_order_id,
            c.last_message_at, c.last_message_preview, c.created_at,
            p.name  as property_name,
            u.label as unit_label,
            (select count(*) from public.messages m
              where m.conversation_id = c.id)::int as message_count,
            -- Unread for THIS caller: messages after their own last_read_at,
            -- excluding their own. A thread you just posted in is not unread.
            (select count(*) from public.messages m
              where m.conversation_id = c.id
                and (m.author_user_id is distinct from $2::uuid)
                and (m.author_party_id is distinct from $3::uuid)
                and m.created_at > coalesce((
                  select cp.last_read_at from public.conversation_participants cp
                  where cp.conversation_id = c.id
                    and (cp.user_id = $2::uuid or cp.party_id = $3::uuid)
                  limit 1
                ), 'epoch'::timestamptz))::int as unread_count,
            coalesce((
              select json_agg(json_build_object(
                'id',   cp.id,
                'role', cp.role,
                'name', coalesce(usr.name, pty.name),
                'avatarUrl', coalesce(usr.avatar_url, pty.avatar_url)
              ) order by cp.created_at)
              from public.conversation_participants cp
              left join public.users usr   on usr.id = cp.user_id
              left join public.parties pty on pty.id = cp.party_id
              where cp.conversation_id = c.id
            ), '[]'::json) as participants
          from public.conversations c
          left join public.properties p on p.id = c.property_id
          left join public.tenancies t  on t.id = c.tenancy_id
          left join public.units u      on u.id = t.unit_id
          where ($1::text = 'all' or c.status = $1)
            and ($4::text is null or c.kind = $4::public.conversation_kind)
            and ($5::uuid is null or c.tenancy_id = $5)
            and ($6::uuid is null or c.work_order_id = $6)
            and ($7::uuid is null or c.application_id = $7)
            and ($8::uuid is null or c.property_id = $8)
          order by c.last_message_at desc nulls last, c.created_at desc
          limit 200
          `,
          [
            query.status,
            auth.id,
            partyId,
            query.kind ?? null,
            query.tenancyId ?? null,
            query.workOrderId ?? null,
            query.applicationId ?? null,
            query.propertyId ?? null,
          ],
        );

        return { conversations: rows.map(toConversation) };
      });
    },
  );

  // ------------------------------------------------------- one thread

  app.get(
    "/organisations/:organisationId/conversations/:conversationId",
    {
      schema: {
        params: threadParams,
        response: {
          200: z.object({
            conversation: z.any(),
            messages: z.array(z.any()),
            participants: z.array(z.any()),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, conversationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "message.view");

        const partyId = await partyIdFor(client, auth.id, organisationId);

        const { rows: conversationRows } = await client.query(
          `
          select c.id, c.kind, c.subject, c.status,
                 c.property_id, c.tenancy_id, c.application_id, c.work_order_id,
                 c.last_message_at, c.last_message_preview, c.created_at,
                 p.name as property_name, u.label as unit_label,
                 w.reference as work_order_reference
          from public.conversations c
          left join public.properties p  on p.id = c.property_id
          left join public.tenancies t   on t.id = c.tenancy_id
          left join public.units u       on u.id = t.unit_id
          left join public.work_orders w on w.id = c.work_order_id
          where c.id = $1
          `,
          [conversationId],
        );

        const conversation = conversationRows[0];
        if (!conversation) throw notFound("Conversation");

        const { rows: messageRows } = await client.query(
          `
          select m.id, m.body, m.channel, m.system_note, m.attachment_paths,
                 m.created_at, m.ai_draft_id,
                 m.author_user_id, m.author_party_id,
                 coalesce(usr.name, pty.name) as author_name,
                 coalesce(usr.avatar_url, pty.avatar_url) as author_avatar,
                 (m.author_user_id is not null) as author_is_staff,
                 d.edited_before_send
          from public.messages m
          left join public.users usr    on usr.id = m.author_user_id
          left join public.parties pty  on pty.id = m.author_party_id
          left join public.ai_drafts d  on d.id = m.ai_draft_id
          where m.conversation_id = $1
          order by m.created_at
          `,
          [conversationId],
        );

        const { rows: participantRows } = await client.query(
          `
          select cp.id, cp.role, cp.user_id, cp.party_id, cp.last_read_at, cp.muted,
                 coalesce(usr.name, pty.name)        as name,
                 coalesce(usr.avatar_url, pty.avatar_url) as avatar_url,
                 coalesce(usr.email::text, pty.email::text) as email,
                 pty.phone
          from public.conversation_participants cp
          left join public.users usr   on usr.id = cp.user_id
          left join public.parties pty on pty.id = cp.party_id
          where cp.conversation_id = $1
          order by cp.created_at
          `,
          [conversationId],
        );

        return {
          conversation: {
            ...toConversation(conversation),
            workOrderReference: conversation.work_order_reference,
            // Whether the caller is in the thread themselves. Drives whether
            // the composer offers to add them when they reply.
            viewerIsParticipant: participantRows.some(
              (row) => row.user_id === auth.id || (partyId !== null && row.party_id === partyId),
            ),
          },
          messages: messageRows.map((message) => ({
            id: message.id,
            body: message.body,
            channel: message.channel,
            systemNote: message.system_note,
            attachmentPaths: message.attachment_paths ?? [],
            createdAt: message.created_at,
            authorName: message.author_name,
            authorAvatarUrl: message.author_avatar,
            authorIsStaff: message.author_is_staff,
            /** True when the text began as an AI draft. Shown on the message. */
            fromAiDraft: message.ai_draft_id !== null,
            aiDraftEdited: message.edited_before_send,
            /** Right-aligns the caller's own messages. */
            mine:
              message.author_user_id === auth.id ||
              (partyId !== null && message.author_party_id === partyId),
          })),
          participants: participantRows.map((row) => ({
            id: row.id,
            role: row.role,
            name: row.name,
            avatarUrl: row.avatar_url,
            email: row.email,
            phone: row.phone,
            lastReadAt: row.last_read_at,
            muted: row.muted,
            isStaff: row.user_id !== null,
          })),
        };
      });
    },
  );

  // ------------------------------------------------------- open a thread

  /**
   * Opens a thread about a record.
   *
   * The record decides the participants that matter: a tenancy thread starts
   * with its tenant in it, a work order thread with its assigned vendor. They
   * are added here rather than left to the caller, because a "tenant message"
   * with no tenant in it is a note to self that looks like a conversation.
   */
  app.post(
    "/organisations/:organisationId/conversations",
    {
      schema: {
        params,
        body: z
          .object({
            subject: z.string().min(1).max(200),
            kind: z
              .enum(["tenancy", "application", "work_order", "owner", "property", "general"])
              .default("general"),
            tenancyId: z.string().uuid().optional(),
            applicationId: z.string().uuid().optional(),
            workOrderId: z.string().uuid().optional(),
            propertyId: z.string().uuid().optional(),
            /** Extra people, beyond the ones the subject record implies. */
            partyIds: z.array(z.string().uuid()).max(20).optional(),
            userIds: z.array(z.string().uuid()).max(20).optional(),
            /** Optional opening message, so one call starts a real thread. */
            body: z.string().min(1).max(8000).optional(),
            channel: z.enum(["in_app", "email", "sms", "whatsapp"]).default("in_app"),
            aiDraftId: z.string().uuid().optional(),
            sms: z.boolean().default(false),
          })
          .refine(
            (value) =>
              value.kind === "general" ||
              value.tenancyId !== undefined ||
              value.applicationId !== undefined ||
              value.workOrderId !== undefined ||
              value.propertyId !== undefined,
            { message: "A thread of this kind must name the record it concerns." },
          ),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "message.send");

        const { rows } = await client.query<{ id: string; property_id: string | null }>(
          `
          insert into public.conversations
            (organisation_id, kind, subject, tenancy_id, application_id, work_order_id,
             property_id, created_by)
          values ($1, $2::public.conversation_kind, $3, $4, $5, $6, $7, $8)
          returning id, property_id
          `,
          [
            organisationId,
            input.kind,
            input.subject,
            input.tenancyId ?? null,
            input.applicationId ?? null,
            input.workOrderId ?? null,
            input.propertyId ?? null,
            auth.id,
          ],
        );

        const conversation = rows[0];
        if (!conversation) throw notFound("Conversation");

        // The opener is always in their own thread.
        await client.query(
          `
          insert into public.conversation_participants
            (organisation_id, conversation_id, user_id, role, last_read_at)
          values ($1, $2, $3, 'staff', now())
          on conflict do nothing
          `,
          [organisationId, conversation.id, auth.id],
        );

        // Participants implied by the subject record.
        const implied = await impliedParticipants(client, input);
        for (const participant of implied) {
          await client.query(
            `
            insert into public.conversation_participants
              (organisation_id, conversation_id, party_id, role)
            values ($1, $2, $3, $4::public.participant_role)
            on conflict do nothing
            `,
            [organisationId, conversation.id, participant.partyId, participant.role],
          );
        }

        for (const partyId of input.partyIds ?? []) {
          await client.query(
            `
            insert into public.conversation_participants
              (organisation_id, conversation_id, party_id, role)
            values ($1, $2, $3, 'tenant')
            on conflict do nothing
            `,
            [organisationId, conversation.id, partyId],
          );
        }

        for (const userId of input.userIds ?? []) {
          await client.query(
            `
            insert into public.conversation_participants
              (organisation_id, conversation_id, user_id, role)
            values ($1, $2, $3, 'staff')
            on conflict do nothing
            `,
            [organisationId, conversation.id, userId],
          );
        }

        let queued: string[] = [];
        if (input.body) {
          const messageId = await postMessage(client, {
            organisationId,
            conversationId: conversation.id,
            body: input.body,
            authorUserId: auth.id,
            authorPartyId: null,
            channel: input.channel,
            aiDraftId: input.aiDraftId ?? null,
            attachmentPaths: [],
          });
          if (context.userClass === "INTERNAL") {
            queued = await queueStaffReplyCopies(client, {
              organisationId,
              conversationId: conversation.id,
              messageId,
              body: input.body,
              authorUserId: auth.id,
              sms: input.sms || input.channel === "sms",
            });
          }
        }

        return { response: { id: conversation.id }, queued };
      });

      dispatchNow(result.queued, request.log);
      return result.response;
    },
  );

  // ------------------------------------------------------- reply

  app.post(
    "/organisations/:organisationId/conversations/:conversationId/messages",
    {
      schema: {
        params: threadParams,
        body: z.object({
          body: z.string().min(1).max(8000),
          channel: z.enum(["in_app", "email", "sms", "whatsapp"]).default("in_app"),
          /** Set when the text started as an AI draft, so provenance survives. */
          aiDraftId: z.string().uuid().optional(),
          /** Whether the agent changed the draft before sending it. */
          aiDraftEdited: z.boolean().optional(),
          attachmentPaths: z.array(z.string().max(400)).max(10).optional(),
          sms: z.boolean().default(false),
        }),
        response: {
          200: z.object({
            id: z.string().uuid(),
            copies: z.object({ email: z.number().int(), sms: z.number().int() }),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, conversationId } = request.params;
      const input = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "message.send");

        const { rows: threadRows } = await client.query<{ status: string }>(
          `select status from public.conversations where id = $1`,
          [conversationId],
        );
        const thread = threadRows[0];
        if (!thread) throw notFound("Conversation");
        if (thread.status !== "open") {
          throw unprocessable("This thread is closed. Reopen it before replying.");
        }

        const partyId = await partyIdFor(client, auth.id, organisationId);

        // An external caller writes as their party; staff write as themselves.
        // Getting this the wrong way round would attribute a tenant's reply to
        // a member of staff, and the insert policy would refuse it anyway.
        const asParty = context.userClass === "EXTERNAL";
        if (asParty && !partyId) {
          throw unprocessable(
            "This account is not linked to a person record in this organisation.",
          );
        }

        const messageId = await postMessage(client, {
          organisationId,
          conversationId,
          body: input.body,
          authorUserId: asParty ? null : auth.id,
          authorPartyId: asParty ? partyId : null,
          channel: input.channel,
          aiDraftId: input.aiDraftId ?? null,
          attachmentPaths: input.attachmentPaths ?? [],
        });

        // Close the provenance chain: what was generated, whether a person
        // changed it, and that it actually went out.
        if (input.aiDraftId) {
          await client.query(
            `
            update public.ai_drafts
               set sent_at = now(), sent_by = $2, edited_before_send = $3
             where id = $1 and organisation_id = $4
            `,
            [input.aiDraftId, auth.id, input.aiDraftEdited ?? false, organisationId],
          );
        }

        // Writing a message marks it read for its author.
        await client.query(
          `
          update public.conversation_participants
             set last_read_at = now()
           where conversation_id = $1
             and (user_id = $2::uuid or party_id = $3::uuid)
          `,
          [conversationId, asParty ? null : auth.id, asParty ? partyId : null],
        );

        const queued = asParty
          ? []
          : await queueStaffReplyCopies(client, {
              organisationId,
              conversationId,
              messageId,
              body: input.body,
              authorUserId: auth.id,
              sms: input.sms || input.channel === "sms",
            });

        const { rows: copyRows } = await client.query<{ channel: string; count: number }>(
          `select channel::text as channel, count(*)::int as count
             from public.notifications where id = any($1::uuid[]) group by channel`,
          [queued],
        );
        const copies = {
          email: copyRows.find((row) => row.channel === "email")?.count ?? 0,
          sms: copyRows.find((row) => row.channel === "sms")?.count ?? 0,
        };

        return { response: { id: messageId, copies }, queued };
      });

      dispatchNow(result.queued, request.log);
      return result.response;
    },
  );

  // ------------------------------------------------------- mark read

  app.post(
    "/organisations/:organisationId/conversations/:conversationId/read",
    {
      schema: {
        params: threadParams,
        response: { 200: z.object({ ok: z.literal(true) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, conversationId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "message.view");

        const partyId = await partyIdFor(client, auth.id, organisationId);

        await client.query(
          `
          update public.conversation_participants
             set last_read_at = now()
           where conversation_id = $1
             and (user_id = $2::uuid or ($3::uuid is not null and party_id = $3::uuid))
          `,
          [conversationId, auth.id, partyId],
        );

        return { ok: true as const };
      });
    },
  );

  // ------------------------------------------------------- close and reopen

  app.patch(
    "/organisations/:organisationId/conversations/:conversationId",
    {
      schema: {
        params: threadParams,
        body: z.object({
          status: z.enum(["open", "closed"]).optional(),
          subject: z.string().min(1).max(200).optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, conversationId } = request.params;
      const input = request.body;

      if (input.status === undefined && input.subject === undefined) {
        throw badRequest("Nothing to change.");
      }

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "message.send");

        const { rows } = await client.query<{ id: string }>(
          `
          update public.conversations
             set status  = coalesce($2, status),
                 subject = coalesce($3, subject)
           where id = $1
           returning id
          `,
          [conversationId, input.status ?? null, input.subject ?? null],
        );

        const row = rows[0];
        if (!row) throw notFound("Conversation");
        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------- participants

  app.post(
    "/organisations/:organisationId/conversations/:conversationId/participants",
    {
      schema: {
        params: threadParams,
        body: z
          .object({
            partyId: z.string().uuid().optional(),
            userId: z.string().uuid().optional(),
            role: z.enum(["staff", "tenant", "owner", "applicant", "vendor"]),
          })
          .refine((value) => (value.partyId === undefined) !== (value.userId === undefined), {
            message: "Name exactly one of partyId or userId.",
          }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, conversationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "message.send");

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.conversation_participants
            (organisation_id, conversation_id, user_id, party_id, role)
          values ($1, $2, $3, $4, $5::public.participant_role)
          on conflict do nothing
          returning id
          `,
          [organisationId, conversationId, input.userId ?? null, input.partyId ?? null, input.role],
        );

        const row = rows[0];
        if (!row) {
          // `on conflict do nothing` returns nothing when the person is already
          // there. That is a success, not a failure — report the existing row.
          const { rows: existing } = await client.query<{ id: string }>(
            `
            select id from public.conversation_participants
            where conversation_id = $1
              and (($2::uuid is not null and user_id = $2) or ($3::uuid is not null and party_id = $3))
            limit 1
            `,
            [conversationId, input.userId ?? null, input.partyId ?? null],
          );
          const found = existing[0];
          if (!found) throw notFound("Conversation");
          return { id: found.id };
        }

        return { id: row.id };
      });
    },
  );
}

// --------------------------------------------------------------- helpers

function toConversation(row: Record<string, unknown>) {
  return {
    id: row["id"],
    kind: row["kind"],
    subject: row["subject"],
    status: row["status"],
    propertyId: row["property_id"],
    propertyName: row["property_name"],
    unitLabel: row["unit_label"],
    tenancyId: row["tenancy_id"],
    applicationId: row["application_id"],
    workOrderId: row["work_order_id"],
    lastMessageAt: row["last_message_at"],
    lastMessagePreview: row["last_message_preview"],
    messageCount: row["message_count"] ?? 0,
    unreadCount: row["unread_count"] ?? 0,
    participants: row["participants"] ?? [],
    createdAt: row["created_at"],
  };
}

async function postMessage(
  client: Queryable,
  input: {
    organisationId: string;
    conversationId: string;
    body: string;
    authorUserId: string | null;
    authorPartyId: string | null;
    channel: "in_app" | "email" | "sms" | "whatsapp";
    aiDraftId: string | null;
    attachmentPaths: string[];
  },
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `
    insert into public.messages
      (organisation_id, conversation_id, body, author_user_id, author_party_id,
       channel, ai_draft_id, attachment_paths)
    values ($1, $2, $3, $4, $5, $6::public.notification_channel, $7, $8)
    returning id
    `,
    [
      input.organisationId,
      input.conversationId,
      input.body,
      input.authorUserId,
      input.authorPartyId,
      input.channel,
      input.aiDraftId,
      input.attachmentPaths,
    ],
  );

  const row = rows[0];
  if (!row) throw notFound("Conversation");
  return row.id;
}

/**
 * The people a thread's subject record implies.
 *
 * A tenancy thread has its tenant; an application thread its applicant; a work
 * order thread its assigned vendor and the person who reported the fault; an
 * owner thread the owners on the property. Nothing here adds someone who is not
 * already attached to the record.
 */
async function impliedParticipants(
  client: Queryable,
  input: {
    kind: string;
    tenancyId?: string | undefined;
    applicationId?: string | undefined;
    workOrderId?: string | undefined;
    propertyId?: string | undefined;
  },
): Promise<Array<{ partyId: string; role: "tenant" | "owner" | "applicant" | "vendor" }>> {
  const found: Array<{ partyId: string; role: "tenant" | "owner" | "applicant" | "vendor" }> = [];

  if (input.tenancyId) {
    const { rows } = await client.query<{ party_id: string }>(
      `select party_id from public.tenancies where id = $1`,
      [input.tenancyId],
    );
    if (rows[0]) found.push({ partyId: rows[0].party_id, role: "tenant" });
  }

  if (input.applicationId) {
    const { rows } = await client.query<{ party_id: string }>(
      `select party_id from public.applications where id = $1`,
      [input.applicationId],
    );
    if (rows[0]) found.push({ partyId: rows[0].party_id, role: "applicant" });
  }

  if (input.workOrderId) {
    const { rows } = await client.query<{
      vendor_party_id: string | null;
      reported_by_party_id: string | null;
    }>(
      `
      select v.party_id as vendor_party_id, w.reported_by_party_id
      from public.work_orders w
      left join public.vendors v on v.id = w.vendor_id
      where w.id = $1
      `,
      [input.workOrderId],
    );
    const row = rows[0];
    if (row?.vendor_party_id) found.push({ partyId: row.vendor_party_id, role: "vendor" });
    if (row?.reported_by_party_id) {
      found.push({ partyId: row.reported_by_party_id, role: "tenant" });
    }
  }

  if (input.kind === "owner" && input.propertyId) {
    const { rows } = await client.query<{ party_id: string }>(
      `
      -- Ownership spans a date range, and an owner whose share has ended is
      -- not on this thread. Units are covered too: a co-owner of one flat is
      -- an owner of the property for messaging purposes.
      select distinct o.party_id
      from public.ownerships o
      left join public.units u on u.id = o.unit_id
      where coalesce(o.property_id, u.property_id) = $1
        and o.from_date <= current_date
        and (o.to_date is null or o.to_date > current_date)
      `,
      [input.propertyId],
    );
    for (const row of rows) found.push({ partyId: row.party_id, role: "owner" });
  }

  // De-duplicate: a landlord who reported the fault on their own property
  // should not be added twice.
  const seen = new Set<string>();
  return found.filter((entry) => {
    if (seen.has(entry.partyId)) return false;
    seen.add(entry.partyId);
    return true;
  });
}

/**
 * Queues a copy of the message on a real channel.
 *
 * Uses the same outbox as the reminder ladder, so delivery, retries and the
 * per-record log are all the machinery that already exists. The idempotency
 * constraint on `notifications` is keyed by subject id, and the message id is
 * unique per message, so a retried request cannot double-send.
 */
async function queueStaffReplyCopies(
  client: Queryable,
  input: {
    organisationId: string;
    conversationId: string;
    messageId: string;
    body: string;
    authorUserId: string;
    sms: boolean;
  },
): Promise<string[]> {
  const { rows } = await client.query<{
    party_id: string;
    email: string | null;
    phone: string | null;
    subject: string;
    organisation_name: string;
    author_name: string | null;
  }>(
    `
    select cp.party_id, pty.email::text as email, pty.phone, c.subject,
           o.name as organisation_name, au.name as author_name
    from public.conversation_participants cp
    join public.conversations c on c.id = cp.conversation_id
    join public.organisations o on o.id = c.organisation_id
    join public.parties pty on pty.id = cp.party_id
    left join public.users au on au.id = $2
    where cp.conversation_id = $1
      and cp.party_id is not null
      and not cp.muted
    `,
    [input.conversationId, input.authorUserId],
  );

  const ids: string[] = [];
  const replyHint = env.PAYMENT_RETURN_URL
    ? `\n\nReply by signing in: ${new URL(env.PAYMENT_RETURN_URL).origin}/app`
    : "\n\nSign in to your portal to reply.";

  for (const recipient of rows) {
    const targets: Array<{
      channel: "email" | "sms";
      destination: string;
      subject: string | null;
      body: string;
    }> = [];
    if (recipient.email) {
      targets.push({
        channel: "email",
        destination: recipient.email,
        subject: `${recipient.organisation_name}: ${recipient.subject}`,
        body: `${recipient.author_name ? `${recipient.author_name} wrote:\n\n` : ""}${input.body}${replyHint}`,
      });
    }
    if (input.sms && recipient.phone) {
      targets.push({
        channel: "sms",
        destination: recipient.phone,
        subject: null,
        body: `${recipient.organisation_name}: ${input.body}`.slice(0, 1500),
      });
    }

    for (const target of targets) {
      const id = randomUUID();
      const { rowCount } = await client.query(
        `
        insert into public.notifications
          (id, organisation_id, alert_key, channel, subject_type, subject_id,
           party_id, destination, rendered_subject, rendered_body)
        values ($1, $2, 'message_received', $3::public.notification_channel, 'Message', $4,
                $5, $6, $7, $8)
        on conflict (alert_key, subject_type, subject_id, channel, destination) do nothing
        `,
        [
          id,
          input.organisationId,
          target.channel,
          input.messageId,
          recipient.party_id,
          target.destination,
          target.subject,
          target.body,
        ],
      );
      if (rowCount) ids.push(id);
    }
  }

  return ids;
}
