import { describe, expect, it } from "vitest";
import { __testing, observabilityEnabled } from "../lib/observability.js";

const { scrub } = __testing;

/**
 * WHAT MAY LEAVE THE BUILDING
 *
 * Sentry is a log stream held by somebody else. app.ts already refuses to let
 * a credential or a regulated identifier into our own logs; the same rules
 * have to hold here, and more strictly, because these events leave our
 * infrastructure entirely.
 *
 * The NIN is the sharp case. lib/identity.ts is built around the promise that
 * the number is never stored, logged, returned or persisted anywhere, and that
 * promise cannot stop at the boundary of a vendor's SDK. If this suite ever
 * goes red, the fix is the scrubber, never the assertion.
 */

describe("event scrubbing", () => {
  it("removes an authorization header", () => {
    expect(scrub({ authorization: "Bearer abc.def.ghi" })).toEqual({
      authorization: "[redacted]",
    });
  });

  it("removes cookies in either casing", () => {
    expect(scrub({ Cookie: "sb=1", "set-cookie": "sb=2" })).toEqual({
      Cookie: "[redacted]",
      "set-cookie": "[redacted]",
    });
  });

  it.each([
    "nin",
    "national_identity_number",
    "password",
    "access_token",
    "refresh_token",
    "serviceRoleKey",
    "api_key",
  ])("removes %s", (key) => {
    expect(scrub({ [key]: "sensitive" })).toEqual({ [key]: "[redacted]" });
  });

  it("removes a NIN nested inside an application payload", () => {
    // The shape a verification request would actually take.
    const event = {
      extra: {
        application: {
          applicant: { name: "Chika Umeh", nin: "12345678901" },
          consent: { version: "2026-08-01" },
        },
      },
    };

    const scrubbed = scrub(event) as typeof event;
    expect(scrubbed.extra.application.applicant.nin).toBe("[redacted]");
    // Everything around it survives — the point is a usable report, not an empty one.
    expect(scrubbed.extra.application.applicant.name).toBe("Chika Umeh");
    expect(scrubbed.extra.application.consent.version).toBe("2026-08-01");
  });

  it("scrubs inside arrays", () => {
    const scrubbed = scrub([{ nin: "12345678901" }, { name: "safe" }]) as Array<
      Record<string, unknown>
    >;
    expect(scrubbed[0]?.["nin"]).toBe("[redacted]");
    expect(scrubbed[1]?.["name"]).toBe("safe");
  });

  it("matches a sensitive name wherever it appears in the key", () => {
    // tenantPassword, supabaseServiceRoleKey, applicantNin — all real shapes.
    const scrubbed = scrub({
      tenantPassword: "x",
      supabaseServiceRoleKey: "y",
      applicantNin: "z",
    }) as Record<string, unknown>;

    expect(Object.values(scrubbed)).toEqual(["[redacted]", "[redacted]", "[redacted]"]);
  });

  it("leaves ordinary diagnostic fields alone", () => {
    const event = {
      requestId: "abc-123",
      organisationId: "d0000000-0000-4000-8000-00000000000a",
      route: "/v1/organisations/:organisationId/charges",
      statusCode: 500,
    };
    expect(scrub(event)).toEqual(event);
  });

  it("passes primitives through untouched", () => {
    expect(scrub("plain")).toBe("plain");
    expect(scrub(42)).toBe(42);
    expect(scrub(null)).toBe(null);
  });

  it("stops recursing rather than hanging on a cycle", () => {
    const cyclic: Record<string, unknown> = { name: "root" };
    cyclic["self"] = cyclic;

    // The depth cap is what makes this terminate; the assertion is simply that
    // it does.
    expect(() => scrub(cyclic)).not.toThrow();
  });
});

describe("initialisation", () => {
  it("stays off when no DSN is configured", () => {
    // Development and CI must be unaffected, and a missing DSN must never be
    // the reason the service fails to start.
    expect(observabilityEnabled()).toBe(false);
  });
});
