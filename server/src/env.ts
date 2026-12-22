import { z } from "zod";

/**
 * Configuration is validated once, at boot, and the process refuses to start if
 * anything is missing or malformed. A service that starts with a bad
 * DATABASE_URL and fails on the first request is harder to diagnose than one
 * that never starts.
 */

const csv = (value: string) =>
  value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

const schema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3001),
    HOST: z.string().default("0.0.0.0"),
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

    /**
     * Postgres connection string. Use the SESSION pooler, not the transaction
     * pooler: every request runs inside an explicit transaction that issues
     * SET LOCAL ROLE and SET LOCAL for the request context, and transaction
     * pooling can hand the same backend to another client mid-flight.
     */
    DATABASE_URL: z.string().url(),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DATABASE_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),

    /**
     * PEM of the database's CA certificate. Supabase's pooler presents a chain
     * Node's bundled roots do not verify, so without this the connection either
     * fails (production) or proceeds unverified (development). Get it from
     * Dashboard -> Project Settings -> Database -> SSL Configuration.
     */
    DATABASE_SSL_CA: z.string().min(40).optional(),

    SUPABASE_URL: z.string().url(),
    /** Publishable key. Safe to expose; RLS is what protects it. */
    SUPABASE_ANON_KEY: z.string().min(20),
    /**
     * Bypasses RLS entirely. Used only for Storage signing and Auth admin
     * calls — never for reading tenant rows, which always go through a
     * role-downgraded transaction so policies still apply.
     */
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),

    /**
     * Legacy HS256 signing secret. Newer projects sign with asymmetric keys
     * and are verified from the JWKS endpoint instead, so this is optional —
     * and, in production, forbidden outright. See the superRefine below.
     */
    SUPABASE_JWT_SECRET: z.string().min(20).optional(),
    SUPABASE_JWT_ISSUER: z.string().url().optional(),

    /**
     * NOTE: there is deliberately no ANTHROPIC_API_KEY here.
     *
     * This service never calls a model. Every AI feature goes through the `ai`
     * Supabase Edge Function, which holds the key in Supabase's secret store —
     * so this container can be compromised without the model credential going
     * with it, and there is exactly one place to rotate. See lib/ai-edge.ts.
     */

    /**
     * NOTIFICATION TRANSPORTS.
     *
     * All optional here and enforced by the superRefine below, because the
     * rule is conditional: development may run on the mock, production may
     * not. Every one of these is a credential, so none has a default.
     */
    RESEND_API_KEY: z.string().min(10).optional(),
    /** Must be a sender the transport is allowed to send as, e.g. "Ashgrove <rent@ashgroveestates.ng>". */
    NOTIFICATION_EMAIL_FROM: z.string().min(3).optional(),

    /**
     * SMTP, as an alternative to Resend. Gmail and Google Workspace need an
     * APP PASSWORD, not the account password, and app passwords require 2-step
     * verification to be enabled on the Google account first.
     *
     * Prefer Resend where there is a choice: SMTP cannot tell you whether a
     * message was delivered, only that a relay accepted it. See lib/notify.ts.
     */
    SMTP_HOST: z.string().min(3).optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
    SMTP_USER: z.string().min(3).optional(),
    SMTP_PASSWORD: z.string().min(8).optional(),

    TWILIO_ACCOUNT_SID: z.string().startsWith("AC").optional(),
    TWILIO_AUTH_TOKEN: z.string().min(20).optional(),
    /** E.164, e.g. +14155550100. */
    TWILIO_SMS_FROM: z.string().optional(),
    TWILIO_WHATSAPP_FROM: z.string().optional(),
    /**
     * The Content SID of a WhatsApp template Meta has approved. Without one,
     * business-initiated WhatsApp is refused outside a 24-hour session window.
     * See lib/notify.ts.
     */
    TWILIO_WHATSAPP_CONTENT_SID: z.string().startsWith("HX").optional(),

    /**
     * ERROR REPORTING. Optional everywhere: with no DSN the SDK is never
     * initialised and nothing is sent. Not required in production the way the
     * email transport is, because its absence degrades our visibility rather
     * than making a record untrue.
     */
    /**
     * SMILE IDENTITY — NIN verification against NIMC, for Nigerian applicants.
     *
     * Optional, and deliberately not forced in production: an agency letting
     * only in the USA has no NIMC to check against. Unconfigured falls back to
     * the mock, whose name is written onto every identity_verifications row, so
     * a mock check can never be mistaken for a real one when read back.
     */
    /**
     * Master key for secrets this service holds ON BEHALF OF an organisation —
     * currently their payment gateway credentials. Base64 of 32 random bytes:
     *
     *   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
     *
     * ROTATING IT ORPHANS EVERY STORED CREDENTIAL. They are re-entered, not
     * recovered, which is the correct behaviour but has to be planned for.
     */
    SECRETS_ENCRYPTION_KEY: z.string().min(40).optional(),

    /** Where a payer is returned after paying. The frontend's own origin. */
    PAYMENT_RETURN_URL: z.string().url().optional(),
    PUBLIC_API_URL: z.string().url().optional(),

    PLAID_CLIENT_ID: z.string().min(10).optional(),
    PLAID_SECRET: z.string().min(10).optional(),
    PLAID_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),

    CHECKR_API_KEY: z.string().min(10).optional(),
    CHECKR_WEBHOOK_SECRET: z.string().min(10).optional(),
    CHECKR_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
    CHECKR_TENANT_SCREENING_APPROVED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),

    RENTPREP_API_KEY: z.string().min(10).optional(),
    RENTPREP_BASE_URL: z.string().url().optional(),
    RENTPREP_WEBHOOK_SECRET: z.string().min(10).optional(),

    SMILE_PARTNER_ID: z.string().min(3).optional(),
    SMILE_API_KEY: z.string().min(20).optional(),
    /**
     * Sandbox until proven otherwise. Getting this backwards in the safe
     * direction costs a failed test; getting it backwards the other way means
     * billing real KYC calls against test data.
     */
    SMILE_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),

    /**
     * STEP-UP AUTHENTICATION for the four irreversible or privilege-granting
     * actions (see lib/access.ts). Defaults ON in production: a security
     * control that ships disabled is one that is never enabled.
     *
     * ENROL BEFORE YOU DEPLOY. With this on, anyone without a second factor is
     * refused those four actions — so enrol the admins first, or set this to
     * false for the first release and turn it on once enrolment is done. It is
     * a deliberate, visible switch rather than a silent default so that
     * decision is made rather than discovered.
     */
    REQUIRE_MFA_FOR_SENSITIVE_ACTIONS: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => (value === undefined ? undefined : value === "true")),

    SENTRY_DSN: z.string().url().optional(),
    SENTRY_ENVIRONMENT: z.string().optional(),
    /** Tracing is off by default; it is the expensive half and the least useful here. */
    SENTRY_TRACES_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(0),
    /** Set by Render. Ties an event to the commit that deployed it. */
    RENDER_GIT_COMMIT: z.string().optional(),

    CORS_ALLOWED_ORIGINS: z.string().default("http://localhost:3000,http://127.0.0.1:3000"),

    RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(300),
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).default(60_000),

    /** Anonymous public-application submissions, per IP. Deliberately tight. */
    PUBLIC_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
    PUBLIC_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1_000).default(60_000),

    /**
     * How long to let in-flight requests finish after SIGTERM before forcing
     * exit. Must stay below the host's own kill timeout — Render allows 30s —
     * or the platform kills the process mid-transaction and this never runs.
     */
    SHUTDOWN_GRACE_MS: z.coerce.number().int().min(1_000).max(120_000).default(20_000),
  })
  .transform((raw) => ({
    ...raw,
    isProduction: raw.NODE_ENV === "production",
    isTest: raw.NODE_ENV === "test",
    // Unset means "secure by default": on in production, off elsewhere so
    // local work and the test suite are not gated behind a second factor.
    REQUIRE_MFA_FOR_SENSITIVE_ACTIONS:
      raw.REQUIRE_MFA_FOR_SENSITIVE_ACTIONS ?? raw.NODE_ENV === "production",
    corsAllowedOrigins: csv(raw.CORS_ALLOWED_ORIGINS),
    jwtIssuer: raw.SUPABASE_JWT_ISSUER ?? `${raw.SUPABASE_URL.replace(/\/$/, "")}/auth/v1`,
    jwksUri: new URL(`${raw.SUPABASE_URL.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json`),
    smileBaseUrl:
      raw.SMILE_ENVIRONMENT === "production"
        ? "https://api.smileidentity.com/v1"
        : "https://testapi.smileidentity.com/v1",
    plaidBaseUrl:
      raw.PLAID_ENVIRONMENT === "production"
        ? "https://production.plaid.com"
        : "https://sandbox.plaid.com",
    checkrBaseUrl:
      raw.CHECKR_ENVIRONMENT === "production"
        ? "https://api.checkr.com/v1"
        : "https://api.checkr-staging.com/v1",
  }))
  .superRefine((config, ctx) => {
    if (Boolean(config.PLAID_CLIENT_ID) !== Boolean(config.PLAID_SECRET)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["PLAID_CLIENT_ID"],
        message: "PLAID_CLIENT_ID and PLAID_SECRET must be set together.",
      });
    }

    if (config.CHECKR_API_KEY && !config.CHECKR_WEBHOOK_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CHECKR_WEBHOOK_SECRET"],
        message:
          "CHECKR_WEBHOOK_SECRET is required with CHECKR_API_KEY. Checkr reports complete " +
          "asynchronously, and an unverified webhook is an open door to forged report results.",
      });
    }

    if (config.CHECKR_TENANT_SCREENING_APPROVED && !config.CHECKR_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CHECKR_TENANT_SCREENING_APPROVED"],
        message: "CHECKR_TENANT_SCREENING_APPROVED is set but CHECKR_API_KEY is not.",
      });
    }

    if (config.RENTPREP_API_KEY && !config.RENTPREP_BASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["RENTPREP_BASE_URL"],
        message:
          "RENTPREP_BASE_URL is required with RENTPREP_API_KEY. RentPrep's endpoint is " +
          "partner-specific and has no safe default.",
      });
    }

    if (
      config.isProduction &&
      config.PLAID_CLIENT_ID &&
      config.PLAID_ENVIRONMENT !== "production"
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["PLAID_ENVIRONMENT"],
        message: "Plaid is configured in production with PLAID_ENVIRONMENT=sandbox.",
      });
    }

    if (
      config.isProduction &&
      config.CHECKR_API_KEY &&
      config.CHECKR_ENVIRONMENT !== "production"
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CHECKR_ENVIRONMENT"],
        message: "Checkr is configured in production with CHECKR_ENVIRONMENT=sandbox.",
      });
    }

    if (config.isProduction && config.corsAllowedOrigins.includes("*")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["CORS_ALLOWED_ORIGINS"],
        message: "A wildcard CORS origin is not permitted in production.",
      });
    }
    if (config.isProduction && isLoopback(config.DATABASE_URL)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_URL"],
        message: "DATABASE_URL points at the loopback interface while NODE_ENV=production.",
      });
    }

    /**
     * A symmetric secret is a token-FORGING key, not merely a verifying one:
     * anyone holding it can mint a token for any user id, and auth.ts will
     * accept it because the alg in the header selects the HS256 branch. The
     * hosted project signs asymmetrically, so no deployment of this service
     * legitimately needs one — and the value most likely to be copied up from a
     * developer's .env is a well-known local placeholder. Refusing to boot is
     * the only failure mode here that is loud enough.
     */
    if (config.isProduction && config.SUPABASE_JWT_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SUPABASE_JWT_SECRET"],
        message:
          "SUPABASE_JWT_SECRET must not be set in production. Tokens are verified " +
          "from the project's JWKS endpoint; a shared secret here would let anyone " +
          "holding it forge a token for any user.",
      });
    }

    /**
     * A credential is useless without the sender it authorises, and a sender
     * is useless without the credential. Half-configured is a boot failure
     * rather than a channel that silently never works.
     */
    const hasSmtp = Boolean(config.SMTP_HOST && config.SMTP_USER && config.SMTP_PASSWORD);
    const hasResend = Boolean(config.RESEND_API_KEY);
    const hasEmailTransport = hasResend || hasSmtp;

    if (hasEmailTransport && !config.NOTIFICATION_EMAIL_FROM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["NOTIFICATION_EMAIL_FROM"],
        message:
          "An email transport is configured with no sender address. " +
          "Set NOTIFICATION_EMAIL_FROM to the address mail should come from.",
      });
    }

    if (config.NOTIFICATION_EMAIL_FROM && !hasEmailTransport) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["NOTIFICATION_EMAIL_FROM"],
        message:
          "A sender address is set with no transport to send through. " +
          "Configure either RESEND_API_KEY, or SMTP_HOST, SMTP_USER and SMTP_PASSWORD.",
      });
    }

    // A partial SMTP configuration is a channel that cannot send, and the
    // missing piece is always the one nobody notices until a reminder is due.
    const smtpPieces = [config.SMTP_HOST, config.SMTP_USER, config.SMTP_PASSWORD];
    if (smtpPieces.some(Boolean) && !smtpPieces.every(Boolean)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SMTP_HOST"],
        message:
          "SMTP_HOST, SMTP_USER and SMTP_PASSWORD must be set together. " +
          "For Gmail the password is an APP PASSWORD, which requires 2-step " +
          "verification on the Google account.",
      });
    }

    if (Boolean(config.SMILE_PARTNER_ID) !== Boolean(config.SMILE_API_KEY)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SMILE_API_KEY"],
        message:
          "SMILE_PARTNER_ID and SMILE_API_KEY must be set together. One " +
          "without the other silently falls back to the mock identity provider.",
      });
    }

    if (Boolean(config.TWILIO_ACCOUNT_SID) !== Boolean(config.TWILIO_AUTH_TOKEN)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TWILIO_AUTH_TOKEN"],
        message: "TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN must be set together.",
      });
    }

    if (config.TWILIO_ACCOUNT_SID && !config.TWILIO_SMS_FROM && !config.TWILIO_WHATSAPP_FROM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["TWILIO_SMS_FROM"],
        message:
          "Twilio is configured with no sender. Set TWILIO_SMS_FROM, " +
          "TWILIO_WHATSAPP_FROM, or both — otherwise no message can leave.",
      });
    }

    /**
     * PRODUCTION MAY NOT RUN ON THE MOCK.
     *
     * The mock reports every message as delivered and sends nothing. In
     * production that is the worst available outcome: the queue drains, the
     * record says the tenant was reminded, and the gap is only discovered when
     * someone is pursued for rent over a notice they never received. Email is
     * required because it is the one channel every jurisdiction here relies on;
     * SMS and WhatsApp remain optional per market.
     */
    if (config.isProduction && !hasEmailTransport) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["RESEND_API_KEY"],
        message:
          "No email transport is configured while NODE_ENV=production. The " +
          "mock provider reports delivery without sending anything, which " +
          "would make the notification record untrue. Configure either " +
          "RESEND_API_KEY, or SMTP_HOST/SMTP_USER/SMTP_PASSWORD, along with " +
          "NOTIFICATION_EMAIL_FROM.",
      });
    }

    if (config.isProduction && config.DATABASE_URL.includes(":6543")) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["DATABASE_URL"],
        message:
          "DATABASE_URL uses the transaction pooler (6543). This service issues " +
          "SET LOCAL ROLE per request and requires the session pooler (5432); " +
          "transaction pooling can hand the same backend to another client " +
          "mid-flight and leak one caller's identity into another's query.",
      });
    }
  });

/** Matches localhost, 127.0.0.0/8 and ::1 in a connection string's host position. */
function isLoopback(connectionString: string): boolean {
  try {
    const host = new URL(connectionString).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "::1" || /^127\./.test(host);
  } catch {
    return false;
  }
}

export type Env = z.infer<typeof schema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);

  if (!parsed.success) {
    // Print the field names and reasons, never the values — this output ends
    // up in deployment logs.
    const detail = parsed.error.issues
      .map((issue) => `  ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid configuration.\n${detail}`);
  }

  return parsed.data;
}

export const env = loadEnv();
