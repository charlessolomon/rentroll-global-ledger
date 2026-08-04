/**
 * The FIRST access-control gate. Components never touch seed data directly , 
 * every accessor takes the session and filters by organisation, then by scope.
 */
import type { Session } from "@/lib/permissions";
import { inScope, ROLES } from "@/lib/permissions";
import type {
  Allocation, Charge, ComplianceTask, Membership, Organisation, Party, Payment, Property, Tenancy, Unit, User, WorkOrder,
} from "@/types";
import {
  ALLOCATIONS, APPLICATIONS, AUDIT_ENTRIES, CHARGES, COMPLIANCE_TASKS, MEMBERSHIPS, ORGANISATIONS,
  OWNERSHIPS, PARTIES, PAYMENTS, PROPERTIES, TENANCIES, UNITS, USERS, VENDORS, WORK_ORDERS,
} from "./seed";
import { FEE_TYPES, HELP_TERMS, JURISDICTIONS } from "./jurisdictions";

export { FEE_TYPES, HELP_TERMS, JURISDICTIONS };

// -------------------------------------------------- identity (no auth, mock only)

export function listUsers(): User[] {
  return USERS;
}

export function getUser(userId: string): User | undefined {
  return USERS.find((u) => u.id === userId);
}

export function getOrganisation(organisationId: string): Organisation | undefined {
  return ORGANISATIONS.find((o) => o.id === organisationId);
}

export function listMembershipsForUser(userId: string): Membership[] {
  return MEMBERSHIPS.filter((m) => m.userId === userId && m.active);
}

export function listOrganisationsForUser(userId: string): Organisation[] {
  const ids = new Set(listMembershipsForUser(userId).map((m) => m.organisationId));
  return ORGANISATIONS.filter((o) => ids.has(o.id));
}

export function getMembership(userId: string, organisationId: string): Membership | undefined {
  return MEMBERSHIPS.find((m) => m.userId === userId && m.organisationId === organisationId && m.active);
}

export function roleOf(session: Session) {
  return ROLES[session.membership.roleKey];
}

// -------------------------------------------------- scoped accessors

function ownedPropertyIds(session: Session): Set<string> | null {
  const role = ROLES[session.membership.roleKey];
  if (role.userClass === "INTERNAL") return null;
  const party = PARTIES.find(
    (p) => p.userId === session.userId && p.organisationId === session.organisationId,
  );
  if (!party) return new Set();
  if (role.key === "owner") {
    return new Set(
      OWNERSHIPS.filter((o) => o.organisationId === session.organisationId && o.partyId === party.id)
        .map((o) => o.propertyId)
        .filter((id): id is string => Boolean(id)),
    );
  }
  if (role.key === "tenant") {
    return new Set(
      TENANCIES.filter((t) => t.organisationId === session.organisationId && t.partyId === party.id).map(
        (t) => t.propertyId,
      ),
    );
  }
  return new Set();
}

function visibleProperties(session: Session | null): Property[] {
  if (!session) return [];
  const relationship = ownedPropertyIds(session);
  return PROPERTIES.filter(
    (p) =>
      p.organisationId === session.organisationId &&
      inScope(session.membership, p.id) &&
      (relationship === null || relationship.has(p.id)),
  );
}

export function listProperties(session: Session | null): Property[] {
  return visibleProperties(session);
}

export function getProperty(session: Session | null, propertyId: string): Property | undefined {
  return visibleProperties(session).find((p) => p.id === propertyId);
}

function propertyIdSet(session: Session | null): Set<string> {
  return new Set(visibleProperties(session).map((p) => p.id));
}

export function listUnits(session: Session | null, propertyId?: string): Unit[] {
  const ids = propertyIdSet(session);
  return UNITS.filter((u) => ids.has(u.propertyId) && (!propertyId || u.propertyId === propertyId));
}

export function listTenancies(session: Session | null, propertyId?: string): Tenancy[] {
  const ids = propertyIdSet(session);
  return TENANCIES.filter((t) => ids.has(t.propertyId) && (!propertyId || t.propertyId === propertyId));
}

export function listCharges(session: Session | null): Charge[] {
  const tenancyIds = new Set(listTenancies(session).map((t) => t.id));
  return CHARGES.filter((c) => tenancyIds.has(c.tenancyId));
}

export function listPayments(session: Session | null): Payment[] {
  const tenancyIds = new Set(listTenancies(session).map((t) => t.id));
  return PAYMENTS.filter((p) => tenancyIds.has(p.tenancyId));
}

export function listWorkOrders(session: Session | null): WorkOrder[] {
  const ids = propertyIdSet(session);
  return WORK_ORDERS.filter((w) => ids.has(w.propertyId));
}

export function listApplications(session: Session | null) {
  const ids = propertyIdSet(session);
  return APPLICATIONS.filter((a) => ids.has(a.propertyId));
}

export function listComplianceTasks(session: Session | null): ComplianceTask[] {
  if (!session) return [];
  const tenancyIds = new Set(listTenancies(session).map((t) => t.id));
  return COMPLIANCE_TASKS.filter(
    (c) =>
      c.organisationId === session.organisationId &&
      (!c.tenancyId || tenancyIds.has(c.tenancyId)),
  );
}

export function listVendors(session: Session | null) {
  if (!session) return [];
  return VENDORS.filter((v) => v.organisationId === session.organisationId);
}

export function listParties(session: Session | null): Party[] {
  if (!session) return [];
  return PARTIES.filter((p) => p.organisationId === session.organisationId);
}

export function listOwnerships(session: Session | null, propertyId?: string) {
  const ids = propertyIdSet(session);
  return OWNERSHIPS.filter(
    (o) => o.propertyId && ids.has(o.propertyId) && (!propertyId || o.propertyId === propertyId),
  );
}

export function listAuditEntries(session: Session | null) {
  if (!session) return [];
  return AUDIT_ENTRIES.filter((a) => a.organisationId === session.organisationId);
}

// -------------------------------------------------- reference data

export function getJurisdiction(code: string) {
  return JURISDICTIONS.find((j) => j.code === code);
}

export function listJurisdictionsFor(organisationId: string) {
  const org = getOrganisation(organisationId);
  return JURISDICTIONS.filter((j) => org?.jurisdictions.includes(j.code));
}

export function listFeeTypes(jurisdictionCode: string) {
  return FEE_TYPES.filter((f) => f.jurisdictionCode === jurisdictionCode);
}

export function getHelpTerm(key: string) {
  return HELP_TERMS.find((h) => h.key === key);
}


// -------------------------------------------------- tenancy ledger accessors

export function getTenancy(session: Session | null, tenancyId: string): Tenancy | undefined {
  return listTenancies(session).find((t) => t.id === tenancyId);
}

export function listChargesForTenancy(session: Session | null, tenancyId: string): Charge[] {
  if (!getTenancy(session, tenancyId)) return [];
  return CHARGES.filter((c) => c.tenancyId === tenancyId).sort((a, b) =>
    b.dueDate.localeCompare(a.dueDate),
  );
}

export function listPaymentsForTenancy(session: Session | null, tenancyId: string): Payment[] {
  if (!getTenancy(session, tenancyId)) return [];
  return PAYMENTS.filter((p) => p.tenancyId === tenancyId).sort((a, b) =>
    b.receivedOn.localeCompare(a.receivedOn),
  );
}

export function listAllocations(session: Session | null): Allocation[] {
  const paymentIds = new Set(listPayments(session).map((p) => p.id));
  return ALLOCATIONS.filter((a) => paymentIds.has(a.paymentId));
}

export function getParty(session: Session | null, partyId: string): Party | undefined {
  return listParties(session).find((p) => p.id === partyId);
}

export function getUnit(session: Session | null, unitId: string): Unit | undefined {
  return listUnits(session).find((u) => u.id === unitId);
}

/** The party record behind the signed in user, used by the tenant and owner interfaces. */
export function getPartyForSession(session: Session | null): Party | undefined {
  if (!session) return undefined;
  return PARTIES.find(
    (p) => p.userId === session.userId && p.organisationId === session.organisationId,
  );
}

/** Every membership inside the signed in organisation, for the Administration screen. */
export function listMembershipsForOrganisation(session: Session | null): Membership[] {
  if (!session) return [];
  return MEMBERSHIPS.filter((m) => m.organisationId === session.organisationId);
}
