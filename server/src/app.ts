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
import { portfolioRoutes } from "./modules/portfolio/routes.js";
import { portfolioWriteRoutes } from "./modules/portfolio/write-routes.js";
import { tenancyRoutes, tenancyWriteRoutes } from "./modules/tenancies/routes.js";
import { moneyRoutes } from "./modules/money/routes.js";
import { operationsRoutes } from "./modules/operations/routes.js";
import { operationsWriteRoutes } from "./modules/operations/write-routes.js";
import { mediaRoutes } from "./modules/media/routes.js";
import { portalRoutes } from "./modules/portal/routes.js";
import { ownerRoutes } from "./modules/owner/routes.js";
import { settingsRoutes } from "./modules/settings/routes.js";
import { complianceRoutes } from "./modules/compliance/routes.js";
import { publicRoutes } from "./modules/public/routes.js";
import { aiRoutes } from "./modules/ai/routes.js";
import { messageRoutes } from "./modules/messages/routes.js";
import { documentRoutes } from "./modules/documents/routes.js";
import { inspectionRoutes } from "./modules/inspections/routes.js";
import { notificationRoutes } from "./modules/notifications/routes.js";
import { accountingRoutes } from "./modules/accounting/routes.js";
import { importRoutes } from "./modules/import/routes.js";
import { privacyRoutes } from "./modules/privacy/routes.js";
import { paymentRoutes, paymentWebhookRoutes } from "./modules/payments/routes.js";
import { salesRoutes } from "./modules/sales/routes.js";
import { intakeRoutes } from "./modules/intake/routes.js";
import { platformRoutes } from "./modules/platform/routes.js";
import { screeningRoutes, screeningWebhookRoutes } from "./modules/screening/routes.js";
import { datesToIso } from "./lib/serialise-dates.js";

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

      // In development, accept ANY loopback port.
      //
      // Vite moves to the next free port when its preferred one is taken, so a
      // hardcoded list silently breaks the moment a stale dev server is still
      // running: the preflight is refused, falls through to the router, and
      // returns 404 — which surfaces in the browser as "could not reach the
      // server" while the API is perfectly healthy.
      //
      // Deliberately development only. In production the allowlist is exact,
      // and a wildcard there is rejected at boot by env.ts.
      if (!env.isProduction) {
        try {
          const { hostname, protocol } = new URL(origin);
          const isLoopback =
            hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
          if (isLoopback && (protocol === "http:" || protocol === "https:")) {
            return callback(null, true);
          }
        } catch {
          // Unparseable Origin header: treat as untrusted.
        }
      }

      return callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["authorization", "content-type", "x-request-id"],
    exposedHeaders: ["x-request-id"],
    maxAge: 86_400,
  });

  // Registered BEFORE the rate limiter, and that order is load-bearing — see
  // the keyGenerator below.
  await app.register(authPlugin);

  await app.register(rateLimit, {
    global: true,
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_MS,
    /**
     * Authenticated callers are bucketed per user; anonymous ones per IP. An
     * office behind one NAT address would otherwise throttle itself.
     *
     * THIS HAS TO RESOLVE THE CALLER ITSELF. Reading `request.auth` here does
     * not work and silently did nothing: the limiter picks its key in
     * `onRequest`, while every route establishes identity by calling
     * `requireAuth` inside its own handler, which runs later. So `request.auth`
     * was always undefined, the per-user branch was dead code, and every signed
     * in user in a Lagos office shared one 300/minute bucket — the exact
     * self-throttling the comment claimed to prevent. It measured as shared:
     * a second user's first request continued the first user's count.
     *
     * `optionalAuth` verifies the token locally (no network, ~1ms) and memoises
     * the result on the request, so the `requireAuth` in the handler reuses it
     * rather than verifying twice. An absent or unverifiable token falls back to
     * the IP, which is the correct bucket for a caller with no identity.
     */
    keyGenerator: async (request) => {
      const user = await app.optionalAuth(request).catch(() => null);
      return user?.id ?? request.ip;
    },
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

  app.addHook("preSerialization", async (_request, _reply, payload) => datesToIso(payload));

  // ------------------------------------------------------------- routes

  await app.register(healthRoutes, { prefix: "/health" });
  await app.register(sessionRoutes, { prefix: "/v1" });
  await app.register(organisationRoutes, { prefix: "/v1" });
  await app.register(referenceRoutes, { prefix: "/v1" });
  await app.register(portfolioRoutes, { prefix: "/v1" });
  await app.register(portfolioWriteRoutes, { prefix: "/v1" });
  await app.register(tenancyRoutes, { prefix: "/v1" });
  await app.register(tenancyWriteRoutes, { prefix: "/v1" });
  await app.register(moneyRoutes, { prefix: "/v1" });
  await app.register(operationsRoutes, { prefix: "/v1" });
  await app.register(operationsWriteRoutes, { prefix: "/v1" });
  await app.register(mediaRoutes, { prefix: "/v1" });
  await app.register(portalRoutes, { prefix: "/v1" });
  await app.register(ownerRoutes, { prefix: "/v1" });
  await app.register(settingsRoutes, { prefix: "/v1" });
  await app.register(complianceRoutes, { prefix: "/v1" });
  await app.register(publicRoutes, { prefix: "/v1" });
  await app.register(aiRoutes, { prefix: "/v1" });
  await app.register(messageRoutes, { prefix: "/v1" });
  await app.register(documentRoutes, { prefix: "/v1" });
  await app.register(inspectionRoutes, { prefix: "/v1" });
  await app.register(notificationRoutes, { prefix: "/v1" });
  await app.register(accountingRoutes, { prefix: "/v1" });
  await app.register(importRoutes, { prefix: "/v1" });
  await app.register(privacyRoutes, { prefix: "/v1" });
  await app.register(paymentRoutes, { prefix: "/v1" });
  await app.register(salesRoutes, { prefix: "/v1" });
  await app.register(intakeRoutes, { prefix: "/v1" });
  await app.register(platformRoutes, { prefix: "/v1" });
  await app.register(screeningRoutes, { prefix: "/v1" });

  // Registered WITHOUT the /v1 prefix and as its own plugin: it overrides the
  // JSON parser to keep the raw body for signature verification, and that
  // override must not leak into any other route.
  await app.register(paymentWebhookRoutes);
  await app.register(screeningWebhookRoutes);

  return app;
}
