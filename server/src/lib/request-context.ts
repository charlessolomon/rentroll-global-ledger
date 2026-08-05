import type { FastifyRequest } from "fastify";
import type { RequestContext } from "./db.js";

/**
 * Builds the database request context from an HTTP request.
 *
 * The organisation is taken from the validated route parameter, never from a
 * header or the request body. A caller must not be able to influence which
 * organisation the transaction pins itself to by any route other than the URL
 * the router already matched.
 */
export function contextFrom(
  request: FastifyRequest,
  organisationId?: string | null,
): RequestContext {
  return {
    userId: request.auth?.id ?? null,
    organisationId: organisationId ?? null,
    requestId: request.id,
    ipAddress: request.ip,
    userAgent: typeof request.headers["user-agent"] === "string"
      ? request.headers["user-agent"]
      : undefined,
  };
}
