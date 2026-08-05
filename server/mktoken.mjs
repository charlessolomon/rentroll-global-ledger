/**
 * Mints an HS256 bearer token for local smoke tests.
 *
 *   node mktoken.mjs <user-uuid>
 *
 * This ONLY works against a local `supabase start` stack, which still signs
 * symmetrically. The hosted project signs ES256 and publishes a JWKS, so a
 * token from here will be rejected there — as it should be.
 *
 * The secret is read from the environment and is never written down in this
 * file. A literal here would be a token-forging key sitting in the repo: anyone
 * with a checkout could mint a token for any user id against any deployment
 * that had the same secret configured.
 */
import { SignJWT } from "jose";

const secretValue = process.env.SUPABASE_JWT_SECRET;
const supabaseUrl = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const sub = process.argv[2];

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to run with NODE_ENV=production.");
  process.exit(1);
}

if (!secretValue) {
  console.error(
    "SUPABASE_JWT_SECRET is not set. Run `supabase start` and use the JWT secret it prints:\n" +
      "  SUPABASE_JWT_SECRET=... node mktoken.mjs <user-uuid>",
  );
  process.exit(1);
}

if (!sub) {
  console.error("Usage: node mktoken.mjs <user-uuid>");
  process.exit(1);
}

if (new URL(supabaseUrl).hostname.replace(/^\[|\]$/g, "") !== "127.0.0.1") {
  console.error(`Refusing to sign a token for a non-local SUPABASE_URL (${supabaseUrl}).`);
  process.exit(1);
}

const secret = new TextEncoder().encode(secretValue);

console.log(
  await new SignJWT({ role: "authenticated", email: "t@example.com" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setIssuer(`${supabaseUrl.replace(/\/$/, "")}/auth/v1`)
    .setAudience("authenticated")
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(secret),
);
