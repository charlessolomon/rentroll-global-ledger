import { describe, expect, it } from "vitest";
import {
  PERMISSIONS,
  STEP_UP_PERMISSIONS,
  can,
  inScope,
  requireAssurance,
  requirePermission,
  requireVisibility,
  type OrgContext,
  type Permission,
} from "../lib/access.js";
import { AppError } from "../lib/errors.js";

/**
 * THE PERMISSION GATE
 *
 * Two things are asserted here, and the second is new.
 *
 * The first is the old contract: an action refused for want of a permission is
 * a 403, a record refused for want of visibility is a 404, and the difference
 * is not cosmetic — "absent, not hidden" is what stops a scoped agent probing
 * for properties they cannot open.
 *
 * The second is step-up authentication. `aal` has travelled in every token
 * since authentication was written and nothing read it, so a stolen session
 * could void a payment, invite an admin, or rewrite the fee rules with a single
 * factor. These tests fix the four actions that now need a second one, and —
 * just as deliberately — fix the ones that must NOT, because a control that
 * interrupts routine work is a control that gets turned off.
 *
 * Enforcement is passed explicitly rather than read from the environment, so
 * these assert the POLICY — which permissions need a second factor, and what
 * counts as having one — rather than whatever NODE_ENV happens to be. A
 * security control whose tests only pass because of ambient config proves
 * nothing about production. The switch itself is asserted separately, last.
 */

function context(overrides: Partial<OrgContext> = {}): OrgContext {
  return {
    userId: "c0000000-0000-4000-8000-000000000001",
    assuranceLevel: "aal1",
    organisationId: "d0000000-0000-4000-8000-00000000000a",
    membershipId: "m1",
    roleId: "r1",
    roleKey: "admin",
    userClass: "INTERNAL",
    permissions: new Set(PERMISSIONS),
    propertyScope: null,
    ...overrides,
  };
}

/** Runs a thunk and returns the AppError it threw, failing if it threw nothing. */
function thrownBy(run: () => void): AppError {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected the call to throw, and it did not");
}

describe("step-up authentication", () => {
  it.each([...STEP_UP_PERMISSIONS])("refuses %s on a single-factor session", (permission) => {
    const error = thrownBy(() =>
      requireAssurance(context({ assuranceLevel: "aal1" }), permission, true),
    );

    expect(error.code).toBe("mfa_required");
    // 403, not 401: signing in again with the same one factor would not help,
    // so the browser must not be sent to the sign-in screen.
    expect(error.statusCode).toBe(403);
  });

  it.each([...STEP_UP_PERMISSIONS])("allows %s once a second factor is present", (permission) => {
    expect(() =>
      requireAssurance(context({ assuranceLevel: "aal2" }), permission, true),
    ).not.toThrow();
  });

  it("refuses when the token carries no assurance claim at all", () => {
    // An absent claim is not a pass. It is the same as aal1.
    const error = thrownBy(() =>
      requireAssurance(context({ assuranceLevel: undefined }), "payment.void", true),
    );
    expect(error.code).toBe("mfa_required");
  });

  it.each([
    "payment.record",
    "property.edit",
    "workorder.close",
    "statement.send",
    "tenancy.create",
    "message.send",
    "inspection.record",
  ] as Permission[])("does NOT interrupt %s", (permission) => {
    // The agent recording forty transfers on a Monday morning is not the
    // threat model, and gating this would get step-up switched off entirely.
    expect(() =>
      requireAssurance(context({ assuranceLevel: "aal1" }), permission, true),
    ).not.toThrow();
  });

  it("covers exactly the four irreversible or privilege-granting actions", () => {
    expect([...STEP_UP_PERMISSIONS].sort()).toEqual([
      "fee_rules.edit",
      "org.settings",
      "payment.void",
      "user.invite",
    ]);
  });

  it("names only real permissions", () => {
    for (const permission of STEP_UP_PERMISSIONS) {
      expect(PERMISSIONS).toContain(permission);
    }
  });

  it("tells a permitted user to enrol, not that their role is wrong", () => {
    const error = thrownBy(() => requireAssurance(context(), "payment.void", true));
    expect(error.message).toMatch(/second factor/i);
    expect(error.message).toMatch(/enrol/i);
  });
});

describe("the switch itself", () => {
  it("lets everything through when enforcement is off", () => {
    // The staged-rollout path: admins who have not yet enrolled are not locked
    // out of voiding on day one.
    for (const permission of STEP_UP_PERMISSIONS) {
      expect(() =>
        requireAssurance(context({ assuranceLevel: "aal1" }), permission, false),
      ).not.toThrow();
    }
  });

  it("is off by default outside production, so local work is not gated", () => {
    // The default argument reads configuration; this suite runs as development.
    expect(() =>
      requireAssurance(context({ assuranceLevel: "aal1" }), "payment.void"),
    ).not.toThrow();
  });
});

describe("permission before assurance", () => {
  it("reports the missing permission rather than sending them to enrol", () => {
    // Someone whose role cannot void a payment must be told that. Telling them
    // to enrol a second factor sends them to fix something that will not help.
    const agent = context({
      permissions: new Set<Permission>(["payment.record"]),
      roleKey: "agent",
      assuranceLevel: "aal1",
    });

    const error = thrownBy(() => requirePermission(agent, "payment.void"));
    expect(error.code).toBe("forbidden");
  });

  it("phrases the refusal in words rather than echoing the permission key", () => {
    const agent = context({ permissions: new Set<Permission>([]), roleKey: "agent" });
    expect(thrownBy(() => requirePermission(agent, "payment.void")).message).toContain(
      "void a payment",
    );
  });
});

describe("visibility stays absent, not hidden", () => {
  it("refuses an unreadable record with 404, never 403", () => {
    const scoped = context({ permissions: new Set<Permission>([]) });
    const error = thrownBy(() => requireVisibility(scoped, "property.view"));

    expect(error.code).toBe("not_found");
    expect(error.statusCode).toBe(404);
  });

  it("treats an empty scope as reaching nothing, not everything", () => {
    // null means unrestricted; an empty set means no property at all. Confusing
    // the two is how a scoped agent silently gains the whole organisation.
    const unrestricted = context({ propertyScope: null });
    const reachesNothing = context({ propertyScope: new Set<string>() });

    expect(inScope(unrestricted, "any-property")).toBe(true);
    expect(inScope(reachesNothing, "any-property")).toBe(false);
  });

  it("admits a property that is in scope and refuses one that is not", () => {
    const scoped = context({ propertyScope: new Set(["p1", "p2"]) });

    expect(inScope(scoped, "p1")).toBe(true);
    expect(inScope(scoped, "p3")).toBe(false);
  });
});

describe("can", () => {
  it("is true only for a permission actually granted", () => {
    const finance = context({ permissions: new Set<Permission>(["payment.void"]) });

    expect(can(finance, "payment.void")).toBe(true);
    expect(can(finance, "property.edit")).toBe(false);
  });
});
