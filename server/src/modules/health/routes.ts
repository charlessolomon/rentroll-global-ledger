import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { pool } from "../../lib/db.js";

/**
 * Two probes, because they answer different questions and must not be
 * conflated.
 *
 *   /health/live   Is this process running? Touches nothing. Render restarts
 *                  the instance when this fails, so it must never depend on
 *                  the database — a brief Supabase blip would otherwise cause
 *                  a restart storm that makes the outage worse.
 *
 *   /health/ready  Should this instance receive traffic? Checks the database.
 *                  Failing here sheds load without killing the process.
 */
export async function healthRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/live",
    {
      config: { rateLimit: false },
      schema: {
        response: {
          200: z.object({ status: z.literal("ok"), uptimeSeconds: z.number() }),
        },
      },
    },
    async () => ({ status: "ok" as const, uptimeSeconds: Math.floor(process.uptime()) }),
  );

  app.get(
    "/ready",
    {
      config: { rateLimit: false },
      schema: {
        response: {
          200: z.object({
            status: z.literal("ok"),
            database: z.object({ reachable: z.literal(true), latencyMs: z.number() }),
          }),
          503: z.object({
            status: z.literal("degraded"),
            database: z.object({ reachable: z.literal(false) }),
          }),
        },
      },
    },
    async (request, reply) => {
      const startedAt = performance.now();
      try {
        const client = await pool.connect();
        try {
          await client.query("select 1");
        } finally {
          client.release();
        }
        return {
          status: "ok" as const,
          database: {
            reachable: true as const,
            latencyMs: Math.round(performance.now() - startedAt),
          },
        };
      } catch (error) {
        request.log.error({ err: error }, "readiness probe failed");
        return reply
          .status(503)
          .send({ status: "degraded" as const, database: { reachable: false as const } });
      }
    },
  );
}
