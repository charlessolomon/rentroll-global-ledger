import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import underPressure from "@fastify/under-pressure";
import { randomUUID } from "node:crypto";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";

import { env } from "./env.js";
import { authPlugin } from "./plugins/auth.js";
import { errorHandlerPlugin } from "./plugins/error-handler.js";
import { healthRoutes } from "./modules/health/routes.js";
import { sessionRoutes } from "./modules/session/routes.js";
import { organisationRoutes } from "./modules/organisations/routes.js";
import { referenceRoutes } from "./modules/reference/routes.js";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      // Nothing that could carry a credential or a regulated identifier is
      // allowed into the log stream. The NIN in particular is never persisted
      // anywhere, and that includes here.
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers.cookie",
          "req.headers['x-supabase-auth']",
          "res.headers['set-cookie']",
          "*.password",
          "*.token",
          "*.access_token",
          "*.refresh_token",
          "*.serviceRoleKey",
          "*.nin",
          "*.national_identity_number",
        ],
        censor: "[redacted]",
      },
      ...(env.isProduction
        ? {}
        : { transport: { target: "pino-pretty", options: { singleLine: true } } }),
    },

    // Trust the platform proxy so rate limiting and the audit trail see the
    // real client address rather than the load balancer's.
    trustProxy: true,

    // Prefer the caller's id when it supplies one, so a request can be traced
    // from the browser through the API into the audit trail.
    genReqId: (req) => {
      const supplied = req.headers["x-request-id"];
      if (typeof supplied === "string" && supplied.length > 0 && supplied.length <= 200) {
        return supplied;
      }
      return randomUUID();
    },
    requestIdHeader: "x-request-id",

    bodyLimit: 1_048_576, // 1 MiB. File content goes to Storage, never through here.
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // ------------------------------------------------------------- security

  await app.register(helmet, {
    // The API serves JSON to a separate origin; a restrictive CSP here does
    // nothing useful and confuses error pages.
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: "same-site" },
    hsts: env.isProduction ? { maxAge: 31_536_000, includeSubDomains: true } : false,
  });

  await app.register(cors, {
    origin(origin, callback) {
      // Same-origin and server-to-server calls arrive without an Origin.
      if (!origin) return callback(null, true);
      if (env.corsAllowedOrigins.includes(origin)) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["authorization", "content-type", "x-request-id"],
    exposedHeaders: ["x-request-id"],
    maxAge: 86_400,
  });

  await app.register(rateLimit, {
    global: true,
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_MS,
    // Authenticated callers are bucketed per user; anonymous ones per IP. An
    // office behind one NAT address would otherwise throttle itself.
    keyGenerator: (request) => request.auth?.id ?? request.ip,
    // NOTE: in-process counters. Running more than one instance on Render
    // multiplies the effective limit by the instance count; move to the Redis
    // store before scaling horizontally.
    addHeadersOnExceeding: { "x-ratelimit-remaining": true },
  });

  await app.register(underPressure, {
    maxEventLoopDelay: 1_000,
    maxHeapUsedBytes: 0,
    maxRssBytes: 0,
    retryAfter: 10,
    // Shed load rather than time out under it. Render's health check reads
    // /health/live, which stays cheap and never touches the database.
    exposeStatusRoute: false,
  });

  await app.register(errorHandlerPlugin);
  await app.register(authPlugin);

  // ------------------------------------------------------------- routes

  await app.register(healthRoutes, { prefix: "/health" });
  await app.register(sessionRoutes, { prefix: "/v1" });
  await app.register(organisationRoutes, { prefix: "/v1" });
  await app.register(referenceRoutes, { prefix: "/v1" });

  return app;
}
