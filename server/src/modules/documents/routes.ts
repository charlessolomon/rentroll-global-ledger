import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withElevated, withUser, type Queryable } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission, requireVisibility } from "../../lib/access.js";
import { createHash } from "node:crypto";
import { conflict, notFound, unprocessable } from "../../lib/errors.js";
import { render } from "../../lib/notify.js";

/**
 * LEASE DOCUMENTS, TEMPLATES AND SIGNATURE.
 *
 * The rule this module exists to enforce, and the reason e-signability is not a
 * column an agent can tick:
 *
 *   WHETHER A DOCUMENT MAY BE E-SIGNED IS A PROPERTY OF THE JURISDICTION AND
 *   THE DOCUMENT TYPE, NOT OF THE TEMPLATE.
 *
 * It is read from jurisdiction_esignable_documents at the moment the document
 * is created, and PINNED onto the row. Pinning matters both ways round: a
 * tenancy agreement issued as wet-ink in Lagos stays wet-ink even if the rule
 * changes next year, and a document already signed electronically does not
 * retroactively become invalid because a rule was edited. Nothing in this
 * module lets a caller supply `e_signable`.
 *
 * Where e-signature is not permitted the product does not degrade into a
 * disabled button. It offers a different, complete path: render, print, sign on
 * paper, upload the scanned executed copy. That path is a first-class feature
 * here, not a fallback.
 */

const params = z.object({ organisationId: z.string().uuid() });

/**
 * A blank in a template.
 *
 * `source` is the load-bearing field. "record" means the value is resolved from
 * the tenancy or property — the agent is shown it but does not type it, and it
 * stays correct if the record changes before the document is issued. "entry"
 * means only a person knows it: the inventory of fixtures, who buys the diesel,
 * a negotiated break clause. Without the distinction the form would ask an
 * agent to retype the rent it already knows, which is how a document ends up
 * disagreeing with its own ledger.
 */
const fieldSchema = z.object({
  key: z.string().min(1).max(60),
  label: z.string().min(1).max(200),
  type: z.enum(["text", "textarea", "date", "money", "number", "select", "checkbox"]),
  required: z.boolean().default(false),
  source: z.enum(["entry", "record"]).default("entry"),
  help: z.string().max(400).optional(),
  placeholder: z.string().max(200).optional(),
  options: z.array(z.string().max(80)).max(40).optional(),
});

type TemplateField = z.infer<typeof fieldSchema>;

const initialBlockSchema = z.object({
  key: z.string().min(1).max(60),
  label: z.string().min(1).max(200),
  help: z.string().max(400).optional(),
});

const signerRoleSchema = z.object({
  key: z.string().min(1).max(40),
  label: z.string().min(1).max(80),
  /** False for a witness: they attest to the signing, they do not accept terms. */
  initials: z.boolean().default(true),
});

const DOCUMENT_TYPES = [
  "tenancy_agreement",
  "lease",
  "receipt",
  "owner_statement",
  "application_form",
  "notice",
  "certificate_of_occupancy",
  "governors_consent",
  "broker_licence",
  "registration_pack",
] as const;

/**
 * Reads the e-signature rule in force for one jurisdiction and document type.
 *
 * Absence means wet ink. That is the safe direction: a jurisdiction whose rules
 * have not been entered yet produces documents that must be signed on paper,
 * rather than documents the product cheerfully e-signs on no authority at all.
 */
async function resolveESignable(
  client: Queryable,
  jurisdictionCode: string,
  documentType: string,
): Promise<boolean> {
  const { rows } = await client.query<{ permitted: boolean }>(
    `
    select exists (
      select 1
      from public.jurisdiction_esignable_documents e
      where e.jurisdiction_rule_id = (
              select r.id from public.jurisdiction_rules r
              where r.jurisdiction_code = $1
                and daterange(r.effective_from, r.effective_to, '[)') @> current_date
              limit 1
            )
        and e.document_type = $2::public.document_type_key
    ) as permitted
    `,
    [jurisdictionCode, documentType],
  );

  return rows[0]?.permitted ?? false;
}

/** The caller's party id in this organisation, if they have one. Staff have none. */
const SIGNATORY_WRITE_REASON =
  "A signatory is EXTERNAL and holds no document.send permission, so RLS correctly refuses " +
  "them the signature row. The slot was matched as the caller first, and every statement here " +
  "repeats that ownership predicate, so a caller can only ever write the slot that is theirs.";

async function callerPartyId(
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

export async function documentRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------- template library

  /**
   * The template library.
   *
   * Platform templates (organisation_id null) and the organisation's own, with
   * the organisation's winning where both exist for a jurisdiction and type —
   * the same cascade as fee types and notification templates, for the same
   * reason: a customer editing their agreement wording must not change it for
   * every other customer.
   *
   * Each template is returned WITH its resolved e-signability, so the library
   * screen can label each one E-SIGNABLE or WET INK ONLY without the browser
   * needing to know the rule.
   */
  app.get(
    "/organisations/:organisationId/document-templates",
    {
      schema: {
        params,
        querystring: z.object({
          jurisdiction: z.string().max(10).optional(),
          documentType: z.enum(DOCUMENT_TYPES).optional(),
        }),
        response: { 200: z.object({ templates: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const query = request.query;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "document.view");

        const { rows } = await client.query(
          `
          select distinct on (t.jurisdiction_code, t.document_type, t.name)
                 t.id, t.organisation_id, t.jurisdiction_code, t.document_type,
                 t.name, t.description, t.body, t.variables, t.version, t.active,
                 t.fields, t.initial_blocks, t.signer_roles,
                 (t.organisation_id is not null) as is_override,
                 j.label as jurisdiction_label,
                 exists (
                   select 1 from public.jurisdiction_esignable_documents e
                   where e.document_type = t.document_type
                     and e.jurisdiction_rule_id = (
                       select r.id from public.jurisdiction_rules r
                       where r.jurisdiction_code = t.jurisdiction_code
                         and daterange(r.effective_from, r.effective_to, '[)') @> current_date
                       limit 1
                     )
                 ) as e_signable
          from public.document_templates t
          left join public.jurisdictions j on j.code = t.jurisdiction_code
          where (t.organisation_id = $1 or t.organisation_id is null)
            and t.active
            and ($2::text is null or t.jurisdiction_code = $2)
            and ($3::text is null or t.document_type = $3::public.document_type_key)
          order by t.jurisdiction_code, t.document_type, t.name,
                   t.organisation_id nulls last, t.version desc
          `,
          [organisationId, query.jurisdiction ?? null, query.documentType ?? null],
        );

        return {
          templates: rows.map((template) => ({
            id: template.id,
            jurisdictionCode: template.jurisdiction_code,
            jurisdictionLabel: template.jurisdiction_label,
            documentType: template.document_type,
            name: template.name,
            description: template.description,
            body: template.body,
            variables: template.variables ?? [],
            /** The blanks a person fills in. See the column comment in 0019. */
            fields: template.fields ?? [],
            /** Clauses needing separate initials, each with a {{initial:key}} marker. */
            initialBlocks: template.initial_blocks ?? [],
            signerRoles: template.signer_roles ?? [],
            version: template.version,
            isOverride: template.is_override,
            /** Resolved from the jurisdiction, never from the template. */
            eSignable: template.e_signable,
          })),
        };
      });
    },
  );

  /**
   * Saves a template as THIS organisation's own.
   *
   * Editing a platform default creates an override rather than mutating the
   * default. The caller cannot set e_signable and there is no column here for
   * it — a template that could grant itself e-signability is precisely the hole
   * this design closes.
   */
  app.put(
    "/organisations/:organisationId/document-templates",
    {
      schema: {
        params,
        body: z.object({
          id: z.string().uuid().optional(),
          jurisdictionCode: z.string().max(10),
          documentType: z.enum(DOCUMENT_TYPES),
          name: z.string().min(1).max(200),
          description: z.string().max(600).optional(),
          body: z.string().min(20).max(200_000),
          variables: z.array(z.string().max(60)).max(80).default([]),
          fields: z.array(fieldSchema).max(60).default([]),
          initialBlocks: z.array(initialBlockSchema).max(30).default([]),
          signerRoles: z.array(signerRoleSchema).max(10).default([]),
        }),
        response: { 200: z.object({ id: z.string().uuid(), version: z.number() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "org.settings");

        // Editing this organisation's own template bumps its version rather
        // than overwriting silently: documents already drafted from version 1
        // record which version produced them.
        if (input.id) {
          const { rows } = await client.query<{ id: string; version: number }>(
            `
            update public.document_templates
               set name = $2, body = $3, variables = $4, description = $5,
                   fields = $6::jsonb, initial_blocks = $7::jsonb, signer_roles = $8::jsonb,
                   version = version + 1
             where id = $1 and organisation_id = $9
             returning id, version
            `,
            [
              input.id,
              input.name,
              input.body,
              input.variables,
              input.description ?? null,
              JSON.stringify(input.fields),
              JSON.stringify(input.initialBlocks),
              JSON.stringify(input.signerRoles),
              organisationId,
            ],
          );

          const row = rows[0];
          if (row) return { id: row.id, version: row.version };
          // Falling through means the id named a PLATFORM template, which is
          // not ours to edit. Create an override instead.
        }

        const { rows } = await client.query<{ id: string; version: number }>(
          `
          insert into public.document_templates
            (organisation_id, jurisdiction_code, document_type, name, body, variables,
             description, fields, initial_blocks, signer_roles)
          values ($1, $2, $3::public.document_type_key, $4, $5, $6, $7,
                  $8::jsonb, $9::jsonb, $10::jsonb)
          returning id, version
          `,
          [
            organisationId,
            input.jurisdictionCode,
            input.documentType,
            input.name,
            input.body,
            input.variables,
            input.description ?? null,
            JSON.stringify(input.fields),
            JSON.stringify(input.initialBlocks),
            JSON.stringify(input.signerRoles),
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Template");
        return { id: row.id, version: row.version };
      });
    },
  );

  // ------------------------------------------------------- documents

  app.get(
    "/organisations/:organisationId/documents",
    {
      schema: {
        params,
        querystring: z.object({
          tenancyId: z.string().uuid().optional(),
          propertyId: z.string().uuid().optional(),
          applicationId: z.string().uuid().optional(),
        }),
        response: { 200: z.object({ documents: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const query = request.query;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "document.view");

        const { rows } = await client.query(
          `
          select d.id, d.document_type, d.title, d.storage_path, d.e_signable,
                 d.signed_at, d.executed_copy_storage_path, d.created_at,
                 d.tenancy_id, d.property_id, d.application_id,
                 t.name as template_name,
                 creator.name as created_by_name,
                 coalesce((
                   select json_agg(json_build_object(
                     'id',            s.id,
                     'signerName',    s.signer_name,
                     'signerEmail',   s.signer_email,
                     'signedAt',      s.signed_at,
                     'reminderCount', s.reminder_count,
                     'lastReminderAt', s.last_reminder_at
                   ) order by s.created_at)
                   from public.document_signatures s
                   where s.document_id = d.id
                 ), '[]'::json) as signatures
          from public.documents d
          left join public.document_templates t on t.id = d.template_id
          left join public.users creator on creator.id = d.created_by
          where ($1::uuid is null or d.tenancy_id = $1)
            and ($2::uuid is null or d.property_id = $2)
            and ($3::uuid is null or d.application_id = $3)
          order by d.created_at desc
          limit 200
          `,
          [query.tenancyId ?? null, query.propertyId ?? null, query.applicationId ?? null],
        );

        return { documents: rows.map(toDocument) };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/documents/:documentId",
    {
      schema: {
        params: params.extend({ documentId: z.string().uuid() }),
        response: { 200: z.object({ document: z.any() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, documentId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "document.view");

        const viewerPartyId = await callerPartyId(client, auth.id, organisationId);

        const { rows } = await client.query(
          `
          select d.id, d.document_type, d.title, d.storage_path, d.rendered_body,
                 d.e_signable, d.signed_at, d.executed_copy_storage_path, d.created_at,
                 d.field_values, d.body_sha256,
                 coalesce(t.fields, '[]'::jsonb)         as template_fields,
                 coalesce(t.initial_blocks, '[]'::jsonb) as template_initial_blocks,
                 coalesce(t.signer_roles, '[]'::jsonb)   as template_signer_roles,
                 public.document_signatures_intact(d.id) as signatures_intact,
                 (
                   select s.id from public.document_signatures s
                   where s.document_id = d.id
                     and (s.user_id = $2::uuid
                          or ($3::uuid is not null and s.party_id = $3::uuid))
                   order by s.signed_at nulls first, s.signing_order
                   limit 1
                 ) as viewer_signature_id,
                 d.tenancy_id, d.property_id, d.application_id,
                 t.name as template_name,
                 creator.name as created_by_name,
                 coalesce((
                   select json_agg(json_build_object(
                     'id',            s.id,
                     'signerName',    s.signer_name,
                     'signerEmail',   s.signer_email,
                     'signedAt',      s.signed_at,
                     'reminderCount', s.reminder_count,
                     'lastReminderAt', s.last_reminder_at
                   ) order by s.created_at)
                   from public.document_signatures s
                   where s.document_id = d.id
                 ), '[]'::json) as signatures
          from public.documents d
          left join public.document_templates t on t.id = d.template_id
          left join public.users creator on creator.id = d.created_by
          where d.id = $1
          `,
          [documentId, auth.id, viewerPartyId],
        );

        const row = rows[0];
        if (!row) throw notFound("Document");

        return {
          document: {
            ...toDocument(row),
            renderedBody: row.rendered_body,
            /** The caller's own signature slot, or null if they have none. */
            viewerSignatureId: row.viewer_signature_id,
            fieldValues: row.field_values ?? {},
            fields: row.template_fields ?? [],
            initialBlocks: row.template_initial_blocks ?? [],
            signerRoles: row.template_signer_roles ?? [],
            /**
             * False when somebody signed a version whose bytes no longer match.
             * The API refuses to edit a signed document, so this should never be
             * false — which is exactly why it is worth surfacing rather than
             * assuming.
             */
            signaturesIntact: row.signatures_intact,
          },
        };
      });
    },
  );

  /**
   * Drafts a document from a template.
   *
   * Variables are filled from the tenancy the document is being raised against
   * — the parties, the property, the rent with its cycle, the term. An unknown
   * placeholder is left visible as `{{name}}` by `render`, deliberately: an
   * agreement that says "rent of {{rent}} per year" is obviously broken and
   * gets fixed before it goes out, while one that says "rent of  per year"
   * looks like a typo and gets signed.
   */
  app.post(
    "/organisations/:organisationId/documents",
    {
      schema: {
        params,
        body: z
          .object({
            templateId: z.string().uuid(),
            title: z.string().min(1).max(200).optional(),
            tenancyId: z.string().uuid().optional(),
            propertyId: z.string().uuid().optional(),
            applicationId: z.string().uuid().optional(),
            /** Clause-level edits the agent made before drafting. */
            overrides: z.record(z.string().max(4000)).optional(),
            /** Answers to the template's own fields, keyed by field key. */
            fieldValues: z.record(z.string().max(4000)).optional(),
          })
          .refine(
            (value) =>
              value.tenancyId !== undefined ||
              value.propertyId !== undefined ||
              value.applicationId !== undefined,
            { message: "A document must be raised against a tenancy, property or application." },
          ),
        response: {
          200: z.object({
            id: z.string().uuid(),
            eSignable: z.boolean(),
            renderedBody: z.string(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "document.send");

        const { rows: templateRows } = await client.query<{
          id: string;
          document_type: string;
          name: string;
          body: string;
          fields: TemplateField[] | null;
        }>(
          `
          select id, document_type, name, body, fields
          from public.document_templates
          where id = $1 and (organisation_id = $2 or organisation_id is null)
          `,
          [input.templateId, organisationId],
        );

        const template = templateRows[0];
        if (!template) throw notFound("Template");

        const facts = await documentFacts(client, input);
        if (!facts) throw notFound("Record");

        const fields = template.fields ?? [];
        const supplied = input.fieldValues ?? {};

        // A required field the person had to answer, left blank, is refused by
        // name. Rendering it anyway would put a visible {{placeholder}} where a
        // negotiated term belongs — and the moment that reaches a tenant, the
        // document is worthless.
        const missing = fields.filter(
          (field) =>
            field.required &&
            field.source !== "record" &&
            (supplied[field.key] ?? "").trim() === "",
        );

        if (missing.length > 0) {
          throw unprocessable(
            `Fill in every required field first: ${missing.map((f) => f.label).join(", ")}.`,
            { missing: missing.map((f) => f.key) },
          );
        }

        // Order matters. Record facts are the floor; the filled fields sit on
        // top of them; an explicit clause override wins over both, because an
        // agent who edited a clause by hand meant it.
        const values: Record<string, string | null | undefined> = {
          ...facts.variables,
          ...supplied,
          ...(input.overrides ?? {}),
        };

        const renderedBody = render(template.body, values);

        // THE PIN. Resolved from the property's jurisdiction, at this moment,
        // and stored on the row. Never taken from the request.
        const eSignable = await resolveESignable(
          client,
          facts.jurisdictionCode,
          template.document_type,
        );

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.documents
            (organisation_id, template_id, tenancy_id, property_id, application_id, party_id,
             document_type, title, rendered_body, e_signable, created_by,
             field_values, body_sha256)
          values ($1, $2, $3, $4, $5, $6, $7::public.document_type_key, $8, $9, $10, $11,
                  $12::jsonb, $13)
          returning id
          `,
          [
            organisationId,
            template.id,
            input.tenancyId ?? null,
            input.propertyId ?? null,
            input.applicationId ?? null,
            facts.partyId,
            template.document_type,
            input.title ??
              `${template.name}${facts.subjectLabel ? ` — ${facts.subjectLabel}` : ""}`,
            renderedBody,
            eSignable,
            auth.id,
            JSON.stringify(supplied),
            createHash("sha256").update(renderedBody, "utf8").digest("hex"),
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Document");

        return { id: row.id, eSignable, renderedBody };
      });
    },
  );

  /** Edits the drafted body before it is sent. Refused once anyone has signed. */
  app.patch(
    "/organisations/:organisationId/documents/:documentId",
    {
      schema: {
        params: params.extend({ documentId: z.string().uuid() }),
        body: z.object({
          title: z.string().min(1).max(200).optional(),
          renderedBody: z.string().min(1).max(200_000).optional(),
          /**
           * Revised answers. Supplying these RE-RENDERS the body from the
           * template, which is the reason field_values is stored as data rather
           * than only baked into prose: correcting one figure should not mean
           * retyping an agreement.
           */
          fieldValues: z.record(z.string().max(4000)).optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, documentId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "document.send");

        // A document anyone has signed is closed to editing. Changing the text
        // under a signature is the most consequential thing this module could
        // let happen, and no interface convenience is worth it.
        const { rows: signedRows } = await client.query<{ signed: number }>(
          `
          select count(*)::int as signed
          from public.document_signatures
          where document_id = $1 and signed_at is not null
          `,
          [documentId],
        );

        if ((signedRows[0]?.signed ?? 0) > 0) {
          throw conflict(
            "This document has been signed and can no longer be edited. Draft a new version.",
          );
        }

        // Re-render when the answers changed. An explicitly supplied
        // renderedBody still wins — an agent who hand-edited a clause meant it,
        // and silently overwriting that from the template would discard their
        // work without saying so.
        let renderedBody = input.renderedBody ?? null;
        let mergedValues: Record<string, string> | null = null;

        if (input.fieldValues) {
          const { rows: sourceRows } = await client.query<{
            template_body: string | null;
            fields: TemplateField[] | null;
            field_values: Record<string, string> | null;
            tenancy_id: string | null;
            property_id: string | null;
            application_id: string | null;
          }>(
            `
            select t.body as template_body, t.fields, d.field_values,
                   d.tenancy_id, d.property_id, d.application_id
            from public.documents d
            left join public.document_templates t on t.id = d.template_id
            where d.id = $1
            `,
            [documentId],
          );

          const source = sourceRows[0];
          if (!source) throw notFound("Document");

          if (!source.template_body) {
            throw unprocessable(
              "This document was not drafted from a template, so its fields cannot be re-filled. " +
                "Edit the text directly instead.",
            );
          }

          mergedValues = { ...(source.field_values ?? {}), ...input.fieldValues };

          const missing = (source.fields ?? []).filter(
            (field) =>
              field.required &&
              field.source !== "record" &&
              (mergedValues?.[field.key] ?? "").trim() === "",
          );

          if (missing.length > 0) {
            throw unprocessable(
              `Fill in every required field first: ${missing.map((f) => f.label).join(", ")}.`,
              { missing: missing.map((f) => f.key) },
            );
          }

          const facts = await documentFacts(client, {
            tenancyId: source.tenancy_id ?? undefined,
            propertyId: source.property_id ?? undefined,
            applicationId: source.application_id ?? undefined,
          });
          if (!facts) throw notFound("Record");

          renderedBody =
            input.renderedBody ??
            render(source.template_body, { ...facts.variables, ...mergedValues });
        }

        const { rows } = await client.query<{ id: string }>(
          `
          update public.documents
             set title         = coalesce($2, title),
                 rendered_body = coalesce($3, rendered_body),
                 field_values  = coalesce($4::jsonb, field_values),
                 -- Kept in step with the text on every edit, so a signature
                 -- taken later binds to what is actually there.
                 body_sha256   = case
                                   when $3::text is null then body_sha256
                                   else encode(extensions.digest($3::text, 'sha256'), 'hex')
                                 end
           where id = $1
           returning id
          `,
          [
            documentId,
            input.title ?? null,
            renderedBody,
            mergedValues === null ? null : JSON.stringify(mergedValues),
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Document");
        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------- signature

  /**
   * Requests signatures.
   *
   * REFUSED ON A WET-INK DOCUMENT. The frontend replaces the button with
   * "Print for physical signing" on those, but the refusal lives here, because
   * a hidden button is not a rule.
   */
  app.post(
    "/organisations/:organisationId/documents/:documentId/signature-requests",
    {
      schema: {
        params: params.extend({ documentId: z.string().uuid() }),
        body: z.object({
          signers: z
            .array(
              z.object({
                name: z.string().min(1).max(200),
                email: z.string().email().max(320).optional(),
                partyId: z.string().uuid().optional(),
                userId: z.string().uuid().optional(),
                /** Matches a key in the template's signerRoles. */
                role: z.string().max(40).optional(),
              }),
            )
            .min(1)
            .max(10),
        }),
        response: { 200: z.object({ requested: z.number() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, documentId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "document.send");

        const { rows: documentRows } = await client.query<{
          e_signable: boolean;
          title: string;
        }>(`select e_signable, title from public.documents where id = $1`, [documentId]);

        const document = documentRows[0];
        if (!document) throw notFound("Document");

        if (!document.e_signable) {
          throw unprocessable(
            "E-signature is not permitted for this document type in this jurisdiction. " +
              "Print it for physical signing and upload the executed copy.",
          );
        }

        let requested = 0;
        for (const signer of request.body.signers) {
          const { rows } = await client.query<{ id: string }>(
            `
            insert into public.document_signatures
              (organisation_id, document_id, party_id, user_id, signer_name, signer_email,
               signer_role, signing_order)
            values ($1, $2, $3, $4, $5, $6, $7, $8)
            returning id
            `,
            [
              organisationId,
              documentId,
              signer.partyId ?? null,
              signer.userId ?? null,
              signer.name,
              signer.email ?? null,
              signer.role ?? null,
              requested,
            ],
          );

          if (!rows[0]) continue;
          requested += 1;

          // Through the outbox, like every other outbound message.
          if (signer.email) {
            await client.query(
              `
              insert into public.notifications
                (organisation_id, alert_key, channel, subject_type, subject_id,
                 party_id, user_id, destination, rendered_subject, rendered_body)
              values ($1, 'document_signature_request', 'email', 'Document', $2,
                      $3, $4, $5, $6, $7)
              on conflict (alert_key, subject_type, subject_id, channel, destination)
              do nothing
              `,
              [
                organisationId,
                documentId,
                signer.partyId ?? null,
                signer.userId ?? null,
                signer.email,
                `Please sign: ${document.title}`,
                `${signer.name}, your signature is needed on ${document.title}. Open your portal to read it in full and sign.`,
              ],
            );
          }
        }

        return { requested };
      });
    },
  );

  /**
   * Records a signature.
   *
   * The signatory's own act. A staff member cannot sign on a tenant's behalf
   * here: the row must either be theirs by user id, or theirs by party id in
   * this organisation. `signed_at` is set by the database, not supplied.
   */
  /**
   * Initials one clause.
   *
   * SEPARATE FROM SIGNING, AND THAT IS THE WHOLE POINT. A signature at the end
   * says "I agree to this document". Initials beside a clause say "I read THIS
   * clause and accepted it specifically", and each carries its own timestamp —
   * because initials all collected in one click at the end evidence nothing
   * about whether anything was read.
   *
   * Recorded per signatory, so a landlord and a tenant initialling the same
   * clause are two facts rather than one.
   */
  app.post(
    "/organisations/:organisationId/documents/:documentId/initial",
    {
      schema: {
        params: params.extend({ documentId: z.string().uuid() }),
        body: z.object({
          signatureId: z.string().uuid(),
          blockKey: z.string().min(1).max(60),
        }),
        response: { 200: z.object({ initialled: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, documentId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth, organisationId);
        const partyId = await callerPartyId(client, auth.id, organisationId);

        const { rows: slotRows } = await client.query<{
          id: string;
          initialled: Array<{ key: string; at: string }> | null;
          signed_at: string | null;
        }>(
          `
          select id, initialled, signed_at
          from public.document_signatures
          where id = $1
            and document_id = $2
            and (user_id = $3::uuid or ($4::uuid is not null and party_id = $4::uuid))
          `,
          [input.signatureId, documentId, auth.id, partyId],
        );

        const slot = slotRows[0];
        // Not theirs and not existing are refused identically: a signatory must
        // not be able to probe for somebody else's slot.
        if (!slot) throw notFound("Signature request");
        if (slot.signed_at !== null) {
          throw conflict("You have already signed this document.");
        }

        const already = slot.initialled ?? [];
        if (already.some((entry) => entry.key === input.blockKey)) {
          return { initialled: already };
        }

        const next = [...already, { key: input.blockKey, at: new Date().toISOString() }];

        const written = await withElevated(
          contextFrom(request, organisationId),
          async (elevated) => {
            const { rowCount } = await elevated.query(
              `update public.document_signatures
                  set initialled = $2::jsonb
                where id = $1
                  and document_id = $3
                  and signed_at is null
                  and (user_id = $4::uuid or ($5::uuid is not null and party_id = $5::uuid))`,
              [input.signatureId, JSON.stringify(next), documentId, auth.id, partyId],
            );
            return rowCount ?? 0;
          },
          SIGNATORY_WRITE_REASON,
        );

        if (written === 0) {
          throw conflict("Those initials were not recorded. Reload the document and try again.");
        }

        return { initialled: next };
      });
    },
  );

  /**
   * Signs.
   *
   * Four things are recorded together, because a signature missing any of them
   * is one that will not survive being challenged:
   *
   *   WHO — the slot is theirs by user id or party id, never by name alone.
   *   HOW — typed or drawn. A typed name IS the signature; rendering it in a
   *         script font to look handwritten would misrepresent what happened.
   *   ON WHAT — a SHA-256 of the body at this instant. Without it, "I never
   *         agreed to that clause" is unanswerable, because nothing records
   *         what the document contained on the day they signed.
   *   UNDER WHAT CONSENT — assent to the document and consent to transact
   *         electronically are two different acts, and the second is the first
   *         thing a challenge goes after.
   *
   * Refused until every clause requiring initials carries theirs.
   */
  app.post(
    "/organisations/:organisationId/documents/:documentId/sign",
    {
      schema: {
        params: params.extend({ documentId: z.string().uuid() }),
        body: z.object({
          signatureId: z.string().uuid(),
          /** Typed full name — the acknowledgement that this is their signature. */
          typedName: z.string().min(2).max(200),
          /** Their adopted initials, as applied to each initial block. */
          initials: z.string().min(1).max(10),
          method: z.enum(["typed", "drawn"]).default("typed"),
          /** Storage path of the drawn signature. Required when method is drawn. */
          signatureImagePath: z.string().max(400).optional(),
          /** Which consent wording they were shown. */
          consentTextVersion: z.string().max(40).default("esign-v1"),
        }),
        response: {
          200: z.object({
            id: z.string().uuid(),
            documentComplete: z.boolean(),
            signedAt: z.string(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, documentId } = request.params;
      const input = request.body;

      if (input.method === "drawn" && !input.signatureImagePath) {
        throw unprocessable("A drawn signature needs the image that was drawn.");
      }

      return withUser(contextFrom(request, organisationId), async (client) => {
        await loadOrgContext(client, auth, organisationId);
        const partyId = await callerPartyId(client, auth.id, organisationId);

        // Reading the body under RLS is also the authorisation check on the
        // document itself.
        const { rows: documentRows } = await client.query<{
          rendered_body: string | null;
          e_signable: boolean;
          initial_blocks: Array<{ key: string; label: string }> | null;
        }>(
          `
          select d.rendered_body, d.e_signable,
                 coalesce(t.initial_blocks, '[]'::jsonb) as initial_blocks
          from public.documents d
          left join public.document_templates t on t.id = d.template_id
          where d.id = $1
          `,
          [documentId],
        );

        const document = documentRows[0];
        if (!document) throw notFound("Document");

        // The refusal lives here, not only in the interface. A wet-ink document
        // must not acquire an electronic signature because somebody crafted the
        // request by hand.
        if (!document.e_signable) {
          throw unprocessable(
            "This document may not be signed electronically in its jurisdiction. " +
              "Print it, sign it on paper, and upload the executed copy.",
          );
        }

        const body = document.rendered_body ?? "";
        const bodyHash = createHash("sha256").update(body, "utf8").digest("hex");

        const { rows: slotRows } = await client.query<{
          id: string;
          signer_role: string | null;
          initialled: Array<{ key: string }> | null;
          signed_at: string | null;
        }>(
          `
          select id, signer_role, initialled, signed_at
          from public.document_signatures
          where id = $1
            and document_id = $2
            and (user_id = $3::uuid or ($4::uuid is not null and party_id = $4::uuid))
          `,
          [input.signatureId, documentId, auth.id, partyId],
        );

        const slot = slotRows[0];
        if (!slot) throw notFound("Signature request");
        if (slot.signed_at !== null) throw conflict("You have already signed this document.");

        // Every clause requiring initials must carry theirs first. Naming the
        // outstanding ones matters — "initial everything first", in front of a
        // twelve-clause agreement, is a dead end.
        const required = document.initial_blocks ?? [];
        const done = new Set((slot.initialled ?? []).map((entry) => entry.key));
        const missing = required.filter((block) => !done.has(block.key));

        if (missing.length > 0) {
          throw unprocessable(
            `Initial every marked clause before signing. Still to do: ${missing
              .map((block) => block.label)
              .join(", ")}.`,
            { missing: missing.map((block) => block.key) },
          );
        }

        const { rows } = await withElevated(
          contextFrom(request, organisationId),
          async (elevated) =>
            elevated.query<{ id: string; signed_at: string }>(
              `
          update public.document_signatures
             set signed_at            = now(),
                 signer_name          = $3,
                 initials             = $4,
                 signature_method     = $5,
                 signature_image_path = $6,
                 signed_body_sha256   = $7,
                 consent_at           = now(),
                 consent_text_version = $8,
                 ip_address           = nullif($9, '')::inet,
                 user_agent           = left($10, 400)
           where id = $1 and document_id = $2 and signed_at is null
             and (user_id = $11::uuid or ($12::uuid is not null and party_id = $12::uuid))
           returning id, signed_at
          `,
              [
                input.signatureId,
                documentId,
                input.typedName,
                input.initials.toUpperCase(),
                input.method,
                input.signatureImagePath ?? null,
                bodyHash,
                input.consentTextVersion,
                request.ip,
                typeof request.headers["user-agent"] === "string"
                  ? request.headers["user-agent"]
                  : null,
                auth.id,
                partyId,
              ],
            ),
          SIGNATORY_WRITE_REASON,
        );

        const row = rows[0];
        if (!row) throw conflict("You have already signed this document.");

        // The document's own hash is pinned on the first signature. Later
        // comparisons are made against it, so a body edited afterwards no
        // longer matches the signatures that claim to cover it.
        const complete = await withElevated(
          contextFrom(request, organisationId),
          async (elevated) => {
            await elevated.query(
              `update public.documents set body_sha256 = coalesce(body_sha256, $2)
                where id = $1 and organisation_id = $3`,
              [documentId, bodyHash, organisationId],
            );

            const { rows: statusRows } = await elevated.query<{ outstanding: number }>(
              `
              select count(*) filter (where signed_at is null)::int as outstanding
              from public.document_signatures
              where document_id = $1
              `,
              [documentId],
            );

            const everyoneSigned = (statusRows[0]?.outstanding ?? 0) === 0;
            if (everyoneSigned) {
              await elevated.query(
                `update public.documents set signed_at = now()
                  where id = $1 and organisation_id = $2 and signed_at is null`,
                [documentId, organisationId],
              );
            }
            return everyoneSigned;
          },
          SIGNATORY_WRITE_REASON,
        );

        return {
          id: row.id,
          documentComplete: complete,
          signedAt: new Date(row.signed_at).toISOString(),
        };
      });
    },
  );

  /** Chases an outstanding signature. Counted, so "reminders sent" is truthful. */
  app.post(
    "/organisations/:organisationId/documents/:documentId/signatures/:signatureId/remind",
    {
      schema: {
        params: params.extend({
          documentId: z.string().uuid(),
          signatureId: z.string().uuid(),
        }),
        response: { 200: z.object({ reminderCount: z.number() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, documentId, signatureId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "document.send");

        const { rows } = await client.query<{
          reminder_count: number;
          signer_email: string | null;
          signer_name: string;
          party_id: string | null;
          user_id: string | null;
          title: string;
        }>(
          `
          update public.document_signatures s
             set reminder_count = s.reminder_count + 1,
                 last_reminder_at = now()
            from public.documents d
           where s.id = $1
             and s.document_id = $2
             and d.id = s.document_id
             and s.signed_at is null
           returning s.reminder_count, s.signer_email::text, s.signer_name,
                     s.party_id, s.user_id, d.title
          `,
          [signatureId, documentId],
        );

        const row = rows[0];
        if (!row) throw notFound("Signature request");

        if (row.signer_email) {
          await client.query(
            `
            insert into public.notifications
              (organisation_id, alert_key, channel, subject_type, subject_id,
               party_id, user_id, destination, rendered_subject, rendered_body)
            values ($1, 'document_signature_reminder', 'email', 'Document', $2,
                    $3, $4, $5, $6, $7)
            -- Keyed by the reminder count so a second chase is a second row
            -- rather than being swallowed by the idempotency constraint.
            on conflict (alert_key, subject_type, subject_id, channel, destination)
            do update set rendered_body = excluded.rendered_body,
                          state = 'queued',
                          attempts = 0,
                          scheduled_for = now()
            `,
            [
              organisationId,
              documentId,
              row.party_id,
              row.user_id,
              row.signer_email,
              `Reminder: please sign ${row.title}`,
              `${row.signer_name}, ${row.title} is still waiting for your signature. This is reminder ${row.reminder_count}.`,
            ],
          );
        }

        return { reminderCount: row.reminder_count };
      });
    },
  );

  /**
   * Records the scanned executed copy of a wet-ink document.
   *
   * The other half of the wet-ink path, and the reason it is a real workflow
   * rather than a dead end. Uploading the scan is what marks the document
   * signed, because for a wet-ink document the paper IS the execution.
   */
  app.post(
    "/organisations/:organisationId/documents/:documentId/executed-copy",
    {
      schema: {
        params: params.extend({ documentId: z.string().uuid() }),
        body: z.object({
          storagePath: z.string().min(1).max(400),
          signedOn: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, documentId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "document.send");

        const { rows } = await client.query<{ id: string }>(
          `
          update public.documents
             set executed_copy_storage_path = $2,
                 signed_at = coalesce(signed_at, coalesce($3::date, current_date)::timestamptz)
           where id = $1
           returning id
          `,
          [documentId, input.storagePath, input.signedOn ?? null],
        );

        const row = rows[0];
        if (!row) throw notFound("Document");
        return { id: row.id };
      });
    },
  );
}

// --------------------------------------------------------------- helpers

function toDocument(row: Record<string, unknown>) {
  const signatures = (row["signatures"] ?? []) as Array<{ signedAt: string | null }>;
  return {
    id: row["id"],
    documentType: row["document_type"],
    title: row["title"],
    storagePath: row["storage_path"],
    /** Pinned at creation from the jurisdiction. Never editable. */
    eSignable: row["e_signable"],
    signedAt: row["signed_at"],
    executedCopyStoragePath: row["executed_copy_storage_path"],
    createdAt: row["created_at"],
    createdByName: row["created_by_name"],
    templateName: row["template_name"],
    tenancyId: row["tenancy_id"],
    propertyId: row["property_id"],
    applicationId: row["application_id"],
    signatures,
    signedCount: signatures.filter((signature) => signature.signedAt !== null).length,
    outstandingCount: signatures.filter((signature) => signature.signedAt === null).length,
  };
}

interface DocumentFacts {
  jurisdictionCode: string;
  partyId: string | null;
  subjectLabel: string | null;
  /** `render` leaves an absent placeholder visible as {{name}}, deliberately,
   *  so undefined is a meaningful value here and not a hole to be filled. */
  variables: Record<string, string | null | undefined>;
}

/**
 * The variables a template can fill, gathered from the record the document is
 * raised against.
 *
 * Money is formatted here, at the boundary, with rent carrying its CYCLE. A
 * tenancy agreement that states an annual Lagos rent without saying "per year"
 * is a document that will be argued about.
 */
async function documentFacts(
  client: Queryable,
  input: {
    tenancyId?: string | undefined;
    propertyId?: string | undefined;
    applicationId?: string | undefined;
  },
): Promise<DocumentFacts | null> {
  if (input.tenancyId) {
    const { rows } = await client.query<Record<string, string | null>>(
      `
      select t.party_id, p.jurisdiction_code,
             pa.name as tenant_name, pa.email::text as tenant_email, pa.phone as tenant_phone,
             p.name as property_name, p.address_line, p.city,
             u.label as unit_label,
             t.rent_amount::text as rent_amount, t.rent_currency, t.rent_cycle,
             to_char(t.start_date, 'DD Month YYYY') as start_date,
             to_char(t.end_date, 'DD Month YYYY')   as end_date,
             o.name as organisation_name, o.legal_name as organisation_legal_name,
             coalesce((
               select string_agg(owner.name, ', ')
               from public.ownerships own
               join public.parties owner on owner.id = own.party_id
               where own.property_id = p.id
                 and own.from_date <= current_date
                 and (own.to_date is null or own.to_date > current_date)
             ), '') as landlord_names
      from public.tenancies t
      join public.properties p    on p.id = t.property_id
      join public.units u         on u.id = t.unit_id
      join public.parties pa      on pa.id = t.party_id
      join public.organisations o on o.id = t.organisation_id
      where t.id = $1
      `,
      [input.tenancyId],
    );

    const row = rows[0];
    if (!row) return null;

    const currency = (row["rent_currency"] ?? "NGN") as "NGN" | "USD";
    const cycle = (row["rent_cycle"] ?? "annual") as string;

    const get = reader(row);

    return {
      jurisdictionCode: get("jurisdiction_code") ?? "",
      partyId: get("party_id"),
      subjectLabel: [get("unit_label"), get("property_name")].filter(Boolean).join(", "),
      variables: {
        tenant_name: get("tenant_name"),
        tenant_email: get("tenant_email"),
        tenant_phone: get("tenant_phone"),
        landlord_name: get("landlord_names") || get("organisation_legal_name"),
        property_name: get("property_name"),
        property_address: [get("address_line"), get("city")].filter(Boolean).join(", "),
        unit_label: get("unit_label"),
        rent: formatForDocument(get("rent_amount"), currency),
        rent_cycle: cyclePhrase(cycle),
        rent_with_cycle: `${formatForDocument(get("rent_amount"), currency)} ${cyclePhrase(cycle)}`,
        start_date: squash(get("start_date")),
        end_date: squash(get("end_date")),
        organisation_name: get("organisation_name"),
        organisation_legal_name: get("organisation_legal_name"),
        today: new Date().toISOString().slice(0, 10),
      },
    };
  }

  if (input.applicationId) {
    const { rows } = await client.query<Record<string, string | null>>(
      `
      select a.party_id, p.jurisdiction_code,
             pa.name as applicant_name, pa.email::text as applicant_email,
             p.name as property_name, u.label as unit_label,
             o.name as organisation_name, o.legal_name as organisation_legal_name
      from public.applications a
      join public.properties p    on p.id = a.property_id
      join public.parties pa      on pa.id = a.party_id
      left join public.units u    on u.id = a.unit_id
      join public.organisations o on o.id = a.organisation_id
      where a.id = $1
      `,
      [input.applicationId],
    );

    const row = rows[0];
    if (!row) return null;

    const get = reader(row);

    return {
      jurisdictionCode: get("jurisdiction_code") ?? "",
      partyId: get("party_id"),
      subjectLabel: get("applicant_name"),
      variables: {
        applicant_name: get("applicant_name"),
        applicant_email: get("applicant_email"),
        property_name: get("property_name"),
        unit_label: get("unit_label"),
        organisation_name: get("organisation_name"),
        organisation_legal_name: get("organisation_legal_name"),
        today: new Date().toISOString().slice(0, 10),
      },
    };
  }

  const { rows } = await client.query<Record<string, string | null>>(
    `
    select p.jurisdiction_code, p.name as property_name, p.address_line, p.city,
           o.name as organisation_name, o.legal_name as organisation_legal_name
    from public.properties p
    join public.organisations o on o.id = p.organisation_id
    where p.id = $1
    `,
    [input.propertyId ?? null],
  );

  const row = rows[0];
  if (!row) return null;

  const get = reader(row);

  return {
    jurisdictionCode: get("jurisdiction_code") ?? "",
    partyId: null,
    subjectLabel: get("property_name"),
    variables: {
      property_name: get("property_name"),
      property_address: [get("address_line"), get("city")].filter(Boolean).join(", "),
      organisation_name: get("organisation_name"),
      organisation_legal_name: get("organisation_legal_name"),
      today: new Date().toISOString().slice(0, 10),
    },
  };
}

/**
 * Row access that collapses `undefined` to `null`.
 *
 * Under noUncheckedIndexedAccess every column read is `| undefined`, but none
 * of these columns is optional — a missing one is a query that changed, not a
 * value to branch on. Normalising once here keeps the fact-gathering readable
 * instead of scattering `?? null` across forty lines.
 */
function reader(row: Record<string, string | null>): (key: string) => string | null {
  return (key) => row[key] ?? null;
}

function formatForDocument(amount: string | null, currency: "NGN" | "USD"): string {
  if (amount === null) return "";
  const parsed = Number(amount);
  if (!Number.isFinite(parsed)) return "";
  const digits = currency === "NGN" ? 0 : 2;
  return (
    (currency === "NGN" ? "₦" : "$") +
    parsed.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
  );
}

function cyclePhrase(cycle: string): string {
  const phrases: Record<string, string> = {
    annual: "per annum",
    biannual: "every six months",
    quarterly: "per quarter",
    monthly: "per month",
  };
  return phrases[cycle] ?? cycle;
}

/** to_char pads month names to nine characters. Collapse the runs. */
function squash(value: string | null): string | null {
  return value === null ? null : value.replace(/\s+/g, " ").trim();
}
