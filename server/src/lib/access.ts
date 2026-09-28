import type { Queryable } from "./db.js";
import { env } from "../env.js";
import { forbidden, notFound, stepUpRequired } from "./errors.js";

/**
 * THE PERMISSION GATE, application side.
 *
 * This mirrors src/lib/permissions.ts in the frontend and the helper functions
 * in migration 0003. Three implementations of one rule set is two too many in
 * principle — but they are not redundant, they are layered, and they fail
 * differently:
 *
 *   the frontend    decides what to RENDER            (never trusted)
 *   this module     decides what the API will DO      (the enforcement point)
 *   RLS in Postgres decides what rows can be TOUCHED  (the backstop)
 *
 * The one thing this module must never do is test a role key. Roles are data;
 * an organisation can clone and edit them. Only the permission set is
 * authoritative, and it is read from the database on every request so that
 * revoking a permission takes effect on the next call rather than on the next
 * token refresh.
 */

export const PERMISSIONS = [
  "property.view",
  "property.create",
  "property.edit",
  "unit.edit",
  "tenancy.view",
  "tenancy.create",
  "tenancy.approve",
  "payment.view",
  "payment.record",
  "payment.void",
  "statement.view",
  "statement.send",
  "application.view",
  "application.review",
  "workorder.view",
  "workorder.close",
  "inspection.record",
  "document.view",
  "document.send",
  "message.view",
  "message.send",
  "user.invite",
  "fee_rules.edit",
  "org.settings",
  "ai.use",
  "audit.view",
  "sale.view",
  "sale.create",
  "sale.approve",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * STEP-UP AUTHENTICATION.
 *
 * A password is a single factor and a stolen session is a solved problem for
 * an attacker. Most of what this product does is recoverable — a mistyped
 * charge is edited, a wrong note is corrected. These four are not:
 *
 *   payment.void    reverses money that a tenant has already been credited
 *                   with. The ledger keeps the reversal, but the tenant's
 *                   balance moves and a receipt stops meaning what it said.
 *   user.invite     grants standing inside the organisation. It is the
 *                   privilege-escalation route: invite yourself an admin and
 *                   every other control is moot.
 *   fee_rules.edit  changes what every tenant is charged, silently and
 *                   retroactively for anything not yet raised.
 *   org.settings    reaches banking details, branding, notification
 *                   destinations and the AI toggles.
 *
 * Everything else — recording a payment, closing a work order, sending a
 * statement — is deliberately absent. A control that interrupts routine work
 * every hour is a control that gets disabled, and the agent recording forty
 * transfers on a Monday morning is not the threat model.
 *
 * `aal2` is Supabase's assurance level for a session that has presented a
 * second factor. The claim already travelled in the token; until now nothing
 * read it.
 */
export const STEP_UP_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  "payment.void",
  "user.invite",
  "fee_rules.edit",
  "org.settings",
]);

export type UserClass = "INTERNAL" | "EXTERNAL";

/**
 * The shape this module needs from an authenticated caller.
 *
 * Structural rather than an import of AuthenticatedUser, so that lib/ does not
 * acquire a dependency on plugins/.
 */
export interface Principal {
  id: string;
  assuranceLevel?: string | undefined;
}

export interface OrgContext {
  userId: string;
  /**
   * The session's assurance level, straight from the token's `aal` claim.
   * 'aal2' means a second factor was presented.
   */
  assuranceLevel: string | undefined;
  organisationId: string;
  membershipId: string;
  roleId: string;
  roleKey: string;
  userClass: UserClass;
  permissions: ReadonlySet<Permission>;
  /**
   * null means unrestricted within the organisation. An empty set means this
   * membership reaches no property at all — a real state, and NOT the same
   * thing. Anything reading this must branch on null explicitly.
   */
  propertyScope: ReadonlySet<string> | null;
}

interface ContextRow {
  membership_id: string;
  role_id: string;
  role_key: string;
  user_class: UserClass;
  permissions: Permission[];
  scope_all: boolean;
  scope_property_ids: string[] | null;
}

/**
 * Loads the caller's standing in one organisation.
 *
 * Must be called INSIDE the request transaction so it shares the connection —
 * and so the row it reads is the row RLS will subsequently evaluate against.
 */
export async function loadOrgContext(
  client: Queryable,
  principal: Principal,
  organisationId: string,
): Promise<OrgContext> {
  const userId = principal.id;

  const { rows } = await client.query<ContextRow>(
    `
    select
      m.id                                        as membership_id,
      m.role_id,
      r.key                                       as role_key,
      r.user_class,
      -- ::text[] is load-bearing. app_permission is a custom enum, so its array
      -- type has a dynamically assigned OID that node-pg has no parser for; it
      -- would hand back the raw literal '{property.view,...}' as a STRING.
      -- new Set(thatString) then yields a set of single CHARACTERS, every
      -- permission check returns false, and an admin is refused their own
      -- organisation with a 403. Casting to text[] uses the known OID 1009 and
      -- parses to a real array.
      coalesce(
        array_agg(distinct rp.permission) filter (where rp.permission is not null)::text[],
        '{}'
      )                                           as permissions,
      m.scope_all,
      case when m.scope_all then null else coalesce(
        array_agg(distinct s.property_id) filter (where s.property_id is not null),
        '{}'
      ) end                                       as scope_property_ids
    from public.memberships m
    join public.roles r on r.id = m.role_id
    left join public.role_permissions rp on rp.role_id = m.role_id
    left join public.membership_property_scope s on s.membership_id = m.id
    where m.user_id = $1
      and m.organisation_id = $2
      and m.active
    group by m.id, m.role_id, r.key, r.user_class, m.scope_all
    `,
    [userId, organisationId],
  );

  const row = rows[0];
  if (!row) {
    // Not "forbidden". A person who is not a member must not be able to learn
    // that this organisation exists at all.
    throw notFound("Organisation");
  }

  return {
    userId,
    assuranceLevel: principal.assuranceLevel,
    organisationId,
    membershipId: row.membership_id,
    roleId: row.role_id,
    roleKey: row.role_key,
    userClass: row.user_class,
    permissions: new Set(row.permissions),
    propertyScope: row.scope_all ? null : new Set(row.scope_property_ids ?? []),
  };
}

// --------------------------------------------------------------- assertions

export function can(context: OrgContext, permission: Permission): boolean {
  return context.permissions.has(permission);
}

/**
 * For an ACTION the caller is being refused on a record they can already see —
 * an agent trying to void a payment. 403 is correct here: the record's
 * existence is not the secret, the capability is.
 */
export function requirePermission(context: OrgContext, permission: Permission): void {
  if (!can(context, permission)) {
    throw forbidden(`This role cannot ${describe(permission)}.`, {
      permission,
      roleKey: context.roleKey,
    });
  }

  requireAssurance(context, permission);
}

/**
 * Enforces step-up authentication, if this permission calls for it.
 *
 * Deliberately inside `requirePermission` rather than beside it. There are 107
 * places that gate on a permission; a separate call that each of them has to
 * remember is a control with 107 chances to be forgotten, and the one that is
 * forgotten will be the one that matters. Here it cannot be bypassed without
 * bypassing the permission check itself.
 *
 * Ordered AFTER the permission test on purpose: someone whose role cannot void
 * a payment should be told that, not sent to enrol a second factor that will
 * not help them.
 */
export function requireAssurance(
  context: OrgContext,
  permission: Permission,
  /**
   * Whether the control is switched on. Defaults to configuration, and is a
   * parameter so the POLICY — which permissions need a second factor, and what
   * counts as having one — can be asserted without depending on the ambient
   * environment. A security control whose behaviour changes with NODE_ENV is
   * one whose tests prove nothing about production.
   */
  enforced: boolean = env.REQUIRE_MFA_FOR_SENSITIVE_ACTIONS,
): void {
  if (!enforced) return;
  if (!STEP_UP_PERMISSIONS.has(permission)) return;
  if (context.assuranceLevel === "aal2") return;

  throw stepUpRequired(
    `This action needs a second factor. Enrol one in your account settings ` +
      `and sign in again to ${describe(permission)}.`,
    { permission, roleKey: context.roleKey, assuranceLevel: context.assuranceLevel ?? "none" },
  );
}

/**
 * For VISIBILITY of a record. Refuses with 404 so that scope stays "absent,
 * not hidden" — an agent scoped to two properties must not be able to probe
 * for the existence of a third.
 */
export function requireVisibility(context: OrgContext, permission: Permission): void {
  if (!can(context, permission)) {
    throw notFound("Record");
  }
}

export function inScope(context: OrgContext, propertyId: string): boolean {
  return context.propertyScope === null || context.propertyScope.has(propertyId);
}

export function requireInScope(context: OrgContext, propertyId: string): void {
  if (!inScope(context, propertyId)) {
    throw notFound("Record");
  }
}

export function isInternal(context: OrgContext): boolean {
  return context.userClass === "INTERNAL";
}

/**
 * Refuses anyone who is not staff of the organisation.
 *
 * A PERMISSION IS NOT A USER CLASS, and conflating them is how a management
 * report ends up in a tenant's hands. `payment.view` and `tenancy.view` are
 * held by tenants and owners too — they must be, to see their own payments and
 * their own tenancy — so gating the organisation's expense ledger, rent roll,
 * income statement or notification log on those permissions alone lets an
 * external user reach an internal surface. Row-level security then narrows the
 * result to what they may see, which is why nothing looked wrong: the rent roll
 * came back scoped to the tenant's own building rather than empty.
 *
 * That is one layer doing two layers' work. This is the missing one.
 *
 * 404 rather than 403, like every other visibility refusal here: an external
 * user should not learn that an internal report exists.
 */
export function requireInternal(context: OrgContext): void {
  if (!isInternal(context)) {
    throw notFound("Record");
  }
}

/**
 * Renders a permission as a phrase for an error message: 'payment.void'
 * becomes 'void a payment'. Better than echoing the raw string at a user.
 */
function describe(permission: Permission): string {
  const [object, verb] = permission.split(".");
  if (!object || !verb) return permission;
  const article = /^[aeiou]/i.test(object) ? "an" : "a";
  return `${verb} ${article} ${object.replace(/_/g, " ")}`;
}
