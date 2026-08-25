import fp from "fastify-plugin";
import { ZodError } from "zod";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import { AppError, internal } from "../lib/errors.js";
import { captureError } from "../lib/observability.js";
import { env } from "../env.js";

/**
 * One place where any thrown value becomes an HTTP response.
 *
 * The contract with clients is a single shape, always:
 *   { error: { code, message, requestId, fields? } }
 *
 * `fields` appears only for validation failures, where naming the offending
 * input is the whole point. Everything else — SQL state, constraint names,
 * stack traces — is logged and discarded. An error message is an output
 * channel, and a 500 that echoes a constraint name tells an attacker the
 * shape of the schema.
 */

interface ErrorBody {
  error: {
    code: string;
    message: string;
    requestId: string;
    fields?: Record<string, string[]>;
  };
}

function fieldsFromZod(error: ZodError): Record<string, string[]> {
  const fields: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join(".") : "_";
    (fields[key] ??= []).push(issue.message);
  }
  return fields;
}

export const errorHandlerPlugin = fp(
  async (fastify) => {
    // Rate-limited so that a scanner probing for routes cannot use 404s as a
    // free oracle. Built conditionally rather than passing `preHandler:
    // undefined`, which exactOptionalPropertyTypes correctly rejects — an
    // explicitly-undefined hook is not the same as an absent one.
    const notFoundOptions = fastify.rateLimit
      ? { preHandler: fastify.rateLimit({ max: 20, timeWindow: 10_000 }) }
      : {};

    fastify.setNotFoundHandler(notFoundOptions, (request, reply) => {
      void reply.status(404).send({
        error: {
          code: "not_found",
          message: `No route for ${request.method} ${request.url}.`,
          requestId: request.id,
        },
      } satisfies ErrorBody);
    });

    fastify.setErrorHandler((error, request, reply) => {
      // ---- validation, from the zod type provider on route schemas
      if (hasZodFastifySchemaValidationErrors(error)) {
        request.log.info({ err: error }, "request failed validation");
        return reply.status(400).send({
          error: {
            code: "bad_request",
            message: "The request did not validate.",
            requestId: request.id,
            fields: error.validation.reduce<Record<string, string[]>>((acc, issue) => {
              const key = issue.instancePath.replace(/^\//, "").replace(/\//g, ".") || "_";
              (acc[key] ??= []).push(issue.message ?? "Invalid value.");
              return acc;
            }, {}),
          },
        } satisfies ErrorBody);
      }

      // ---- zod thrown directly from a handler or service
      if (error instanceof ZodError) {
        request.log.info({ err: error }, "payload rejected");
        return reply.status(400).send({
          error: {
            code: "bad_request",
            message: "The request did not validate.",
            requestId: request.id,
            fields: fieldsFromZod(error),
          },
        } satisfies ErrorBody);
      }

      // ---- our taxonomy
      const appError = error instanceof AppError ? error : null;

      if (appError) {
        const level = appError.statusCode >= 500 ? "error" : "info";
        request.log[level](
          { err: appError, code: appError.code, detail: appError.detail },
          "request failed",
        );

        // 5xx only. A 403 or a 404 is the system working, and reporting those
        // buries the real defects under events nobody will read.
        if (appError.statusCode >= 500) {
          captureError(appError, {
            requestId: request.id,
            userId: request.auth?.id,
            method: request.method,
            route: request.routeOptions?.url ?? request.url,
          });
        }

        return reply.status(appError.statusCode).send({
          error: {
            code: appError.code,
            message: appError.expose ? appError.message : "Something went wrong.",
            requestId: request.id,
          },
        } satisfies ErrorBody);
      }

      // ---- rate limiting, raised by @fastify/rate-limit
      if ((error as { statusCode?: number }).statusCode === 429) {
        return reply.status(429).send({
          error: {
            code: "rate_limited",
            message: "Too many requests. Slow down.",
            requestId: request.id,
          },
        } satisfies ErrorBody);
      }

      // ---- body parse failures and other framework 4xx
      const statusCode = (error as { statusCode?: number }).statusCode;
      if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
        request.log.info({ err: error }, "client error");
        return reply.status(statusCode).send({
          error: {
            code: "bad_request",
            message: "The request could not be processed.",
            requestId: request.id,
          },
        } satisfies ErrorBody);
      }

      // ---- anything else is ours, and is a bug
      const wrapped = internal("Unhandled error.", error);
      request.log.error({ err: error }, "unhandled error");

      captureError(error, {
        requestId: request.id,
        userId: request.auth?.id,
        method: request.method,
        route: request.routeOptions?.url ?? request.url,
      });

      return reply.status(500).send({
        error: {
          code: wrapped.code,
          // Never the real message. In development the log is right there.
          message: env.isProduction ? "Something went wrong." : String(error),
          requestId: request.id,
        },
      } satisfies ErrorBody);
    });
  },
  { name: "rentroll-error-handler" },
);
