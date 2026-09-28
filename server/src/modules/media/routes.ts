import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission, type Permission } from "../../lib/access.js";
import { forbidden } from "../../lib/errors.js";
import { createUploadUrl, signPaths, type MediaKind } from "../../lib/storage.js";

/**
 * Uploads and signed reads.
 *
 * The browser never holds a storage credential. It asks here for a short-lived
 * signed URL, PUTs the file straight to storage, and hands the resulting path
 * back to whichever endpoint owns the record — the work order close-out, the
 * payment proof, the property gallery.
 *
 * WHICH PERMISSION GATES AN UPLOAD DEPENDS ON WHAT IT IS FOR. A caretaker with
 * `workorder.close` and no money permissions may attach close-out photographs
 * and nothing else; attaching proof to a payment needs `payment.record`. The
 * map below is the whole of that policy, kept in one place so a new upload kind
 * cannot quietly default to "anyone signed in".
 */

const params = z.object({ organisationId: z.string().uuid() });

const TENANT_UPLOAD_KINDS: ReadonlySet<MediaKind> = new Set<MediaKind>([
  "work-order",
  "inspection",
]);

const KIND_PERMISSION: Record<MediaKind, Permission> = {
  property: "property.edit",
  unit: "unit.edit",
  "work-order": "workorder.close",
  "payment-proof": "payment.record",
  document: "document.send",
  organisation: "org.settings",
  inspection: "inspection.record",
};

export async function mediaRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.post(
    "/organisations/:organisationId/uploads",
    {
      schema: {
        params,
        body: z.object({
          kind: z.enum([
            "property",
            "unit",
            "work-order",
            "payment-proof",
            "document",
            "organisation",
            "inspection",
          ]),
          contentType: z.string().max(120),
        }),
        response: {
          200: z.object({
            path: z.string(),
            uploadUrl: z.string(),
            token: z.string(),
            expiresIn: z.number().int(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { kind, contentType } = request.body;

      // The membership check runs as the caller so RLS confirms they are
      // actually in this organisation, before the service role is used at all.
      await readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        if (TENANT_UPLOAD_KINDS.has(kind) && context.roleKey === "tenant") {
          requirePermission(context, "tenancy.view");
          const { rows } = await client.query(
            "select 1 from public.tenancies where status in ('active', 'expiring', 'pending_signature') limit 1",
          );
          if (rows.length === 0) {
            throw forbidden("Only a tenant with a current home can upload here.");
          }
          return;
        }
        requirePermission(context, KIND_PERMISSION[kind]);
      });

      // The key is built from the organisation id checked above, never from
      // anything the caller sent.
      return createUploadUrl(organisationId, kind, contentType);
    },
  );

  /**
   * Exchange stored paths for signed URLs.
   *
   * Batched because a gallery is a dozen objects and a round trip each would
   * make the page crawl. Paths outside the caller's organisation are dropped
   * rather than refused: the response simply omits them, which is the same
   * "absent, not hidden" shape the rest of the API uses for scope.
   */
  app.post(
    "/organisations/:organisationId/media/sign",
    {
      schema: {
        params,
        body: z.object({ paths: z.array(z.string().max(500)).max(64) }),
        response: { 200: z.object({ urls: z.record(z.string(), z.string()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      await readAsUser(contextFrom(request, organisationId), async (client) => {
        // Membership alone is enough to resolve a URL: the caller still had to
        // obtain the path from an endpoint that applied scope.
        await loadOrgContext(client, auth, organisationId);
      });

      const urls = await signPaths(organisationId, request.body.paths);
      return { urls };
    },
  );
}
