// RENTROLL, single source of truth for domain types.
// Every record carries organisationId. No exceptions.

export type ID = string;
export type ISODate = string; // YYYY-MM-DD

export type CurrencyCode = "NGN" | "USD";

export interface Money {
  amount: number; // major units (naira, dollars)
  currency: CurrencyCode;
  fxRate?: number; // rate used to convert to a reporting currency
  fxDate?: ISODate;
}

export type JurisdictionCode = "NG-LA" | "NG-FCT" | "US-TX" | "US-FL" | "US-CA";
export type Country = "NG" | "US";

export type RentCycle = "annual" | "biannual" | "quarterly" | "monthly";

export interface FeeType {
  id: ID;
  jurisdictionCode: JurisdictionCode;
  key: string;
  label: string;
  helpKey?: string;
  basis: "percent_of_rent" | "fixed" | "months_of_rent";
  value: number;
  refundable: boolean;
  payableBy: "tenant" | "owner";
  capBasis?: "percent_of_rent" | "months_of_rent" | "fixed";
  capValue?: number;
  effectiveFrom: ISODate;
}

export interface StatutoryDeadline {
  key: string;
  label: string;
  days: number;
  from: "signing" | "move_in" | "move_out" | "due_date";
}

export interface Jurisdiction {
  code: JurisdictionCode;
  country: Country;
  label: string;
  currency: CurrencyCode;
  dateFormat: string;
  defaultRentCycle: RentCycle;
  noticePeriodDays: number;
  depositCapMonths?: number;
  advanceRentCapMonths?: number;
  applicationFeeCap?: Money | null;
  screeningEnabled: boolean; // FCRA-style screening + adverse action
  identityVerificationEnabled: boolean; // NIMC / NIN
  tenancyRegistrationEnabled: boolean; // LASRERA
  agentLicensingEnabled: boolean;
  eSignableDocumentTypes: DocumentTypeKey[];
  statutoryDeadlines: StatutoryDeadline[];
  retentionYears: number;
  effectiveFrom: ISODate;
}

export type DocumentTypeKey =
  | "tenancy_agreement"
  | "lease"
  | "receipt"
  | "owner_statement"
  | "application_form"
  | "notice"
  | "certificate_of_occupancy"
  | "governors_consent"
  | "broker_licence"
  | "registration_pack";

// ---------------------------------------------------------------- org & access

export interface Organisation {
  id: ID;
  name: string;
  legalName: string;
  logoUrl: string;
  brandColor: string;
  country: Country;
  jurisdictions: JurisdictionCode[];
  reportingCurrency: CurrencyCode;
  licence?: {
    body: string;
    registrationNumber: string;
    expiresOn: ISODate;
    certificateDocumentId?: ID;
  };
  supportEmail: string;
  supportPhone: string;
}

export type UserClass = "INTERNAL" | "EXTERNAL";

export type RoleKey =
  "admin" | "manager" | "agent" | "finance" | "field" | "owner" | "tenant" | "applicant" | "vendor";

export type Permission =
  | "property.view"
  | "property.create"
  | "property.edit"
  | "unit.edit"
  | "tenancy.view"
  | "tenancy.create"
  | "tenancy.approve"
  | "payment.view"
  | "payment.record"
  | "payment.void"
  | "statement.view"
  | "statement.send"
  | "application.view"
  | "application.review"
  | "workorder.view"
  | "workorder.close"
  | "inspection.record"
  | "document.view"
  | "document.send"
  | "message.view"
  | "message.send"
  | "user.invite"
  | "fee_rules.edit"
  | "org.settings"
  | "ai.use"
  | "audit.view"
  | "sale.view"
  | "sale.create"
  | "sale.approve";

export interface Role {
  key: RoleKey;
  label: string;
  description: string;
  userClass: UserClass;
  permissions: Permission[];
}

export interface User {
  id: ID;
  name: string;
  email: string;
  phone?: string;
  avatarUrl: string;
  userClass: UserClass;
}

export interface Membership {
  id: ID;
  organisationId: ID;
  userId: ID;
  roleKey: RoleKey;
  /** null = whole organisation. Otherwise the only properties this user can reach. */
  scopePropertyIds: ID[] | null;
  title?: string;
  active: boolean;
}

// ---------------------------------------------------------------- property

export interface Property {
  id: ID;
  organisationId: ID;
  name: string;
  addressLine: string;
  city: string;
  region: string;
  jurisdictionCode: JurisdictionCode;
  propertyType: "apartment_block" | "detached" | "terrace" | "duplex" | "condo" | "land";
  coverPhotoUrl: string;
  gallery: string[];
  yearBuilt?: number;
  description: string;
  applicationFeeMode: "none" | "fixed" | "custom";
  applicationFee?: Money;
  applicationSlug: string;
  applicationsOpen: boolean;
}

export interface Unit {
  id: ID;
  organisationId: ID;
  propertyId: ID;
  label: string;
  bedrooms: number;
  bathrooms: number;
  sizeSqm?: number;
  marketRent: Money;
  rentCycle: RentCycle;
  photos: string[];
  amenities: string[];
  status: "occupied" | "vacant" | "notice" | "offline";
}

export interface Ownership {
  id: ID;
  organisationId: ID;
  partyId: ID;
  propertyId?: ID;
  unitId?: ID;
  sharePercent: number;
  from: ISODate;
  to?: ISODate;
}

export type PartyStage = "applicant" | "prospect" | "approved" | "tenant" | "owner" | "vendor";

export interface Party {
  id: ID;
  organisationId: ID;
  userId?: ID;
  name: string;
  email: string;
  phone: string;
  avatarUrl: string;
  stage: PartyStage;
  country: Country;
  reportingCurrency?: CurrencyCode;
  employer?: string;
  monthlyIncome?: Money;
}

// ---------------------------------------------------------------- tenancy & money

export interface Tenancy {
  id: ID;
  organisationId: ID;
  propertyId: ID;
  unitId: ID;
  partyId: ID;
  rent: Money;
  rentCycle: RentCycle;
  startDate: ISODate;
  endDate: ISODate;
  status: "draft" | "pending_signature" | "active" | "expiring" | "ended";
  depositHeld?: Money;
  registration?: {
    body: string;
    status: "not_started" | "pack_ready" | "submitted" | "registered" | "rejected";
    reference?: string;
    submittedOn?: ISODate;
    feePaid?: Money;
  };
}

export type ChargeKind = "rent" | "fee" | "deposit" | "service_charge" | "other";
export type ChargeStatus = "due" | "part_paid" | "paid" | "overdue";

export interface Charge {
  id: ID;
  organisationId: ID;
  tenancyId: ID;
  kind: ChargeKind;
  feeTypeKey?: string;
  label: string;
  amount: Money;
  dueDate: ISODate;
  periodStart?: ISODate;
  periodEnd?: ISODate;
  refundable: boolean;
  status: ChargeStatus;
  paidAmount: number;
}

export type PaymentMethod = "card" | "transfer" | "cash" | "ussd" | "pos" | "ach";

export interface Payment {
  id: ID;
  organisationId: ID;
  tenancyId: ID;
  partyId: ID;
  amount: Money;
  receivedOn: ISODate;
  method: PaymentMethod;
  reference: string;
  proofUrl?: string;
  voided?: boolean;
  recordedByUserId: ID;
}

export interface Allocation {
  id: ID;
  organisationId: ID;
  paymentId: ID;
  chargeId: ID;
  amount: number;
}

// ---------------------------------------------------------------- operations

export interface WorkOrder {
  id: ID;
  organisationId: ID;
  propertyId: ID;
  unitId?: ID;
  title: string;
  description: string;
  category: string;
  urgency: "low" | "normal" | "high" | "emergency";
  status: "open" | "assigned" | "in_progress" | "closed";
  photos: string[];
  vendorId?: ID;
  cost?: Money;
  reportedOn: ISODate;
  reportedByPartyId?: ID;
}

export interface Vendor {
  id: ID;
  organisationId: ID;
  name: string;
  trade: string;
  phone: string;
  avatarUrl: string;
  rate?: Money;
  jobsCompleted: number;
}

export interface ComplianceTask {
  id: ID;
  organisationId: ID;
  jurisdictionCode: JurisdictionCode;
  tenancyId?: ID;
  propertyId?: ID;
  label: string;
  helpKey?: string;
  status: "not_started" | "in_progress" | "done" | "overdue";
  ownerUserId?: ID;
  dueDate?: ISODate;
}

export interface Application {
  id: ID;
  organisationId: ID;
  propertyId: ID;
  unitId?: ID;
  partyId: ID;
  submittedOn?: ISODate;
  status: "incomplete" | "submitted" | "in_review" | "approved" | "declined" | "info_requested";
  feeStatus: "not_required" | "unpaid" | "paid";
  identityVerified?: boolean;
}

export interface AuditEntry {
  id: ID;
  organisationId: ID;
  userId: ID;
  action: string;
  recordType: string;
  recordId: ID;
  at: string;
}

export interface HelpTerm {
  key: string;
  term: string;
  explanation: string;
}
