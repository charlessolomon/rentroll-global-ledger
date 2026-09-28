import type { ID, Membership, Permission, Role, RoleKey, UserClass } from "@/types";

/** Role presets are DATA, editable in Administration. Nothing checks role names but this file. */
export const ROLES: Record<RoleKey, Role> = {
  admin: {
    key: "admin",
    label: "Admin",
    description: "Everything, including organisation settings and invites.",
    userClass: "INTERNAL",
    permissions: [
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
    ],
  },
  manager: {
    key: "manager",
    label: "Manager",
    description: "All operations within scope. No organisation settings, no invites.",
    userClass: "INTERNAL",
    permissions: [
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
      "ai.use",
      "sale.view",
      "sale.create",
    ],
  },
  agent: {
    key: "agent",
    label: "Agent",
    description:
      "Properties and tenancies in scope. Records payments. Cannot void or send statements.",
    userClass: "INTERNAL",
    permissions: [
      "property.view",
      "property.edit",
      "unit.edit",
      "tenancy.view",
      "tenancy.create",
      "payment.view",
      "payment.record",
      "application.view",
      "application.review",
      "workorder.view",
      "document.view",
      "message.view",
      "message.send",
      "ai.use",
      "sale.view",
    ],
  },
  finance: {
    key: "finance",
    label: "Finance",
    description:
      "All money organisation-wide. Read-only properties. Voids payments, sends statements.",
    userClass: "INTERNAL",
    permissions: [
      "property.view",
      "tenancy.view",
      "payment.view",
      "payment.record",
      "payment.void",
      "statement.view",
      "statement.send",
      "document.view",
      "document.send",
      "message.view",
      "message.send",
      "ai.use",
      "audit.view",
      "sale.view",
    ],
  },
  field: {
    key: "field",
    label: "Field / Caretaker",
    description: "Assigned work orders and inspections only. No money at all.",
    userClass: "INTERNAL",
    permissions: ["workorder.view", "workorder.close", "inspection.record"],
  },
  owner: {
    key: "owner",
    label: "Owner",
    description: "Sees only what Ownership links to them.",
    userClass: "EXTERNAL",
    permissions: [
      "property.view",
      "tenancy.view",
      "statement.view",
      "document.view",
      "message.view",
      "message.send",
    ],
  },
  tenant: {
    key: "tenant",
    label: "Tenant",
    description: "Sees only their own tenancy.",
    userClass: "EXTERNAL",
    permissions: [
      "payment.view",
      "document.view",
      "workorder.view",
      "tenancy.view",
      "message.view",
      "message.send",
    ],
  },
  applicant: {
    key: "applicant",
    label: "Applicant",
    description: "Sees only their own application.",
    userClass: "EXTERNAL",
    permissions: ["application.view", "message.view", "message.send"],
  },
  vendor: {
    key: "vendor",
    label: "Vendor",
    description: "Sees only work orders assigned to them.",
    userClass: "EXTERNAL",
    permissions: ["workorder.view", "workorder.close", "message.view", "message.send"],
  },
};

export interface Session {
  userId: ID;
  organisationId: ID;
  membership: Membership;
}

export interface ScopedRecord {
  organisationId?: ID;
  propertyId?: ID;
  id?: ID;
}

export function userClassOf(membership: Membership): UserClass {
  return ROLES[membership.roleKey].userClass;
}

export function permissionsOf(membership: Membership): Permission[] {
  return ROLES[membership.roleKey].permissions;
}

/**
 * The one gate. Layer 1 organisation, layer 3 permission, layer 4 scope.
 * Layer 2 (user class) is expressed by the role preset's permission list.
 */
export function can(
  session: Session | null,
  permission: Permission,
  record?: ScopedRecord,
): boolean {
  if (!session) return false;
  const { membership } = session;
  if (!membership.active) return false;
  if (membership.organisationId !== session.organisationId) return false;
  if (!permissionsOf(membership).includes(permission)) return false;
  if (record) {
    if (record.organisationId && record.organisationId !== session.organisationId) return false;
    if (!inScope(membership, record.propertyId ?? (record.id as ID | undefined))) return false;
  }
  return true;
}

export function inScope(membership: Membership, propertyId?: ID): boolean {
  if (!membership.scopePropertyIds) return true;
  if (!propertyId) return true;
  return membership.scopePropertyIds.includes(propertyId);
}

export function scopeFilter<T extends { organisationId: ID; propertyId?: ID }>(
  session: Session | null,
  rows: T[],
): T[] {
  if (!session) return [];
  return rows.filter(
    (row) =>
      row.organisationId === session.organisationId && inScope(session.membership, row.propertyId),
  );
}
