import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission, requireVisibility } from "../../lib/access.js";
import { conflict, notFound, unprocessable } from "../../lib/errors.js";

/**
 * INSPECTIONS.
 *
 * A photo checklist, built on a phone, room by room. Its real job is not the
 * routine visit — it is the MOVE-OUT, because a move-out inspection is the
 * evidence behind an itemised deposit deduction, and a deduction with no
 * photograph of the damage is a deduction that will be disputed and lost.
 *
 * Three consequences follow, and they are the whole design:
 *
 *   A COMPLETED INSPECTION IS CLOSED. Once completed_at is set, the checklist
 *   cannot be edited through this module. Evidence that can be revised after
 *   the fact, once the tenant has queried a charge, is not evidence.
 *
 *   A FAILED ITEM NEEDS A PHOTOGRAPH. An item marked not-ok with no photo is
 *   refused at completion. This is the one place the product is deliberately
 *   awkward, and it is awkward on purpose: the awkwardness is a minute on site
 *   and the alternative is an unwinnable argument three months later.
 *
 *   MOVE-IN AND MOVE-OUT OUTLIVE THE TENANCY. inspections.tenancy_id is
 *   ON DELETE SET NULL rather than cascade, so a closed tenancy does not take
 *   its own evidence with it.
 */

const params = z.object({ organisationId: z.string().uuid() });

const INSPECTION_KINDS = ["move_in", "move_out", "routine", "mid_term", "safety"] as const;

const checklistItem = z.object({
  key: z.string().min(1).max(60),
  label: z.string().min(1).max(200),
  /** null while the item has not been reached yet. */
  ok: z.boolean().nullable().default(null),
  photoPath: z.string().max(400).nullable().default(null),
  note: z.string().max(1000).nullable().default(null),
});

export type ChecklistItem = z.infer<typeof checklistItem>;

/**
 * The default checklist for each kind.
 *
 * Stored on the inspection row at creation rather than read from here at
 * display time, so that changing this list next year does not silently rewrite
 * what a completed inspection claims to have covered.
 */
const DEFAULT_CHECKLISTS: Record<(typeof INSPECTION_KINDS)[number], Array<[string, string]>> = {
  move_in: [
    ["entrance", "Entrance, front door and locks"],
    ["living", "Living area — walls, floor, ceiling"],
    ["kitchen", "Kitchen — units, worktop, sink"],
    ["appliances", "Appliances present and working"],
    ["bedrooms", "Bedrooms — walls, floor, wardrobes"],
    ["bathrooms", "Bathrooms — fittings, seals, drainage"],
    ["water", "Water supply, tank and pump"],
    ["power", "Power, sockets, lighting and meter reading"],
    ["generator", "Generator or inverter, where provided"],
    ["windows", "Windows, screens and burglar bars"],
    ["exterior", "Exterior, compound and drainage"],
    ["keys", "Keys handed over and counted"],
    ["meters", "Meter readings recorded"],
  ],
  move_out: [
    ["entrance", "Entrance, front door and locks"],
    ["living", "Living area — compare against move-in"],
    ["kitchen", "Kitchen — units, worktop, sink"],
    ["appliances", "Appliances present and working"],
    ["bedrooms", "Bedrooms — walls, floor, wardrobes"],
    ["bathrooms", "Bathrooms — fittings, seals, drainage"],
    ["cleaning", "Cleanliness against the move-in condition"],
    ["damage", "Damage beyond fair wear and tear"],
    ["water", "Water supply, tank and pump"],
    ["power", "Power, sockets, lighting and meter reading"],
    ["keys", "All keys returned and counted"],
    ["meters", "Final meter readings recorded"],
    ["belongings", "No belongings or rubbish left behind"],
  ],
  routine: [
    ["exterior", "Exterior and compound"],
    ["damp", "Signs of damp, leaks or mould"],
    ["water", "Water supply and storage"],
    ["power", "Power and lighting"],
    ["safety", "Smoke alarm and means of escape"],
    ["condition", "General condition and tenant concerns"],
  ],
  mid_term: [
    ["condition", "General condition"],
    ["damp", "Signs of damp, leaks or mould"],
    ["safety", "Smoke alarm and means of escape"],
    ["concerns", "Tenant concerns raised on the visit"],
  ],
  safety: [
    ["alarms", "Smoke and heat alarms tested"],
    ["escape", "Means of escape clear"],
    ["electrical", "Visible electrical condition"],
    ["gas", "Gas installation and ventilation, where applicable"],
    ["extinguisher", "Fire extinguisher present and in date"],
  ],
};

export async function inspectionRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  /** The catalogue, so the phone can offer a kind and know what it will cover. */
  app.get(
    "/reference/inspection-checklists",
    {
      schema: { response: { 200: z.object({ checklists: z.array(z.any()) }) } },
    },
    async () => ({
      checklists: INSPECTION_KINDS.map((kind) => ({
        kind,
        label: KIND_LABEL[kind],
        items: (DEFAULT_CHECKLISTS[kind] ?? []).map(([key, label]) => ({ key, label })),
      })),
    }),
  );

  app.get(
    "/organisations/:organisationId/inspections",
    {
      schema: {
        params,
        querystring: z.object({
          propertyId: z.string().uuid().optional(),
          tenancyId: z.string().uuid().optional(),
          unitId: z.string().uuid().optional(),
          status: z.enum(["open", "completed", "all"]).default("all"),
        }),
        response: { 200: z.object({ inspections: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const query = request.query;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requireVisibility(context, "inspection.record");

        const { rows } = await client.query(
          `
          select i.id, i.kind, i.scheduled_for, i.completed_at, i.note,
                 i.property_id, i.unit_id, i.tenancy_id, i.checklist,
                 p.name as property_name, u.label as unit_label,
                 usr.name as inspector_name,
                 jsonb_array_length(i.checklist) as item_count,
                 (select count(*) from jsonb_array_elements(i.checklist) item
                   where item->>'ok' is not null)::int as answered_count,
                 (select count(*) from jsonb_array_elements(i.checklist) item
                   where item->>'ok' = 'false')::int as failed_count
          from public.inspections i
          join public.properties p on p.id = i.property_id
          left join public.units u on u.id = i.unit_id
          left join public.users usr on usr.id = i.inspector_user_id
          where ($1::uuid is null or i.property_id = $1)
            and ($2::uuid is null or i.tenancy_id = $2)
            and ($3::uuid is null or i.unit_id = $3)
            and ($4::text = 'all'
                 or ($4 = 'open' and i.completed_at is null)
                 or ($4 = 'completed' and i.completed_at is not null))
          order by coalesce(i.completed_at, i.scheduled_for::timestamptz, i.created_at) desc
          limit 200
          `,
          [query.propertyId ?? null, query.tenancyId ?? null, query.unitId ?? null, query.status],
        );

        return { inspections: rows.map(toInspection) };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/inspections/:inspectionId",
    {
      schema: {
        params: params.extend({ inspectionId: z.string().uuid() }),
        response: { 200: z.object({ inspection: z.any() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, inspectionId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requireVisibility(context, "inspection.record");

        const { rows } = await client.query(
          `
          select i.id, i.kind, i.scheduled_for, i.completed_at, i.note,
                 i.property_id, i.unit_id, i.tenancy_id, i.checklist,
                 p.name as property_name, u.label as unit_label,
                 usr.name as inspector_name,
                 pa.name as tenant_name,
                 jsonb_array_length(i.checklist) as item_count,
                 (select count(*) from jsonb_array_elements(i.checklist) item
                   where item->>'ok' is not null)::int as answered_count,
                 (select count(*) from jsonb_array_elements(i.checklist) item
                   where item->>'ok' = 'false')::int as failed_count
          from public.inspections i
          join public.properties p on p.id = i.property_id
          left join public.units u on u.id = i.unit_id
          left join public.tenancies t on t.id = i.tenancy_id
          left join public.parties pa on pa.id = t.party_id
          left join public.users usr on usr.id = i.inspector_user_id
          where i.id = $1
          `,
          [inspectionId],
        );

        const row = rows[0];
        if (!row) throw notFound("Inspection");

        return { inspection: { ...toInspection(row), tenantName: row.tenant_name } };
      });
    },
  );

  /**
   * Starts an inspection.
   *
   * The checklist is COPIED onto the row at this moment. A move-out inspection
   * completed last year must keep showing the questions that were actually
   * asked, not the ones the catalogue happens to contain today.
   */
  app.post(
    "/organisations/:organisationId/inspections",
    {
      schema: {
        params,
        body: z.object({
          kind: z.enum(INSPECTION_KINDS),
          propertyId: z.string().uuid(),
          unitId: z.string().uuid().optional(),
          tenancyId: z.string().uuid().optional(),
          scheduledFor: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          /** Overrides the default catalogue where an organisation has its own. */
          checklist: z.array(checklistItem).max(80).optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "inspection.record");

        const checklist: ChecklistItem[] =
          input.checklist ??
          (DEFAULT_CHECKLISTS[input.kind] ?? []).map(([key, label]) => ({
            key,
            label,
            ok: null,
            photoPath: null,
            note: null,
          }));

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.inspections
            (organisation_id, property_id, unit_id, tenancy_id, kind,
             scheduled_for, inspector_user_id, checklist)
          values ($1, $2, $3, $4, $5, $6::date, $7, $8::jsonb)
          returning id
          `,
          [
            organisationId,
            input.propertyId,
            input.unitId ?? null,
            input.tenancyId ?? null,
            input.kind,
            input.scheduledFor ?? null,
            auth.id,
            JSON.stringify(checklist),
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Inspection");
        return { id: row.id };
      });
    },
  );

  /**
   * Records progress: one item, or the whole checklist, plus the note.
   *
   * Saving item by item is the point. This is filled in on a phone, in a
   * stairwell, on a connection that drops — an inspection that only persists
   * when the whole form is submitted is an inspection that gets abandoned
   * halfway and re-done.
   */
  app.patch(
    "/organisations/:organisationId/inspections/:inspectionId",
    {
      schema: {
        params: params.extend({ inspectionId: z.string().uuid() }),
        body: z.object({
          note: z.string().max(4000).optional(),
          scheduledFor: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional(),
          /** One item, matched by key. */
          item: checklistItem.partial({ label: true }).optional(),
          /** Or the whole list at once, when the phone comes back online. */
          checklist: z.array(checklistItem).max(80).optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid(), checklist: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, inspectionId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "inspection.record");

        const { rows: currentRows } = await client.query<{
          checklist: ChecklistItem[];
          completed_at: string | null;
        }>(`select checklist, completed_at from public.inspections where id = $1`, [inspectionId]);

        const current = currentRows[0];
        if (!current) throw notFound("Inspection");

        if (current.completed_at !== null) {
          throw conflict(
            "This inspection is complete and its checklist can no longer be changed. " +
              "Record a new inspection instead.",
          );
        }

        let checklist = current.checklist ?? [];

        if (input.checklist) {
          checklist = input.checklist;
        } else if (input.item) {
          const patch = input.item;
          let matched = false;
          checklist = checklist.map((entry) => {
            if (entry.key !== patch.key) return entry;
            matched = true;
            return {
              ...entry,
              ...(patch.ok !== undefined ? { ok: patch.ok } : {}),
              ...(patch.photoPath !== undefined ? { photoPath: patch.photoPath } : {}),
              ...(patch.note !== undefined ? { note: patch.note } : {}),
              ...(patch.label !== undefined ? { label: patch.label } : {}),
            };
          });

          // An unknown key is appended rather than dropped, so a field worker
          // can add "the thing nobody thought of" from the phone.
          if (!matched) {
            checklist = [
              ...checklist,
              {
                key: patch.key,
                label: patch.label ?? patch.key,
                ok: patch.ok ?? null,
                photoPath: patch.photoPath ?? null,
                note: patch.note ?? null,
              },
            ];
          }
        }

        const { rows } = await client.query<{ id: string; checklist: ChecklistItem[] }>(
          `
          update public.inspections
             set checklist = $2::jsonb,
                 note = coalesce($3, note),
                 scheduled_for = coalesce($4::date, scheduled_for)
           where id = $1
           returning id, checklist
          `,
          [inspectionId, JSON.stringify(checklist), input.note ?? null, input.scheduledFor ?? null],
        );

        const row = rows[0];
        if (!row) throw notFound("Inspection");
        return { id: row.id, checklist: row.checklist };
      });
    },
  );

  /**
   * Completes the inspection.
   *
   * Refuses on an unanswered item, and refuses on a failed item with no
   * photograph. Both refusals name the items, because "cannot complete" with no
   * indication of what is missing is how a field worker ends up guessing.
   */
  app.post(
    "/organisations/:organisationId/inspections/:inspectionId/complete",
    {
      schema: {
        params: params.extend({ inspectionId: z.string().uuid() }),
        body: z.object({ note: z.string().max(4000).optional() }),
        response: { 200: z.object({ id: z.string().uuid(), completedAt: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, inspectionId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth.id, organisationId);
        requirePermission(context, "inspection.record");

        const { rows: currentRows } = await client.query<{
          checklist: ChecklistItem[];
          completed_at: string | null;
        }>(`select checklist, completed_at from public.inspections where id = $1`, [inspectionId]);

        const current = currentRows[0];
        if (!current) throw notFound("Inspection");
        if (current.completed_at !== null) throw conflict("This inspection is already complete.");

        const checklist = current.checklist ?? [];

        const unanswered = checklist.filter((item) => item.ok === null || item.ok === undefined);
        if (unanswered.length > 0) {
          throw unprocessable(
            `${unanswered.length} item${unanswered.length === 1 ? " is" : "s are"} not answered yet: ${unanswered
              .map((item) => item.label)
              .join(", ")}.`,
          );
        }

        const undocumented = checklist.filter((item) => item.ok === false && !item.photoPath);
        if (undocumented.length > 0) {
          throw unprocessable(
            `Photograph the problem before completing. Missing a photo: ${undocumented
              .map((item) => item.label)
              .join(", ")}.`,
          );
        }

        const { rows } = await client.query<{ id: string; completed_at: string }>(
          `
          update public.inspections
             set completed_at = now(),
                 note = coalesce($2, note),
                 inspector_user_id = coalesce(inspector_user_id, $3)
           where id = $1 and completed_at is null
           returning id, completed_at
          `,
          [inspectionId, request.body.note ?? null, auth.id],
        );

        const row = rows[0];
        if (!row) throw conflict("This inspection is already complete.");
        return { id: row.id, completedAt: row.completed_at };
      });
    },
  );
}

// --------------------------------------------------------------- helpers

const KIND_LABEL: Record<(typeof INSPECTION_KINDS)[number], string> = {
  move_in: "Move in",
  move_out: "Move out",
  routine: "Routine",
  mid_term: "Mid term",
  safety: "Safety check",
};

function toInspection(row: Record<string, unknown>) {
  const kind = row["kind"] as (typeof INSPECTION_KINDS)[number];
  return {
    id: row["id"],
    kind,
    kindLabel: KIND_LABEL[kind] ?? kind,
    scheduledFor: row["scheduled_for"],
    completedAt: row["completed_at"],
    note: row["note"],
    propertyId: row["property_id"],
    propertyName: row["property_name"],
    unitId: row["unit_id"],
    unitLabel: row["unit_label"],
    tenancyId: row["tenancy_id"],
    inspectorName: row["inspector_name"],
    checklist: row["checklist"] ?? [],
    itemCount: row["item_count"] ?? 0,
    answeredCount: row["answered_count"] ?? 0,
    /** Items marked not-ok. On a move-out these are the deduction evidence. */
    failedCount: row["failed_count"] ?? 0,
  };
}
