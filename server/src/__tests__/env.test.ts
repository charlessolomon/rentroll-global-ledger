import { describe, expect, it } from "vitest";
import { loadEnv } from "../env.js";

/**
 * CONFIGURATION GUARDS
 *
 * env.ts is the only thing standing between a deployment and a class of
 * failures that are invisible once running: a forgeable token secret, a pooler
 * that leaks one caller's identity into another's query, and — the one this
 * suite was extended for — a production service whose notification provider
 * reports delivery and sends nothing.
 *
 * Every rule here is a refusal to boot. Testing them means asserting that
 * loadEnv THROWS, because a rule that has quietly stopped firing looks exactly
 * like a rule that was never needed.
 */

/** A configuration that is valid in development and asserts nothing about it. */
const base: NodeJS.ProcessEnv = {
  DATABASE_URL: "postgresql://user:pw@aws-1-eu-west-2.pooler.supabase.com:5432/postgres",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "an-anon-key-long-enough-to-pass",
  SUPABASE_SERVICE_ROLE_KEY: "a-service-role-key-long-enough",
};

const email = {
  RESEND_API_KEY: "re_abcdefghijklmnop",
  NOTIFICATION_EMAIL_FROM: "Ashgrove Estates <rent@ashgroveestates.ng>",
};

/** Production needs the email transport for every case except the one testing it. */
const production = { ...base, ...email, NODE_ENV: "production" };

describe("notification transports", () => {
  it("refuses a production boot with no email transport", () => {
    // The mock reports delivery without sending. In production that makes the
    // notification record untrue, which is worse than an outage.
    expect(() => loadEnv({ ...base, NODE_ENV: "production" })).toThrow(/RESEND_API_KEY/);
  });

  it("accepts a production boot once email is configured", () => {
    expect(() => loadEnv(production)).not.toThrow();
  });

  it("allows development to run on the mock", () => {
    expect(() => loadEnv(base)).not.toThrow();
  });

  it("refuses an API key with no sender", () => {
    expect(() => loadEnv({ ...base, RESEND_API_KEY: "re_abcdefghijklmnop" })).toThrow(
      /no sender address/,
    );
  });

  it("refuses a sender with no transport behind it", () => {
    expect(() => loadEnv({ ...base, NOTIFICATION_EMAIL_FROM: "Rent <rent@example.ng>" })).toThrow(
      /no transport to send through/,
    );
  });

  it("accepts SMTP as the production email transport", () => {
    // Gmail with an app password is a valid choice; it simply gives up
    // delivery evidence, which is a product trade-off and not a config error.
    expect(() =>
      loadEnv({
        ...base,
        NODE_ENV: "production",
        SMTP_HOST: "smtp.gmail.com",
        SMTP_USER: "rent@ashgroveestates.ng",
        SMTP_PASSWORD: "abcd efgh ijkl mnop",
        NOTIFICATION_EMAIL_FROM: "Ashgrove <rent@ashgroveestates.ng>",
      }),
    ).not.toThrow();
  });

  it.each([
    ["SMTP_HOST", { SMTP_USER: "u@example.com", SMTP_PASSWORD: "app-password-x" }],
    ["SMTP_USER", { SMTP_HOST: "smtp.gmail.com", SMTP_PASSWORD: "app-password-x" }],
    ["SMTP_PASSWORD", { SMTP_HOST: "smtp.gmail.com", SMTP_USER: "u@example.com" }],
  ])("refuses an SMTP configuration missing %s", (_missing, partial) => {
    expect(() =>
      loadEnv({ ...base, ...partial, NOTIFICATION_EMAIL_FROM: "Rent <rent@example.ng>" }),
    ).toThrow(/must be set together/);
  });

  it("still refuses production when SMTP is only half configured", () => {
    // The dangerous case: enough set to look configured, not enough to send.
    expect(() =>
      loadEnv({ ...base, NODE_ENV: "production", SMTP_HOST: "smtp.gmail.com" }),
    ).toThrow();
  });

  it("refuses a Twilio account id with no auth token", () => {
    expect(() => loadEnv({ ...base, TWILIO_ACCOUNT_SID: "ACdeadbeef" })).toThrow(
      /must be set together/,
    );
  });

  it("refuses Twilio credentials with no sender to send from", () => {
    expect(() =>
      loadEnv({
        ...base,
        TWILIO_ACCOUNT_SID: "ACdeadbeef",
        TWILIO_AUTH_TOKEN: "a-twilio-auth-token-long-enough",
      }),
    ).toThrow(/no sender/);
  });

  it("accepts Twilio configured for WhatsApp only", () => {
    // Nigeria runs on WhatsApp and has no use for an SMS sender.
    expect(() =>
      loadEnv({
        ...base,
        TWILIO_ACCOUNT_SID: "ACdeadbeef",
        TWILIO_AUTH_TOKEN: "a-twilio-auth-token-long-enough",
        TWILIO_WHATSAPP_FROM: "+2348000000000",
      }),
    ).not.toThrow();
  });
});

describe("the rules that predate this suite", () => {
  it("refuses a forgeable HS256 secret in production", () => {
    expect(() =>
      loadEnv({ ...production, SUPABASE_JWT_SECRET: "a-shared-secret-long-enough-xx" }),
    ).toThrow(/SUPABASE_JWT_SECRET/);
  });

  it("refuses the transaction pooler in production", () => {
    expect(() =>
      loadEnv({
        ...production,
        DATABASE_URL: "postgresql://user:pw@aws-1-eu-west-2.pooler.supabase.com:6543/postgres",
      }),
    ).toThrow(/transaction pooler/);
  });

  it("refuses a wildcard CORS origin in production", () => {
    expect(() => loadEnv({ ...production, CORS_ALLOWED_ORIGINS: "*" })).toThrow(/wildcard/);
  });

  it("refuses a loopback database in production", () => {
    expect(() =>
      loadEnv({ ...production, DATABASE_URL: "postgresql://user:pw@127.0.0.1:5432/postgres" }),
    ).toThrow(/loopback/);
  });
});

describe("screening and income provider configuration", () => {
  const plaid = { PLAID_CLIENT_ID: "client-id-value", PLAID_SECRET: "plaid-secret-value" };
  const checkr = {
    CHECKR_API_KEY: "checkr-api-key-value",
    CHECKR_WEBHOOK_SECRET: "checkr-webhook-secret",
  };

  it("refuses a Plaid client id with no secret", () => {
    expect(() => loadEnv({ ...base, PLAID_CLIENT_ID: "client-id-value" })).toThrow(/PLAID_SECRET/);
  });

  it("refuses a Plaid secret with no client id", () => {
    expect(() => loadEnv({ ...base, PLAID_SECRET: "plaid-secret-value" })).toThrow(
      /PLAID_CLIENT_ID/,
    );
  });

  it("accepts the pair", () => {
    expect(loadEnv({ ...base, ...plaid }).PLAID_ENVIRONMENT).toBe("sandbox");
  });

  it("refuses Checkr with no webhook secret, because an unsigned result is forgeable", () => {
    expect(() => loadEnv({ ...base, CHECKR_API_KEY: "checkr-api-key-value" })).toThrow(
      /CHECKR_WEBHOOK_SECRET/,
    );
  });

  it("defaults Checkr to employment purpose only", () => {
    expect(loadEnv({ ...base, ...checkr }).CHECKR_TENANT_SCREENING_APPROVED).toBe(false);
  });

  it("allows tenant screening only when explicitly declared", () => {
    const config = loadEnv({ ...base, ...checkr, CHECKR_TENANT_SCREENING_APPROVED: "true" });
    expect(config.CHECKR_TENANT_SCREENING_APPROVED).toBe(true);
  });

  it("refuses the tenant-screening declaration with no Checkr account", () => {
    expect(() => loadEnv({ ...base, CHECKR_TENANT_SCREENING_APPROVED: "true" })).toThrow(
      /CHECKR_API_KEY/,
    );
  });

  it("refuses RentPrep with no base url, because its endpoint is partner-specific", () => {
    expect(() => loadEnv({ ...base, RENTPREP_API_KEY: "rentprep-api-key" })).toThrow(
      /RENTPREP_BASE_URL/,
    );
  });

  it("refuses a production boot pointed at a provider sandbox", () => {
    expect(() => loadEnv({ ...production, ...plaid })).toThrow(/PLAID_ENVIRONMENT/);
    expect(() => loadEnv({ ...production, ...checkr })).toThrow(/CHECKR_ENVIRONMENT/);
  });

  it("accepts production when both are pointed at production", () => {
    const config = loadEnv({
      ...production,
      ...plaid,
      ...checkr,
      PLAID_ENVIRONMENT: "production",
      CHECKR_ENVIRONMENT: "production",
    });
    expect(config.plaidBaseUrl).toBe("https://production.plaid.com");
    expect(config.checkrBaseUrl).toBe("https://api.checkr.com/v1");
  });

  it("points at the sandboxes by default", () => {
    const config = loadEnv({ ...base, ...plaid, ...checkr });
    expect(config.plaidBaseUrl).toBe("https://sandbox.plaid.com");
    expect(config.checkrBaseUrl).toBe("https://api.checkr-staging.com/v1");
  });
});
