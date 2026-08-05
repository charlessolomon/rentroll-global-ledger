import fp from "fastify-plugin";
import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, decodeProtectedHeader } from "jose";
import type { JWTPayload } from "jose";
import { z } from "zod";
import { env } from "../env.js";
import { unauthenticated } from "../lib/errors.js";

/**
 * AUTHENTICATION
 *
 * Tokens are verified locally, in process. The obvious alternative —
 * `supabase.auth.getUser(token)` — is a network round trip to the auth server
 * on every single request, which turns a per-request 1ms check into a 50ms one
 * and makes the API unavailable whenever GoTrue is.
 *
 * Both Supabase signing schemes are supported. Newer projects sign
 * asymmetrically and publish a JWKS; older ones use a shared HS256 secret. The
 * algorithm in the token header decides which path verifies it, and a token is
 * rejected outright if the corresponding key material is not configured —
 * never falling through to "unverified but well-formed".
 */

const claimsSchema = z.object({
  sub: z.string().uuid("Token subject is not a user id."),
  email: z.string().email().optional(),
  phone: z.string().optional(),
  role: z.string().optional(),
  session_id: z.string().optional(),
  /** Assurance level. 'aal2' means a second factor was used. */
  aal: z.string().optional(),
  exp: z.number(),
  iat: z.number().optional(),
});

export interface AuthenticatedUser {
  id: string;
  email: string | undefined;
  phone: string | undefined;
  sessionId: string | undefined;
  assuranceLevel: string | undefined;
  expiresAt: number;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Present once `requireAuth` has run. */
    auth?: AuthenticatedUser;
  }
  interface FastifyInstance {
    requireAuth: (request: import("fastify").FastifyRequest) => Promise<AuthenticatedUser>;
    optionalAuth: (
      request: import("fastify").FastifyRequest,
    ) => Promise<AuthenticatedUser | null>;
  }
}

const remoteJwks = createRemoteJWKSet(env.jwksUri, {
  cooldownDuration: 30_000,
  cacheMaxAge: 600_000,
});

const symmetricKey = env.SUPABASE_JWT_SECRET
  ? new TextEncoder().encode(env.SUPABASE_JWT_SECRET)
  : null;

function bearerFrom(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, ...rest] = header.split(" ");
  if (!scheme || scheme.toLowerCase() !== "bearer") return null;
  const token = rest.join(" ").trim();
  return token.length > 0 ? token : null;
}

async function verify(token: string): Promise<JWTPayload> {
  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(token);
  } catch {
    throw unauthenticated("Malformed token.");
  }

  const options = {
    issuer: env.jwtIssuer,
    // Supabase issues user tokens with aud 'authenticated'. Anything else —
    // a service key, an anon key — is not a person and must not authenticate.
    audience: "authenticated",
    clockTolerance: 5,
  } as const;

  if (header.alg === "HS256") {
    if (!symmetricKey) {
      throw unauthenticated("Token signed with an algorithm this service is not configured for.");
    }
    const { payload } = await jwtVerify(token, symmetricKey, {
      ...options,
      algorithms: ["HS256"],
    });
    return payload;
  }

  const { payload } = await jwtVerify(token, remoteJwks, {
    ...options,
    algorithms: ["RS256", "ES256", "EdDSA"],
  });
  return payload;
}

export const authPlugin = fp(
  async (fastify) => {
    fastify.decorate("optionalAuth", async function optionalAuth(request) {
      if (request.auth) return request.auth;

      const token = bearerFrom(request.headers.authorization);
      if (!token) return null;

      let payload: JWTPayload;
      try {
        payload = await verify(token);
      } catch (error) {
        // Log the reason, tell the caller nothing beyond "not authenticated".
        request.log.debug({ err: error }, "token verification failed");
        return null;
      }

      const parsed = claimsSchema.safeParse(payload);
      if (!parsed.success) {
        request.log.warn({ issues: parsed.error.issues }, "token verified but claims unusable");
        return null;
      }

      const user: AuthenticatedUser = {
        id: parsed.data.sub,
        email: parsed.data.email,
        phone: parsed.data.phone,
        sessionId: parsed.data.session_id,
        assuranceLevel: parsed.data.aal,
        expiresAt: parsed.data.exp,
      };

      request.auth = user;
      return user;
    });

    fastify.decorate("requireAuth", async function requireAuth(request) {
      const user = await fastify.optionalAuth(request);
      if (!user) throw unauthenticated();
      return user;
    });
  },
  { name: "rentroll-auth" },
);

/** Exported for tests, which build a JWKS in memory rather than reaching out. */
export const __testing = { createLocalJWKSet, verify };
