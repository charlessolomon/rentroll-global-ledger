/**
 * Validates a configuration AS IF NODE_ENV=production, without deploying.
 *
 *   node --env-file=.env scripts/check-production-env.mjs
 *   node --env-file=.env scripts/check-production-env.mjs --origin https://rostoncapital.com
 *
 * WHY. Half a dozen rules in env.ts apply only in production: an email
 * transport becomes mandatory, DATABASE_SSL_CA becomes mandatory, a wildcard
 * CORS origin and a symmetric JWT secret are rejected outright, and the
 * transaction pooler is refused. A development .env passes locally and fails at
 * boot on Render — where the feedback loop is a failed deploy rather than a
 * line of output.
 *
 * This runs the REAL schema from env.ts against your values with NODE_ENV
 * forced to production, so what you see here is exactly what the service will
 * decide. It never connects to anything and never prints a secret's value.
 */
import { loadEnv } from "../dist/env.js";

const args = process.argv.slice(2);
const originFlag = args.indexOf("--origin");
const origin = originFlag !== -1 ? args[originFlag + 1] : null;

const candidate = {
  ...process.env,
  NODE_ENV: "production",
  ...(origin ? { CORS_ALLOWED_ORIGINS: origin } : {}),
};

// Values that are meaningful only on the deployed host. Reported separately
// below rather than validated, because their local value is expected to differ.
const HOST_SPECIFIC = [
  ["CORS_ALLOWED_ORIGINS", "the frontend's exact origin(s)"],
  ["PAYMENT_RETURN_URL", "where a payer comes back to after paying"],
  ["REQUIRE_MFA_FOR_SENSITIVE_ACTIONS", "defaults to ON in production"],
];

const REDACT = /KEY|SECRET|PASSWORD|TOKEN|DSN|DATABASE_URL/i;
const show = (name, value) => {
  if (value === undefined) return "(unset)";
  if (REDACT.test(name)) return `set, ${String(value).length} chars`;
  return value;
};

console.log(`\nChecking your configuration as production${origin ? `, origin ${origin}` : ""}\n`);

let env = null;
try {
  env = loadEnv(candidate);
  console.log("  PASS  the service would start with these values\n");
} catch (error) {
  console.log("  FAIL  the service would REFUSE TO START:\n");
  for (const line of String(error.message).split("\n").slice(1)) {
    if (line.trim()) console.log(`    ${line.trim()}`);
  }
  console.log();
}

console.log("Values that must differ on the deployed host");
console.log("-".repeat(62));
for (const [name, why] of HOST_SPECIFIC) {
  console.log(`  ${name.padEnd(36)} ${show(name, process.env[name])}`);
  console.log(`  ${"".padEnd(36)} ${why}`);
}

console.log("\nRequired in production, and easy to forget");
console.log("-".repeat(62));
for (const name of [
  "DATABASE_SSL_CA",
  "NOTIFICATION_EMAIL_FROM",
  "RESEND_API_KEY",
  "SMTP_HOST",
  "SECRETS_ENCRYPTION_KEY",
]) {
  const present = process.env[name] !== undefined && process.env[name] !== "";
  console.log(`  ${present ? "set    " : "UNSET  "} ${name}`);
}

console.log("\nMust NOT be set in production");
console.log("-".repeat(62));
for (const name of ["SUPABASE_JWT_SECRET"]) {
  const present = process.env[name] !== undefined && process.env[name] !== "";
  console.log(`  ${present ? "PRESENT — boot fails" : "absent — correct"}  ${name}`);
}

if (env) {
  console.log("\nResolved");
  console.log("-".repeat(62));
  console.log(`  step-up MFA required        ${env.REQUIRE_MFA_FOR_SENSITIVE_ACTIONS}`);
  console.log(`  CORS origins                ${env.corsAllowedOrigins.join(", ")}`);
  console.log(`  database pooler port        ${new URL(env.DATABASE_URL).port || "(default)"}`);
  console.log(
    `  identity provider           ${env.SMILE_API_KEY ? `Smile (${env.SMILE_ENVIRONMENT})` : "mock"}`,
  );
}

console.log();
