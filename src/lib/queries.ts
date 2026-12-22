import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { apiFetch, ApiError, publicFetch } from "@/lib/api-client";
import { useSession } from "@/lib/session-context";
import type { RentTimelineSegment } from "@/components/kit/RentTimeline";
import type { ReceiptData } from "@/components/kit/Receipt";
import { signMedia } from "@/lib/uploads";

/**
 * Every server read and write in the app.
 *
 * This replaces the synchronous accessors in src/data/, which returned seed
 * arrays. Three things change as a consequence and each one matters:
 *
 *   - Data is now ASYNC. Components must handle loading and error, because a
 *     network exists. `useOrgQuery` below makes the loading state explicit
 *     rather than letting `undefined` flow into a `.map()`.
 *
 *   - Filtering is no longer the client's job. The old accessors filtered by
 *     organisation and scope in the browser; that was the first of the four
 *     gates. It is now RLS in Postgres, re-checked by the API. The client
 *     receives only rows it may see, so there is nothing left to filter — and
 *     nothing a modified client could reveal.
 *
 *   - Money arrives as decimal STRINGS, never numbers. Formatting helpers take
 *     strings. Do not parseFloat them to add them up; ask the server for a
 *     total instead.
 */

// --------------------------------------------------------------- keys

/**
 * Every key is prefixed with the organisation id. Switching organisation must
 * not show another's cached rows for even one frame, and a flat key like
 * ["properties"] would do exactly that.
 */
export const queryKeys = {
  session: () => ["session"] as const,
  org: (orgId: string) => ["org", orgId] as const,
  organisation: (orgId: string) => ["org", orgId, "organisation"] as const,
  members: (orgId: string) => ["org", orgId, "members"] as const,
  properties: (orgId: string) => ["org", orgId, "properties"] as const,
  property: (orgId: string, id: string) => ["org", orgId, "property", id] as const,
  parties: (orgId: string, stage?: string) => ["org", orgId, "parties", stage ?? "all"] as const,
  tenancies: (orgId: string, propertyId?: string) =>
    ["org", orgId, "tenancies", propertyId ?? "all"] as const,
  tenancy: (orgId: string, id: string) => ["org", orgId, "tenancy", id] as const,
  charges: (orgId: string, status?: string) => ["org", orgId, "charges", status ?? "all"] as const,
  dashboard: (orgId: string) => ["org", orgId, "dashboard"] as const,
  jurisdictions: (asOf?: string) => ["reference", "jurisdictions", asOf ?? "today"] as const,
  feeTypes: (orgId: string, jurisdiction?: string) =>
    ["org", orgId, "fee-types", jurisdiction ?? "all"] as const,
  helpTerms: () => ["reference", "help-terms"] as const,
};

// --------------------------------------------------------------- base

/**
 * A query scoped to the active organisation.
 *
 * Disabled until an organisation is known, so nothing fires during the first
 * render after sign-in and no request is made with a null org id.
 */
function useOrgQuery<T>(
  key: readonly unknown[],
  path: (orgId: string) => string,
  options?: { enabled?: boolean; staleTime?: number },
): UseQueryResult<T, ApiError> & { organisationId: string | undefined } {
  const { session } = useSession();
  const organisationId = session?.organisationId;

  const result = useQuery<T, ApiError>({
    queryKey: key,
    queryFn: () => apiFetch<T>(path(organisationId as string)),
    enabled: Boolean(organisationId) && (options?.enabled ?? true),
    staleTime: options?.staleTime ?? 30_000,
    // A 403 or 404 is a decision, not a glitch. Retrying it wastes a round
    // trip and delays showing the user the (correct) empty state.
    retry: (failureCount, error) =>
      error instanceof ApiError && error.isRetryable && failureCount < 2,
  });

  return { ...result, organisationId } as UseQueryResult<T, ApiError> & {
    organisationId: string | undefined;
  };
}

// --------------------------------------------------------------- shapes

export interface Money {
  amount: string;
  currency: "NGN" | "USD";
}

export interface PropertySummary {
  id: string;
  name: string;
  addressLine: string;
  city: string;
  region: string;
  jurisdictionCode: string;
  propertyType: string;
  coverPhotoUrl: string | null;
  yearBuilt: number | null;
  description: string;
  applicationFeeMode: "none" | "fixed" | "custom";
  applicationFee: Money | null;
  applicationSlug: string;
  /** Whether the public form accepts submissions for this property. */
  applicationsOpen: boolean;
  unitCount: number;
  occupiedCount: number;
  /** Annualised contracted rent, grouped by currency. Never summed across. */
  rentRoll: Money[];
}

export interface TenancySummary {
  id: string;
  propertyId: string;
  unitId: string;
  partyId: string;
  rent: Money;
  rentCycle: "annual" | "biannual" | "quarterly" | "monthly";
  startDate: string;
  endDate: string;
  status: string;
  daysRemaining: number;
  propertyName: string;
  unitLabel: string;
  tenantName: string;
  tenantAvatar: string | null;
  registrationStatus: string | null;
  outstanding: Money;
  overdueCount: number;
  /**
   * Rent periods for the compact timeline in list rows and on the dashboard.
   * Rent charges only — a deposit is a point in time, not a span, and would
   * render as a sliver on a bar across the term.
   */
  timeline: RentTimelineSegment[];
}

export interface ChargeRow {
  id: string;
  tenancyId: string;
  kind: string;
  label: string;
  amount: Money;
  outstanding: Money;
  dueDate: string;
  status: "due" | "part_paid" | "paid" | "overdue";
  daysLate: number;
  refundable: boolean;
  propertyName: string;
  tenantName: string;
}

export interface DashboardPayload {
  owed: Array<{ currency: "NGN" | "USD"; amount: string }>;
  overdue: Array<{ currency: "NGN" | "USD"; amount: string }>;
  /**
   * CASH RECEIVED this month, with the split that reconciles it to Accounting.
   *
   * `amount` is every non-voided payment banked this month at face value.
   * `appliedAmount` is the portion allocated against charges — the same figure
   * the income statement calls "Received". `unappliedAmount` is the difference,
   * sitting as credit on a tenancy. The three always satisfy
   * `amount = appliedAmount + unappliedAmount`, which is what lets one screen
   * explain the other instead of appearing to contradict it.
   */
  collectedThisMonth: Array<{
    currency: "NGN" | "USD";
    amount: string;
    appliedAmount: string;
    unappliedAmount: string;
  }>;
  expiringTenancies: Array<{
    id: string;
    startDate: string;
    endDate: string;
    daysRemaining: number;
    rent: Money;
    rentCycle: string;
    propertyName: string;
    unitLabel: string;
    tenantName: string;
    timeline: RentTimelineSegment[];
  }>;
  counts: {
    open_work_orders: number;
    applications_awaiting: number;
    compliance_overdue: number;
    properties: number;
    units: number;
    occupied: number;
    tenancies: number;
    payments: number;
  };
}

// --------------------------------------------------------------- reads

export function useDashboard() {
  const { session } = useSession();
  return useOrgQuery<DashboardPayload>(
    queryKeys.dashboard(session?.organisationId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/dashboard`,
    // The dashboard is the first thing seen each morning; a short stale time
    // keeps arrears current without hammering the API on every navigation.
    { staleTime: 15_000 },
  );
}

export function useProperties() {
  const { session } = useSession();
  return useOrgQuery<{ properties: PropertySummary[] }>(
    queryKeys.properties(session?.organisationId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/properties`,
  );
}

export interface GalleryImage {
  id: string;
  url: string;
  caption: string | null;
  width: number | null;
  height: number | null;
}

export interface UnitRow {
  id: string;
  label: string;
  bedrooms: number;
  bathrooms: number;
  sizeSqm: string | null;
  marketRent: Money;
  rentCycle: "annual" | "biannual" | "quarterly" | "monthly";
  amenities: string[];
  status: "occupied" | "vacant" | "notice" | "offline";
  tenancyId: string | null;
  tenantName: string | null;
  photos: string[];
}

export interface OwnerRow {
  id: string;
  partyId: string;
  name: string;
  email: string | null;
  avatarUrl: string | null;
  reportingCurrency: "NGN" | "USD";
  sharePercent: string;
  from: string;
  to: string | null;
}

export interface PropertyDocumentRow {
  id: string;
  documentType: string;
  title: string;
  reference: string | null;
  issuedOn: string | null;
  expiresOn: string | null;
  daysUntilExpiry: number | null;
}

export function useProperty(propertyId: string | undefined) {
  const { session } = useSession();
  return useOrgQuery<{
    property: PropertySummary;
    gallery: GalleryImage[];
    units: UnitRow[];
    owners: OwnerRow[];
    documents: PropertyDocumentRow[];
  }>(
    queryKeys.property(session?.organisationId ?? "", propertyId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/properties/${propertyId}`,
    { enabled: Boolean(propertyId) },
  );
}

export function useTenancies(propertyId?: string) {
  const { session } = useSession();
  return useOrgQuery<{ tenancies: TenancySummary[] }>(
    queryKeys.tenancies(session?.organisationId ?? "", propertyId),
    (orgId) =>
      `/v1/organisations/${orgId}/tenancies${propertyId ? `?propertyId=${propertyId}` : ""}`,
  );
}

/** A charge as the tenancy ledger returns it, periods included. */
export interface TenancyCharge {
  id: string;
  kind: "rent" | "fee" | "deposit" | "service_charge" | "other";
  label: string;
  amount: Money;
  dueDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  refundable: boolean;
  allocatedAmount: string;
  outstanding: Money;
  status: "due" | "part_paid" | "paid" | "overdue";
  daysLate: number;
}

export interface PendingPayment {
  id: string;
  tenancyId?: string;
  amount: Money;
  gateway?: string;
  reference: string;
  startedAt: string;
}

export function useTenancy(tenancyId: string | undefined) {
  const { session } = useSession();
  return useOrgQuery<{
    tenancy: Record<string, unknown>;
    charges: TenancyCharge[];
    payments: Array<Record<string, unknown>>;
    pendingPayments: PendingPayment[];
    balances: Array<{
      currency: "NGN" | "USD";
      billed: string;
      received: string;
      outstanding: string;
    }>;
    compliance: Array<Record<string, unknown>>;
  }>(
    queryKeys.tenancy(session?.organisationId ?? "", tenancyId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/tenancies/${tenancyId}`,
    { enabled: Boolean(tenancyId) },
  );
}

export function useCharges(status?: "due" | "part_paid" | "paid" | "overdue") {
  const { session } = useSession();
  return useOrgQuery<{ charges: ChargeRow[] }>(
    queryKeys.charges(session?.organisationId ?? "", status),
    (orgId) => `/v1/organisations/${orgId}/charges${status ? `?status=${status}` : ""}`,
  );
}

/**
 * ONE PERSON RECORD THROUGHOUT.
 *
 * An applicant, a prospect, a tenant, an owner and a vendor are all this row —
 * `stage` advances, the record does not get duplicated. Which is why the
 * counts come back with it: someone who rents one flat and owns another is one
 * person with two relationships, and a directory that showed them twice would
 * be describing a data model this product deliberately does not have.
 */
export interface PartySummary {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  avatarUrl: string | null;
  stage: PartyStage;
  country: "NG" | "US" | null;
  reportingCurrency: "NGN" | "USD" | null;
  employer: string | null;
  monthlyIncome: Money | null;
  tenancyCount: number;
  ownershipCount: number;
}

export function useParties(stage?: string) {
  const { session } = useSession();
  return useOrgQuery<{ parties: PartySummary[] }>(
    queryKeys.parties(session?.organisationId ?? "", stage),
    (orgId) => `/v1/organisations/${orgId}/parties${stage ? `?stage=${stage}` : ""}`,
  );
}

export function useMembers() {
  const { session } = useSession();
  return useOrgQuery<{ members: Array<Record<string, unknown>> }>(
    queryKeys.members(session?.organisationId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/members`,
  );
}

export function useOrganisationDetail() {
  const { session } = useSession();
  return useOrgQuery<Record<string, unknown>>(
    queryKeys.organisation(session?.organisationId ?? ""),
    (orgId) => `/v1/organisations/${orgId}`,
  );
}

export function useFeeTypes(jurisdiction?: string) {
  const { session } = useSession();
  return useOrgQuery<{ asOf: string; feeTypes: Array<Record<string, unknown>> }>(
    queryKeys.feeTypes(session?.organisationId ?? "", jurisdiction),
    (orgId) =>
      `/v1/organisations/${orgId}/fee-types${jurisdiction ? `?jurisdiction=${jurisdiction}` : ""}`,
    // The law and the fee stack change on the order of months.
    { staleTime: 10 * 60_000 },
  );
}

/**
 * A jurisdiction's rules as they stood on a given date.
 *
 * Every value here is a row with an effective_from date, never a constant in
 * code — which is why `rule` is nullable: a jurisdiction can exist before
 * anyone has written its rules down, and a screen must degrade rather than
 * invent a cap.
 */
export interface JurisdictionRule {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  noticePeriodDays: number;
  depositCapMonths: string | null;
  advanceRentCapMonths: string | null;
  applicationFeeCap: Money | null;
  screeningEnabled: boolean;
  identityVerificationEnabled: boolean;
  tenancyRegistrationEnabled: boolean;
  agentLicensingEnabled: boolean;
  retentionYears: number;
  sourceNote: string | null;
  statutoryDeadlines: Array<{ key: string; label: string; days: number; anchor: string }>;
  eSignableDocumentTypes: string[];
}

export interface Jurisdiction {
  code: string;
  country: "NG" | "US";
  label: string;
  currency: "NGN" | "USD";
  dateFormat: string;
  defaultRentCycle: "annual" | "biannual" | "quarterly" | "monthly";
  rule: JurisdictionRule | null;
}

export function useJurisdictions(asOf?: string) {
  return useQuery({
    queryKey: queryKeys.jurisdictions(asOf),
    queryFn: () =>
      apiFetch<{ asOf: string; jurisdictions: Jurisdiction[] }>(
        `/v1/reference/jurisdictions${asOf ? `?asOf=${asOf}` : ""}`,
      ),
    staleTime: 10 * 60_000,
  });
}

/**
 * One jurisdiction by code. Reads from the same cached list rather than
 * fetching again — the rule set is small and every screen needs a different
 * slice of it.
 */
export function useJurisdiction(code: string | undefined) {
  const { data, ...rest } = useJurisdictions();
  return {
    ...rest,
    jurisdiction: code ? (data?.jurisdictions ?? []).find((j) => j.code === code) : undefined,
  };
}

export interface FxRate {
  base: "NGN" | "USD";
  quote: "NGN" | "USD";
  rate: string;
  asOf: string;
  source: string;
}

/**
 * Live exchange rates for the display-currency toggle.
 *
 * Absent pairs mean no rate has been captured, and the correct behaviour is to
 * decline to convert rather than to fall back on a constant. This replaced a
 * hardcoded `FX.NGN_PER_USD` that shipped in the bundle and silently went stale.
 */
export function useFxRates(enabled = true) {
  return useQuery({
    queryKey: ["reference", "fx-rates"],
    queryFn: () => apiFetch<{ rates: FxRate[] }>("/v1/reference/fx-rates"),
    staleTime: 30 * 60_000,
    // The rate endpoint requires a session. The provider that calls this sits
    // above every route including the marketing pages, so without this guard a
    // signed-out visitor to / or /terms fires the request and collects a 401 in
    // the console on every load — noise that trains you to ignore real 401s.
    enabled,
  });
}

export function useHelpTerms() {
  return useQuery({
    queryKey: queryKeys.helpTerms(),
    queryFn: () =>
      apiFetch<{ helpTerms: Array<{ key: string; term: string; explanation: string }> }>(
        "/v1/reference/help-terms",
      ),
    // Help text is effectively static; refetching it is pure waste.
    staleTime: Infinity,
  });
}

/**
 * Signed URLs for stored media paths.
 *
 * Stored paths are not fetchable; the bucket is private and every read is
 * signed. This resolves a batch of them and caches the result for less than the
 * URL's own lifetime, so a page left open re-signs before its images expire
 * rather than after.
 */
export function useSignedMedia(paths: readonly string[]) {
  const { session } = useSession();
  const organisationId = session?.organisationId;

  // Paths that are already absolute need no round trip. The demo seed points at
  // picsum, so most screens resolve entirely without one.
  const needsSigning = paths.filter((path) => path && !/^https?:\/\//i.test(path));
  const key = needsSigning.slice().sort().join("|");

  const query = useQuery({
    queryKey: ["org", organisationId, "media", key],
    queryFn: () => signMedia(organisationId as string, needsSigning),
    enabled: Boolean(organisationId) && needsSigning.length > 0,
    // Server signs for an hour; refreshing at forty minutes keeps a long-open
    // page from showing broken images.
    staleTime: 40 * 60_000,
  });

  const resolve = (path: string | null | undefined): string | null => {
    if (!path) return null;
    if (/^https?:\/\//i.test(path)) return path;
    return query.data?.[path] ?? null;
  };

  return { ...query, resolve };
}

// --------------------------------------------------------------- writes

export interface RecordPaymentInput {
  tenancyId: string;
  amount: string;
  currency: "NGN" | "USD";
  receivedOn: string;
  method: "card" | "transfer" | "cash" | "ussd" | "pos" | "ach";
  reference: string;
  note?: string;
  allocations?: Array<{ chargeId: string; amount: string }>;
  autoAllocate?: boolean;
}

/**
 * One payment's receipt.
 *
 * A tenant may fetch their own, so this is deliberately not gated on a staff
 * permission — RLS decides whose payments these are. Cached for a long time
 * because a receipt is immutable once written: the only thing that changes is
 * whether it was later voided, and that invalidates the organisation subtree
 * anyway.
 */
export function useReceipt(paymentId: string | undefined) {
  const { session } = useSession();
  return useOrgQuery<ReceiptData>(
    ["org", session?.organisationId ?? "", "receipt", paymentId ?? ""],
    (orgId) => `/v1/organisations/${orgId}/payments/${paymentId}/receipt`,
    { enabled: Boolean(paymentId), staleTime: 5 * 60_000 },
  );
}

export function useRecordPayment() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string; allocated: number }, ApiError, RecordPaymentInput>({
    mutationFn: (input) =>
      apiFetch(`/v1/organisations/${orgId}/payments`, { method: "POST", body: input }),
    onSuccess: () => {
      // Recording a payment changes charge balances, the tenancy ledger and
      // every arrears figure on the dashboard. Invalidating the whole
      // organisation subtree is blunt but correct — a stale arrears total is a
      // worse failure than one extra refetch.
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useVoidPayment() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, { paymentId: string; reason: string }>({
    mutationFn: ({ paymentId, reason }) =>
      apiFetch(`/v1/organisations/${orgId}/payments/${paymentId}/void`, {
        method: "POST",
        body: { reason },
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

// --------------------------------------------------------------- tenancy wizard

export interface ComputedFee {
  feeTypeId: string;
  key: string;
  label: string;
  helpKey: string | null;
  amount: string;
  refundable: boolean;
  payableBy: "tenant" | "owner";
  /** True when the jurisdiction's cap reduced this below its stated value. */
  capped: boolean;
  uncappedAmount: string | null;
  basis: "percent_of_rent" | "fixed" | "months_of_rent";
  value: string;
}

export interface TenancyQuote {
  propertyId: string;
  jurisdictionCode: string;
  jurisdictionRuleId: string | null;
  currency: "NGN" | "USD";
  fees: ComputedFee[];
  schedule: Array<{
    label: string;
    amount: string;
    dueDate: string;
    periodStart: string;
    periodEnd: string;
  }>;
  violations: Array<{
    kind: "deposit" | "advance_rent";
    limit: string;
    requested: string;
    months: string;
    message: string;
  }>;
  caps: { depositCapMonths: string | null; advanceRentCapMonths: string | null };
}

export interface QuoteInput {
  unitId: string;
  rent: string;
  rentCycle: "annual" | "biannual" | "quarterly" | "monthly";
  startDate: string;
  endDate: string;
  depositAmount?: string | null;
}

/**
 * The fee step of the wizard.
 *
 * The stack is computed on the server and rendered here as-is. Nothing in the
 * browser multiplies a rent by a percentage — a figure computed in the client
 * is a figure that can disagree with the one that gets billed.
 */
export function useTenancyQuote(input: QuoteInput | null) {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useQuery<TenancyQuote, ApiError>({
    queryKey: ["org", orgId, "tenancy-quote", input],
    queryFn: () =>
      apiFetch(`/v1/organisations/${orgId}/tenancies/quote`, { method: "POST", body: input }),
    enabled: Boolean(orgId && input?.unitId && input?.rent && input?.startDate && input?.endDate),
    staleTime: 60_000,
  });
}

export function useCreateTenancy() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; chargesCreated: number },
    ApiError,
    QuoteInput & {
      partyId: string;
      feeKeys?: string[];
      feeOverrides?: Record<string, string>;
      customFees?: Array<{ label: string; amount: string; refundable: boolean }>;
      status?: "draft" | "pending_signature" | "active";
    }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/tenancies`, { method: "POST", body }),
    onSuccess: () => {
      // A new tenancy changes occupancy, rent roll, the charge list and every
      // arrears figure. Invalidating the organisation subtree is blunt and right.
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

// --------------------------------------------------------------- tenant portal

export interface PortalTenancy {
  id: string;
  rent: Money;
  rentCycle: "annual" | "biannual" | "quarterly" | "monthly";
  startDate: string;
  endDate: string;
  status: string;
  signedOn: string | null;
  daysRemaining: number;
  depositHeld: Money | null;
  propertyName: string;
  addressLine: string;
  city: string;
  jurisdictionCode: string;
  unitLabel: string;
  registrationStatus: string | null;
  registrationReference: string | null;
}

export interface PortalCharge {
  id: string;
  tenancyId: string;
  label: string;
  kind: string;
  amount: Money;
  outstanding: Money;
  dueDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  status: "due" | "part_paid" | "paid" | "overdue";
  daysLate: number;
  refundable: boolean;
}

export interface PortalPayment {
  id: string;
  tenancyId: string;
  amount: Money;
  receivedOn: string;
  method: string;
  reference: string;
  allocations: Array<{ chargeId: string; label: string; amount: string }>;
}

export interface PortalPayload {
  tenancies: PortalTenancy[];
  charges: PortalCharge[];
  payments: PortalPayment[];
  balances: Array<{
    currency: "NGN" | "USD";
    billed: string;
    received: string;
    outstanding: string;
  }>;
  workOrders: Array<{
    id: string;
    reference: string;
    title: string;
    status: string;
    urgency: string;
    reportedOn: string;
    category: string | null;
    unitLabel: string | null;
  }>;
  organisation: {
    id: string;
    name: string;
    logo_url: string | null;
    brand_color: string;
    support_email: string | null;
    support_phone: string | null;
  } | null;
  /** Currencies this agency can take online right now. Empty means none. */
  onlinePaymentCurrencies: Array<"NGN" | "USD">;
  conditionReports: PortalConditionReport[];
  pendingPayments: PendingPayment[];
}

export interface PortalConditionReport {
  id: string;
  kind: "move_in" | "move_out";
  tenancyId: string;
  dueOn: string | null;
  submittedAt: string | null;
  submittedVia: string | null;
  photoCount: number;
  status: SubmissionStatus;
}

export function usePortal() {
  const { session } = useSession();
  return useOrgQuery<PortalPayload>(
    ["org", session?.organisationId ?? "", "portal"],
    (orgId) => `/v1/organisations/${orgId}/portal`,
    { staleTime: 15_000 },
  );
}

/** Report a problem, from the tenant's own screen. */
export function useReportProblem() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; reference: string },
    ApiError,
    {
      tenancyId: string;
      title: string;
      description?: string;
      category?: string;
      urgency?: "low" | "normal" | "high" | "emergency";
      photos?: string[];
    }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/portal/report`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "portal"] });
    },
  });
}

// --------------------------------------------------------------- settings

export interface NotificationTemplate {
  id: string;
  alertKey: string;
  channel: "email" | "sms" | "whatsapp" | "in_app";
  locale: string;
  subject: string | null;
  body: string;
  enabled: boolean;
  /** False means this is the platform default, not this organisation's copy. */
  isOverride: boolean;
}

export interface AiSettings {
  draftMessage: boolean;
  applicationSummary: boolean;
  maintenanceTriage: boolean;
  explainClause: boolean;
  portfolioQuery: boolean;
  statementNotes: boolean;
  listingDescription: boolean;
  updatedAt: string | null;
}

export interface Licence {
  id: string;
  body: string;
  registrationNumber: string;
  issuedOn: string | null;
  expiresOn: string;
  daysUntilExpiry: number;
}

export function useNotificationTemplates() {
  const { session } = useSession();
  return useOrgQuery<{ templates: NotificationTemplate[] }>(
    ["org", session?.organisationId ?? "", "notification-templates"],
    (orgId) => `/v1/organisations/${orgId}/notification-templates`,
  );
}

export function useAiSettings() {
  const { session } = useSession();
  return useOrgQuery<{ settings: AiSettings }>(
    ["org", session?.organisationId ?? "", "ai-settings"],
    (orgId) => `/v1/organisations/${orgId}/ai-settings`,
  );
}

export function useLicences() {
  const { session } = useSession();
  return useOrgQuery<{ licences: Licence[] }>(
    ["org", session?.organisationId ?? "", "licences"],
    (orgId) => `/v1/organisations/${orgId}/licences`,
  );
}

export function useSaveAiSettings() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ organisationId: string }, ApiError, Partial<Omit<AiSettings, "updatedAt">>>({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/ai-settings`, { method: "PATCH", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "ai-settings"] });
    },
  });
}

export function useSaveTemplate() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    {
      alertKey: string;
      channel: "email" | "sms" | "whatsapp" | "in_app";
      locale?: string;
      subject?: string | null;
      body: string;
      enabled?: boolean;
    }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/notification-templates`, { method: "PUT", body }),
    onSuccess: () => {
      if (orgId) {
        void queryClient.invalidateQueries({
          queryKey: ["org", orgId, "notification-templates"],
        });
      }
    },
  });
}

export function useSaveOrganisation() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    {
      name?: string;
      legalName?: string;
      logoUrl?: string | null;
      brandColor?: string;
      supportEmail?: string | null;
      supportPhone?: string | null;
    }
  >({
    mutationFn: (body) => apiFetch(`/v1/organisations/${orgId}`, { method: "PATCH", body }),
    onSuccess: () => {
      if (orgId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.organisation(orgId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.session() });
      }
    },
  });
}

// --------------------------------------------------------------- owner

export interface OwnerPayload {
  owner: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    avatarUrl: string | null;
    country: "NG" | "US";
    /** The PERSON's currency. Not the organisation's. */
    reportingCurrency: "NGN" | "USD";
  };
  properties: Array<{
    id: string;
    name: string;
    addressLine: string;
    city: string;
    jurisdictionCode: string;
    coverPhotoUrl: string | null;
    propertyType: string;
    sharePercent: string;
    unitCount: number;
    occupiedCount: number;
    rentRoll: Array<{ currency: "NGN" | "USD"; amount: string }>;
  }>;
  income: Array<{ currency: "NGN" | "USD"; amount: string }>;
  expenses: Array<{ currency: "NGN" | "USD"; amount: string }>;
  statements: Array<{
    id: string;
    periodStart: string;
    periodEnd: string;
    income: Money;
    expenses: Money;
    managementFee: Money;
    netDue: Money;
    reportingCurrency: "NGN" | "USD" | null;
    reportingNetDue: string | null;
    fxRate: string | null;
    fxDate: string | null;
    sentAt: string | null;
    note: string | null;
    propertyName: string | null;
  }>;
  /** null when no rate has been captured. The UI must then show native only. */
  fx: { base: string; quote: string; rate: string; asOf: string; source: string } | null;
}

export function useOwner() {
  const { session } = useSession();
  return useOrgQuery<OwnerPayload>(
    ["org", session?.organisationId ?? "", "owner"],
    (orgId) => `/v1/organisations/${orgId}/owner`,
    { staleTime: 60_000 },
  );
}

// --------------------------------------------------------------- operations

export const opsKeys = {
  applications: (orgId: string, status?: string) =>
    ["org", orgId, "applications", status ?? "all"] as const,
  application: (orgId: string, id: string) => ["org", orgId, "application", id] as const,
  workOrders: (orgId: string, status?: string) =>
    ["org", orgId, "work-orders", status ?? "all"] as const,
  workOrder: (orgId: string, id: string) => ["org", orgId, "work-order", id] as const,
  vendors: (orgId: string) => ["org", orgId, "vendors"] as const,
  audit: (orgId: string) => ["org", orgId, "audit"] as const,
  fieldProperties: (orgId: string) => ["org", orgId, "field-properties"] as const,
};

export function useApplications(status?: string) {
  const { session } = useSession();
  return useOrgQuery<{ applications: Array<Record<string, unknown>> }>(
    opsKeys.applications(session?.organisationId ?? "", status),
    (orgId) => `/v1/organisations/${orgId}/applications${status ? `?status=${status}` : ""}`,
  );
}

export interface ApplicationSummary {
  id: string;
  status: "incomplete" | "submitted" | "in_review" | "approved" | "declined" | "withdrawn";
  feeStatus: "not_required" | "pending" | "paid" | "waived";
  fee: Money | null;
  submittedOn: string | null;
  decidedOn: string | null;
  decidedByName: string | null;
  source: "public_form" | "email" | "staff";
  backgroundCheck: {
    status: BackgroundCheckStatus;
    updatedAt: string | null;
    updatedByName: string | null;
  };
  currentStep: string | null;
  partyId: string;
  applicantName: string;
  email: string | null;
  phone: string | null;
  avatarUrl: string | null;
  employer: string | null;
  monthlyIncome: Money | null;
  propertyId: string;
  propertyName: string;
  jurisdictionCode: string;
  unitLabel: string | null;
  /** Outcome only. The NIN itself is never stored and never returned. */
  identityOutcome: "pending" | "verified" | "not_verified" | "unavailable" | null;
  identityProvider: string | null;
  identityMatchedFields: string[];
}

export type BackgroundCheckStatus =
  "not_started" | "in_progress" | "clear" | "concerns" | "not_required";

export interface ApplicationDetail extends ApplicationSummary {
  decisionNote: string | null;
  unitRent: Money | null;
  rentCycle: "annual" | "biannual" | "quarterly" | "monthly" | null;
  identityConsentGiven: boolean | null;
  identityCheckedAt: string | null;
}

export function useApplication(applicationId: string | undefined) {
  const { session } = useSession();
  return useOrgQuery<{ application: ApplicationDetail; answers: Record<string, unknown> }>(
    opsKeys.application(session?.organisationId ?? "", applicationId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/applications/${applicationId}`,
    { enabled: Boolean(applicationId) },
  );
}

export function useWorkOrders(status?: string) {
  const { session } = useSession();
  return useOrgQuery<{ workOrders: Array<Record<string, unknown>> }>(
    opsKeys.workOrders(session?.organisationId ?? "", status),
    (orgId) => `/v1/organisations/${orgId}/work-orders${status ? `?status=${status}` : ""}`,
  );
}

export interface FieldProperty {
  id: string;
  name: string;
  jurisdictionCode: string;
  unitCount: number;
}

/**
 * The buildings in the caller's property scope, for the field screen.
 *
 * NOT `useProperties`. That one is gated on `property.view`, which the field
 * role does not hold, so it answered a caretaker with a 404 the page then
 * ignored — leaving the "buildings in your care" stat to show whatever the
 * previous account had cached. This endpoint is gated on `workorder.view`
 * instead, and returns no money of any kind.
 */
export function useFieldProperties() {
  const { session } = useSession();
  return useOrgQuery<{ properties: FieldProperty[] }>(
    opsKeys.fieldProperties(session?.organisationId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/field/properties`,
  );
}

export type WorkOrderStatus =
  "open" | "assigned" | "in_progress" | "on_hold" | "closed" | "cancelled";

export interface VendorRef {
  id: string;
  name: string;
  trade: string;
  phone: string | null;
  email: string | null;
  avatarUrl: string | null;
  rate: Money | null;
  rateUnit: string | null;
}

export interface WorkOrderDetail {
  id: string;
  reference: string;
  title: string;
  description: string;
  category: string | null;
  urgency: "low" | "normal" | "high" | "emergency";
  status: WorkOrderStatus;
  reportedOn: string;
  closedAt: string | null;
  closeNote: string | null;
  intakeChannel: WorkOrderIntake;
  completedOn: string | null;
  cost: Money | null;
  propertyId: string;
  propertyName: string;
  unitId: string | null;
  unitLabel: string | null;
  jurisdictionCode: string;
  photos: string[];
  vendor: VendorRef | null;
  reportedByName: string | null;
  /**
   * Expenses filed against this job. Non-zero means the cost shown is derived
   * from them rather than typed in, and editing it by hand is refused.
   */
  expenseCount: number;
}

export type WorkOrderIntake = "tenant_app" | "phone" | "whatsapp" | "email" | "walk_in" | "staff";

export interface WorkOrderCommunication {
  id: string;
  kind: "manual" | "notification";
  channel: string;
  direction: "outbound" | "inbound";
  at: string;
  summary: string;
  byName: string | null;
  state: string | null;
  destination: string | null;
  error: string | null;
}

export interface WorkOrderEvent {
  id: string;
  fromStatus: WorkOrderStatus | null;
  toStatus: WorkOrderStatus;
  note: string | null;
  photos: string[];
  occurredAt: string;
  actorName: string | null;
}

export function useWorkOrder(workOrderId: string | undefined) {
  const { session } = useSession();
  return useOrgQuery<{
    workOrder: WorkOrderDetail;
    events: WorkOrderEvent[];
    communications: WorkOrderCommunication[];
  }>(
    opsKeys.workOrder(session?.organisationId ?? "", workOrderId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/work-orders/${workOrderId}`,
    { enabled: Boolean(workOrderId) },
  );
}

/**
 * A tradesperson.
 *
 * `jobsCompleted` and `openJobs` are derived from work orders rather than
 * stored: a counter would drift the first time a job was reopened, and the
 * number an agency uses to decide who to call next has to be true.
 */
export interface VendorRow {
  id: string;
  name: string;
  trade: string;
  phone: string | null;
  email: string | null;
  avatarUrl: string | null;
  active: boolean;
  /** Paired — a rate with no currency is meaningless, so both or neither. */
  rate: Money | null;
  rateUnit: string | null;
  jobsCompleted: number;
  openJobs: number;
}

export function useVendors(enabled = true) {
  const { session } = useSession();
  return useOrgQuery<{ vendors: VendorRow[] }>(
    opsKeys.vendors(session?.organisationId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/vendors`,
    { enabled },
  );
}

export function useAuditLog() {
  const { session } = useSession();
  return useOrgQuery<{ entries: Array<Record<string, unknown>> }>(
    opsKeys.audit(session?.organisationId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/audit`,
    // The audit trail is append-only, so anything already fetched stays true.
    { staleTime: 60_000 },
  );
}

/**
 * Move a work order along, or close it out.
 *
 * Closing requires photographs — the server rejects a close-out without them,
 * so the UI must collect evidence rather than merely encouraging it.
 */
export function useWorkOrderStatus() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; status: WorkOrderStatus },
    ApiError,
    {
      workOrderId: string;
      status: WorkOrderStatus;
      note?: string;
      photos?: string[];
      cost?: Money;
      completedOn?: string;
    }
  >({
    mutationFn: ({ workOrderId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/work-orders/${workOrderId}/status`, {
        method: "POST",
        body,
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: opsKeys.workOrder(orgId, variables.workOrderId),
      });
      void queryClient.invalidateQueries({ queryKey: opsKeys.workOrders(orgId) });
      // Closing a job changes the dashboard's open-work-order count.
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard(orgId) });
    },
  });
}

export function useAssignVendor() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; status: WorkOrderStatus },
    ApiError,
    { workOrderId: string; vendorId: string | null }
  >({
    mutationFn: ({ workOrderId, vendorId }) =>
      apiFetch(`/v1/organisations/${orgId}/work-orders/${workOrderId}/assign`, {
        method: "POST",
        body: { vendorId },
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: opsKeys.workOrder(orgId, variables.workOrderId),
      });
      void queryClient.invalidateQueries({ queryKey: opsKeys.workOrders(orgId) });
    },
  });
}

/** Approve, decline or request more information on an application. */
export function useApplicationDecision() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; status: string },
    ApiError,
    { applicationId: string; decision: "approved" | "declined" | "info_requested"; note?: string }
  >({
    mutationFn: ({ applicationId, decision, note }) =>
      apiFetch(`/v1/organisations/${orgId}/applications/${applicationId}/decision`, {
        method: "POST",
        body: { decision, note },
      }),
    onSuccess: () => {
      // Approving advances the party's stage, so people lists change too.
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

// --------------------------------------------------------------- AI

/**
 * AI FEATURES.
 *
 * Every one of these is a POST to the API. Nothing in the browser calls a
 * model, holds a key, or decides whether a feature is switched on â€” the service
 * reads `ai_settings` and refuses, so a 403 here is the organisation's own
 * setting speaking and should be shown as such rather than retried.
 *
 * Each response carries a `draftId`. Hold onto it: sending the text later ties
 * the message back to the draft it came from and records whether a person
 * edited it first, which is the whole point of the log.
 */

export interface AiDraftResponse {
  draftId: string;
  output: string;
  model: string;
  aiDrafted: true;
}

export type AiTone = "friendly" | "firm" | "final";
export type AiLanguage = "english" | "pidgin";
export type MessageChannel = "in_app" | "email" | "sms" | "whatsapp";

export interface DraftMessageInput {
  tenancyId: string;
  tone: AiTone;
  language: AiLanguage;
  channel: "email" | "sms" | "whatsapp";
}

/**
 * A mutation rather than a query, deliberately.
 *
 * Generating is an ACT â€” it is logged, it is attributable, and "regenerate"
 * must mean regenerate. A cached query would hand back the previous draft after
 * the agent changed the tone, which is the one thing this control must not do.
 */
export function useDraftMessage() {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useMutation<AiDraftResponse, ApiError, DraftMessageInput>({
    mutationFn: (input) =>
      apiFetch(`/v1/organisations/${orgId}/ai/draft-message`, { method: "POST", body: input }),
  });
}

export interface ApplicationSummaryResponse extends AiDraftResponse {
  /** Rendered beneath the summary, always. It comes from the server so that no
   *  screen can show the prose without the line that qualifies it. */
  disclaimer: string;
}

export function useApplicationSummary() {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useMutation<ApplicationSummaryResponse, ApiError, { applicationId: string }>({
    mutationFn: (input) =>
      apiFetch(`/v1/organisations/${orgId}/ai/application-summary`, {
        method: "POST",
        body: input,
      }),
  });
}

export interface TriageResponse extends AiDraftResponse {
  category: string;
  urgency: "low" | "normal" | "high" | "emergency";
  trade: string;
}

export function useMaintenanceTriage() {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useMutation<TriageResponse, ApiError, { workOrderId: string }>({
    mutationFn: (input) =>
      apiFetch(`/v1/organisations/${orgId}/ai/maintenance-triage`, { method: "POST", body: input }),
  });
}

export function useExplainClause() {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useMutation<AiDraftResponse, ApiError, { clause: string; documentId?: string }>({
    mutationFn: (input) =>
      apiFetch(`/v1/organisations/${orgId}/ai/explain-clause`, { method: "POST", body: input }),
  });
}

export function useStatementNotes() {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useMutation<AiDraftResponse, ApiError, { statementId: string }>({
    mutationFn: (input) =>
      apiFetch(`/v1/organisations/${orgId}/ai/statement-notes`, { method: "POST", body: input }),
  });
}

export function useListingDescription() {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useMutation<AiDraftResponse, ApiError, { unitId: string }>({
    mutationFn: (input) =>
      apiFetch(`/v1/organisations/${orgId}/ai/listing-description`, {
        method: "POST",
        body: input,
      }),
  });
}

export interface PortfolioFilter {
  field: string;
  label: string;
  value: string | number | boolean;
}

export interface PortfolioQueryResult {
  filters: PortfolioFilter[];
  explanation: string;
  rows: Array<{
    id: string;
    tenantName: string;
    propertyName: string;
    unitLabel: string | null;
    rent: Money;
    rentCycle: "annual" | "biannual" | "quarterly" | "monthly";
    startDate: string;
    endDate: string;
    status: string;
    daysRemaining: number;
    outstanding: Money;
  }>;
  truncated: boolean;
}

/**
 * Ask the portfolio a question.
 *
 * Two shapes of call, one endpoint: a `question` on the first ask, and the
 * `filters` array on every subsequent narrowing. Sending the filters back is
 * what makes removing a chip actually remove that condition, rather than
 * re-parsing the original sentence and putting it straight back.
 */
export function usePortfolioQuery() {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useMutation<
    PortfolioQueryResult,
    ApiError,
    { question?: string; filters?: PortfolioFilter[] }
  >({
    mutationFn: (input) =>
      apiFetch(`/v1/organisations/${orgId}/ai/portfolio-query`, { method: "POST", body: input }),
  });
}

export interface AiDraftLogEntry {
  id: string;
  feature: string;
  subjectType: string | null;
  subjectId: string | null;
  model: string;
  output: string;
  editedBeforeSend: boolean;
  sentAt: string | null;
  createdAt: string;
  createdByName: string | null;
  sentByName: string | null;
}

export function useAiDrafts(filter?: {
  feature?: string;
  subjectType?: string;
  subjectId?: string;
}) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";
  const query = new URLSearchParams();
  if (filter?.feature) query.set("feature", filter.feature);
  if (filter?.subjectType) query.set("subjectType", filter.subjectType);
  if (filter?.subjectId) query.set("subjectId", filter.subjectId);
  const suffix = query.size > 0 ? `?${query.toString()}` : "";

  return useOrgQuery<{ drafts: AiDraftLogEntry[] }>(
    ["org", orgId, "ai-drafts", suffix],
    (id) => `/v1/organisations/${id}/ai/drafts${suffix}`,
  );
}

/** Records that a draft was sent, and whether it was edited on the way out. */
export function useMarkDraftSent() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, { draftId: string; edited: boolean }>({
    mutationFn: ({ draftId, edited }) =>
      apiFetch(`/v1/organisations/${orgId}/ai/drafts/${draftId}/sent`, {
        method: "POST",
        body: { edited },
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "ai-drafts"] });
    },
  });
}

// --------------------------------------------------------------- messaging

export const messageKeys = {
  conversations: (orgId: string, filter: string) =>
    ["org", orgId, "conversations", filter] as const,
  conversation: (orgId: string, id: string) => ["org", orgId, "conversation", id] as const,
};

export type ConversationKind =
  "tenancy" | "application" | "work_order" | "owner" | "property" | "general";

export interface ConversationParticipant {
  id: string;
  role: "staff" | "tenant" | "owner" | "applicant" | "vendor";
  name: string | null;
  avatarUrl: string | null;
  email?: string | null;
  phone?: string | null;
  lastReadAt?: string | null;
  muted?: boolean;
  isStaff?: boolean;
}

export interface ConversationSummary {
  id: string;
  kind: ConversationKind;
  subject: string;
  status: "open" | "closed";
  propertyId: string | null;
  propertyName: string | null;
  unitLabel: string | null;
  tenancyId: string | null;
  applicationId: string | null;
  workOrderId: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  messageCount: number;
  unreadCount: number;
  participants: ConversationParticipant[];
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  body: string;
  channel: MessageChannel;
  systemNote: boolean;
  attachmentPaths: string[];
  createdAt: string;
  authorName: string | null;
  authorAvatarUrl: string | null;
  authorIsStaff: boolean;
  fromAiDraft: boolean;
  aiDraftEdited: boolean | null;
  mine: boolean;
}

export interface ConversationFilter {
  status?: "open" | "closed" | "all";
  kind?: ConversationKind;
  tenancyId?: string;
  workOrderId?: string;
  applicationId?: string;
  propertyId?: string;
}

export function useConversations(filter: ConversationFilter = {}) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  const query = new URLSearchParams();
  query.set("status", filter.status ?? "open");
  if (filter.kind) query.set("kind", filter.kind);
  if (filter.tenancyId) query.set("tenancyId", filter.tenancyId);
  if (filter.workOrderId) query.set("workOrderId", filter.workOrderId);
  if (filter.applicationId) query.set("applicationId", filter.applicationId);
  if (filter.propertyId) query.set("propertyId", filter.propertyId);
  const suffix = `?${query.toString()}`;

  return useOrgQuery<{ conversations: ConversationSummary[] }>(
    messageKeys.conversations(orgId, suffix),
    (id) => `/v1/organisations/${id}/conversations${suffix}`,
    // An inbox that only updates on a hard refresh is an inbox nobody trusts.
    { staleTime: 15_000 },
  );
}

export interface ConversationDetail {
  conversation: ConversationSummary & {
    workOrderReference: string | null;
    viewerIsParticipant: boolean;
  };
  messages: ChatMessage[];
  participants: ConversationParticipant[];
}

export function useConversation(conversationId: string | undefined) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<ConversationDetail>(
    messageKeys.conversation(orgId, conversationId ?? ""),
    (id) => `/v1/organisations/${id}/conversations/${conversationId}`,
    { enabled: Boolean(conversationId), staleTime: 10_000 },
  );
}

export interface SendMessageInput {
  conversationId: string;
  body: string;
  channel?: MessageChannel;
  aiDraftId?: string;
  aiDraftEdited?: boolean;
  attachmentPaths?: string[];
  sms?: boolean;
}

export function useSendMessage() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; copies?: { email: number; sms: number } },
    ApiError,
    SendMessageInput
  >({
    mutationFn: ({ conversationId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/conversations/${conversationId}/messages`, {
        method: "POST",
        body,
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: messageKeys.conversation(orgId, variables.conversationId),
      });
      // The inbox preview and the unread badges both change.
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "conversations"] });
    },
  });
}

export interface StartConversationInput {
  subject: string;
  kind?: ConversationKind;
  tenancyId?: string;
  applicationId?: string;
  workOrderId?: string;
  propertyId?: string;
  partyIds?: string[];
  userIds?: string[];
  body?: string;
  channel?: MessageChannel;
  aiDraftId?: string;
  sms?: boolean;
}

export function useStartConversation() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, StartConversationInput>({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/conversations`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "conversations"] });
    },
  });
}

export function useMarkConversationRead() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ ok: true }, ApiError, { conversationId: string }>({
    mutationFn: ({ conversationId }) =>
      apiFetch(`/v1/organisations/${orgId}/conversations/${conversationId}/read`, {
        method: "POST",
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "conversations"] });
    },
  });
}

export function useSetConversationStatus() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    { conversationId: string; status: "open" | "closed" }
  >({
    mutationFn: ({ conversationId, status }) =>
      apiFetch(`/v1/organisations/${orgId}/conversations/${conversationId}`, {
        method: "PATCH",
        body: { status },
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: messageKeys.conversation(orgId, variables.conversationId),
      });
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "conversations"] });
    },
  });
}

// --------------------------------------------------------------- documents

export const documentKeys = {
  templates: (orgId: string, filter: string) => ["org", orgId, "doc-templates", filter] as const,
  documents: (orgId: string, filter: string) => ["org", orgId, "documents", filter] as const,
  document: (orgId: string, id: string) => ["org", orgId, "document", id] as const,
};

/**
 * A blank in a template.
 *
 * `source` decides whether the agent is asked at all. "record" values resolve
 * from the tenancy or property and are shown read-only; "entry" values are the
 * ones only a person knows — the inventory, who buys the generator diesel, a
 * negotiated break clause. Asking an agent to retype the rent the system
 * already holds is how a document ends up disagreeing with its own ledger.
 */
export interface TemplateField {
  key: string;
  label: string;
  type: "text" | "textarea" | "date" | "money" | "number" | "select" | "checkbox";
  required: boolean;
  source: "entry" | "record";
  help?: string;
  placeholder?: string;
  options?: string[];
}

/**
 * A clause needing its own initials, matched to a {{initial:key}} marker.
 *
 * Not the same thing as a signature. The signature at the end says "I agree to
 * this document"; initials beside a clause say "I read THIS clause and accepted
 * it", which is what a dispute about that clause actually turns on.
 */
export interface InitialBlock {
  key: string;
  label: string;
  help?: string;
}

export interface SignerRole {
  key: string;
  label: string;
  /** False for a witness: they attest to the signing, not to the terms. */
  initials: boolean;
}

export interface DocumentTemplate {
  id: string;
  jurisdictionCode: string;
  jurisdictionLabel: string | null;
  documentType: string;
  name: string;
  description: string | null;
  body: string;
  variables: string[];
  fields: TemplateField[];
  initialBlocks: InitialBlock[];
  signerRoles: SignerRole[];
  version: number;
  isOverride: boolean;
  /** Resolved from the jurisdiction. A template can never grant itself this. */
  eSignable: boolean;
}

export interface DocumentSignature {
  id: string;
  signerName: string;
  signerEmail: string | null;
  signerRole: string | null;
  signedAt: string | null;
  /** As adopted at signing, uppercased. Null until they sign. */
  initials: string | null;
  method: "typed" | "drawn" | null;
  /** Which clauses they initialled, each with its own timestamp. */
  initialled: Array<{ key: string; at: string }>;
  reminderCount: number;
  lastReminderAt: string | null;
}

export interface DocumentRow {
  id: string;
  documentType: string;
  title: string;
  storagePath: string | null;
  eSignable: boolean;
  signedAt: string | null;
  executedCopyStoragePath: string | null;
  createdAt: string;
  createdByName: string | null;
  templateName: string | null;
  tenancyId: string | null;
  propertyId: string | null;
  applicationId: string | null;
  signatures: DocumentSignature[];
  signedCount: number;
  outstandingCount: number;
}

export function useDocumentTemplates(filter?: { jurisdiction?: string; documentType?: string }) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";
  const query = new URLSearchParams();
  if (filter?.jurisdiction) query.set("jurisdiction", filter.jurisdiction);
  if (filter?.documentType) query.set("documentType", filter.documentType);
  const suffix = query.size > 0 ? `?${query.toString()}` : "";

  return useOrgQuery<{ templates: DocumentTemplate[] }>(
    documentKeys.templates(orgId, suffix),
    (id) => `/v1/organisations/${id}/document-templates${suffix}`,
    { staleTime: 60_000 },
  );
}

export function useDocuments(filter: {
  tenancyId?: string;
  propertyId?: string;
  applicationId?: string;
}) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";
  const query = new URLSearchParams();
  if (filter.tenancyId) query.set("tenancyId", filter.tenancyId);
  if (filter.propertyId) query.set("propertyId", filter.propertyId);
  if (filter.applicationId) query.set("applicationId", filter.applicationId);
  const suffix = query.size > 0 ? `?${query.toString()}` : "";

  return useOrgQuery<{ documents: DocumentRow[] }>(
    documentKeys.documents(orgId, suffix),
    (id) => `/v1/organisations/${id}/documents${suffix}`,
    { enabled: query.size > 0 },
  );
}

export interface DocumentDetail extends DocumentRow {
  renderedBody: string | null;
  fieldValues: Record<string, string>;
  fields: TemplateField[];
  initialBlocks: InitialBlock[];
  signerRoles: SignerRole[];
  /** The caller's own signature slot, or null if they have none. */
  viewerSignatureId: string | null;
  /**
   * False when somebody signed text that has since changed. The API refuses to
   * edit a signed document, so this should never be false — which is exactly
   * why it is worth surfacing rather than assuming.
   */
  signaturesIntact: boolean;
}

export function useDocument(documentId: string | undefined) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<{ document: DocumentDetail }>(
    documentKeys.document(orgId, documentId ?? ""),
    (id) => `/v1/organisations/${id}/documents/${documentId}`,
    { enabled: Boolean(documentId) },
  );
}

export function useDraftDocument() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; eSignable: boolean; renderedBody: string },
    ApiError,
    {
      templateId: string;
      title?: string;
      tenancyId?: string;
      propertyId?: string;
      applicationId?: string;
      /** Answers to the template's own fields, keyed by field key. */
      fieldValues?: Record<string, string>;
      /** Clause-level edits made by hand, which win over everything. */
      overrides?: Record<string, string>;
    }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/documents`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "documents"] });
    },
  });
}

export function useRequestSignatures() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { requested: number },
    ApiError,
    {
      documentId: string;
      signers: Array<{
        name: string;
        email?: string;
        partyId?: string;
        userId?: string;
        /** Matches a key in the template's signerRoles. */
        role?: string;
      }>;
    }
  >({
    mutationFn: ({ documentId, signers }) =>
      apiFetch(`/v1/organisations/${orgId}/documents/${documentId}/signature-requests`, {
        method: "POST",
        body: { signers },
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useSignDocument() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; documentComplete: boolean; signedAt: string },
    ApiError,
    {
      documentId: string;
      signatureId: string;
      typedName: string;
      /** Their adopted initials, as applied to each initial block. */
      initials: string;
      method?: "typed" | "drawn";
      /** Storage path of the drawn signature. Required when method is drawn. */
      signatureImagePath?: string;
      consentTextVersion?: string;
    }
  >({
    mutationFn: ({ documentId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/documents/${documentId}/sign`, {
        method: "POST",
        body,
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: documentKeys.document(orgId, variables.documentId),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

/**
 * Initials one clause.
 *
 * Its own call, per block, deliberately. Every initial carries its own
 * timestamp, and collecting them all in a single action at the end would
 * evidence nothing about whether the clauses were read — which is the entire
 * reason initials exist separately from a signature.
 */
export function useInitialBlock() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { initialled: Array<{ key: string; at: string }> },
    ApiError,
    { documentId: string; signatureId: string; blockKey: string }
  >({
    mutationFn: ({ documentId, signatureId, blockKey }) =>
      apiFetch(`/v1/organisations/${orgId}/documents/${documentId}/initial`, {
        method: "POST",
        body: { signatureId, blockKey },
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: documentKeys.document(orgId, variables.documentId),
      });
    },
  });
}

/**
 * Revises a draft.
 *
 * Sending `fieldValues` RE-RENDERS the body from the template. That is why the
 * answers are stored as data rather than only baked into prose: correcting one
 * figure must never mean retyping an agreement.
 */
export function useUpdateDocument() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    {
      documentId: string;
      title?: string;
      renderedBody?: string;
      fieldValues?: Record<string, string>;
    }
  >({
    mutationFn: ({ documentId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/documents/${documentId}`, {
        method: "PATCH",
        body,
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: documentKeys.document(orgId, variables.documentId),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useRemindSignatory() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { reminderCount: number },
    ApiError,
    { documentId: string; signatureId: string }
  >({
    mutationFn: ({ documentId, signatureId }) =>
      apiFetch(
        `/v1/organisations/${orgId}/documents/${documentId}/signatures/${signatureId}/remind`,
        { method: "POST" },
      ),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

/** The wet-ink path's other half: the scanned executed copy. */
export function useUploadExecutedCopy() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    { documentId: string; storagePath: string; signedOn?: string }
  >({
    mutationFn: ({ documentId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/documents/${documentId}/executed-copy`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useSaveDocumentTemplate() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; version: number },
    ApiError,
    {
      id?: string;
      jurisdictionCode: string;
      documentType: string;
      name: string;
      body: string;
      variables?: string[];
    }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/document-templates`, { method: "PUT", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "doc-templates"] });
    },
  });
}

// --------------------------------------------------------------- inspections

export const inspectionKeys = {
  list: (orgId: string, filter: string) => ["org", orgId, "inspections", filter] as const,
  detail: (orgId: string, id: string) => ["org", orgId, "inspection", id] as const,
  catalogue: () => ["reference", "inspection-checklists"] as const,
};

export interface ChecklistItem {
  key: string;
  label: string;
  ok: boolean | null;
  photoPath: string | null;
  note: string | null;
}

export interface InspectionRow {
  id: string;
  kind: string;
  kindLabel: string;
  scheduledFor: string | null;
  completedAt: string | null;
  note: string | null;
  propertyId: string;
  propertyName: string;
  unitId: string | null;
  unitLabel: string | null;
  tenancyId: string | null;
  tenantName?: string | null;
  inspectorName: string | null;
  checklist: ChecklistItem[];
  itemCount: number;
  answeredCount: number;
  failedCount: number;
  submission: InspectionSubmission;
}

export type SubmissionStatus =
  "not_applicable" | "awaiting" | "overdue" | "on_time" | "late" | "received";

export interface InspectionSubmission {
  dueOn: string | null;
  formPath: string | null;
  photoPaths: string[];
  submittedAt: string | null;
  submittedVia: "tenant_portal" | "whatsapp" | "email" | "in_person" | null;
  status: SubmissionStatus;
  recordedByName?: string | null;
}

export function useInspectionCatalogue() {
  return useQuery<
    {
      checklists: Array<{
        kind: string;
        label: string;
        items: Array<{ key: string; label: string }>;
      }>;
    },
    ApiError
  >({
    queryKey: inspectionKeys.catalogue(),
    queryFn: () => apiFetch("/v1/reference/inspection-checklists"),
    staleTime: 60 * 60 * 1000,
  });
}

export function useInspections(
  filter: {
    propertyId?: string;
    tenancyId?: string;
    unitId?: string;
    status?: "open" | "completed" | "all";
    kind?: string;
  } = {},
) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";
  const query = new URLSearchParams();
  query.set("status", filter.status ?? "all");
  if (filter.propertyId) query.set("propertyId", filter.propertyId);
  if (filter.tenancyId) query.set("tenancyId", filter.tenancyId);
  if (filter.unitId) query.set("unitId", filter.unitId);
  if (filter.kind) query.set("kind", filter.kind);
  const suffix = `?${query.toString()}`;

  return useOrgQuery<{ inspections: InspectionRow[] }>(
    inspectionKeys.list(orgId, suffix),
    (id) => `/v1/organisations/${id}/inspections${suffix}`,
  );
}

export function useInspection(inspectionId: string | undefined) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<{ inspection: InspectionRow }>(
    inspectionKeys.detail(orgId, inspectionId ?? ""),
    (id) => `/v1/organisations/${id}/inspections/${inspectionId}`,
    { enabled: Boolean(inspectionId) },
  );
}

export function useStartInspection() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    {
      kind: string;
      propertyId: string;
      unitId?: string;
      tenancyId?: string;
      scheduledFor?: string;
      checklist?: ChecklistItem[];
    }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/inspections`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "inspections"] });
    },
  });
}

/**
 * Saves one checklist item.
 *
 * Item by item on purpose: this is filled in on a phone, in a stairwell, on a
 * connection that drops. A form that only persists on submit is a form that
 * gets abandoned halfway and re-done.
 */
export function useUpdateInspection() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; checklist: ChecklistItem[] },
    ApiError,
    {
      inspectionId: string;
      item?: Partial<ChecklistItem> & { key: string };
      checklist?: ChecklistItem[];
      note?: string;
    }
  >({
    mutationFn: ({ inspectionId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/inspections/${inspectionId}`, {
        method: "PATCH",
        body,
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: inspectionKeys.detail(orgId, variables.inspectionId),
      });
    },
  });
}

export function useCompleteInspection() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; completedAt: string },
    ApiError,
    { inspectionId: string; note?: string }
  >({
    mutationFn: ({ inspectionId, note }) =>
      apiFetch(`/v1/organisations/${orgId}/inspections/${inspectionId}/complete`, {
        method: "POST",
        body: { note },
      }),
    onSuccess: () => {
      if (!orgId) return;
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "inspection"] });
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "inspections"] });
    },
  });
}

// --------------------------------------------------------------- notifications

export interface NotificationRow {
  id: string;
  alertKey: string;
  channel: "email" | "sms" | "whatsapp" | "in_app";
  state: "queued" | "sending" | "sent" | "failed" | "suppressed";
  subjectType: string;
  subjectId: string;
  destination: string;
  subject: string | null;
  body: string | null;
  scheduledFor: string;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  providerReference: string | null;
  createdAt: string;
  partyName: string | null;
}

/**
 * What was sent about one record.
 *
 * Queued rows are included deliberately. Annual rent schedules its 90/60/30/7
 * reminders months ahead, and seeing "queued for 12 October" is how an agent
 * knows the ladder is set up before it matters.
 */
export function useNotifications(
  filter: {
    subjectType?: string;
    subjectId?: string;
    state?: NotificationRow["state"];
  } = {},
) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";
  const query = new URLSearchParams();
  if (filter.subjectType) query.set("subjectType", filter.subjectType);
  if (filter.subjectId) query.set("subjectId", filter.subjectId);
  if (filter.state) query.set("state", filter.state);
  const suffix = query.size > 0 ? `?${query.toString()}` : "";

  return useOrgQuery<{ notifications: NotificationRow[] }>(
    ["org", orgId, "notifications", suffix],
    (id) => `/v1/organisations/${id}/notifications${suffix}`,
  );
}

export function useNotificationHealth() {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<{
    queued: number;
    failed: number;
    sentToday: number;
    oldestQueuedAt: string | null;
  }>(
    ["org", orgId, "notification-health"],
    (id) => `/v1/organisations/${id}/notifications/health`,
    {
      staleTime: 30_000,
    },
  );
}

export function useRetryNotification() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string; state: string }, ApiError, { notificationId: string }>({
    mutationFn: ({ notificationId }) =>
      apiFetch(`/v1/organisations/${orgId}/notifications/${notificationId}/retry`, {
        method: "POST",
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "notification"] });
    },
  });
}

export function useSuppressNotification() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; state: string },
    ApiError,
    { notificationId: string; reason: string }
  >({
    mutationFn: ({ notificationId, reason }) =>
      apiFetch(`/v1/organisations/${orgId}/notifications/${notificationId}/suppress`, {
        method: "POST",
        body: { reason },
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "notification"] });
    },
  });
}

// --------------------------------------------------------------- portfolio writes

/**
 * CREATING THE PORTFOLIO.
 *
 * Until these existed the product could be read but not set up: there was no
 * way to add a property, a unit or a person except by seeding the database.
 *
 * Every one of them invalidates the whole organisation subtree rather than a
 * narrow key. A new unit changes the property's occupancy tile, its rent roll,
 * the dashboard counts and the tenancy wizard's unit list — enumerating those
 * is how one of them goes stale.
 */

export type PropertyType = "apartment_block" | "detached" | "terrace" | "duplex" | "condo" | "land";
export type UnitStatus = "occupied" | "vacant" | "notice" | "offline";
export type PartyStage = "applicant" | "prospect" | "approved" | "tenant" | "owner" | "vendor";

export interface CreatePropertyInput {
  name: string;
  addressLine: string;
  city: string;
  region: string;
  jurisdictionCode: string;
  propertyType: PropertyType;
  description?: string;
  yearBuilt?: number;
  coverPhotoUrl?: string;
  applicationFeeMode?: "none" | "fixed" | "custom";
  applicationFeeAmount?: string;
  applicationFeeCurrency?: "NGN" | "USD";
  applicationsOpen?: boolean;
}

export function useCreateProperty() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string; applicationSlug: string }, ApiError, CreatePropertyInput>({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/properties`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useUpdateProperty() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    { propertyId: string } & Partial<Omit<CreatePropertyInput, "jurisdictionCode">>
  >({
    mutationFn: ({ propertyId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/properties/${propertyId}`, { method: "PATCH", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useArchiveProperty() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, { propertyId: string }>({
    mutationFn: ({ propertyId }) =>
      apiFetch(`/v1/organisations/${orgId}/properties/${propertyId}/archive`, { method: "POST" }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export interface CreateUnitInput {
  propertyId: string;
  label: string;
  bedrooms?: number;
  bathrooms?: number;
  sizeSqm?: number;
  marketRentAmount: string;
  marketRentCurrency: "NGN" | "USD";
  rentCycle: "annual" | "biannual" | "quarterly" | "monthly";
  amenities?: string[];
  status?: UnitStatus;
}

export function useCreateUnit() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, CreateUnitInput>({
    mutationFn: ({ propertyId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/properties/${propertyId}/units`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useUpdateUnit() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    { unitId: string } & Partial<Omit<CreateUnitInput, "propertyId">>
  >({
    mutationFn: ({ unitId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/units/${unitId}`, { method: "PATCH", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useArchiveUnit() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, { unitId: string }>({
    mutationFn: ({ unitId }) =>
      apiFetch(`/v1/organisations/${orgId}/units/${unitId}/archive`, { method: "POST" }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

/** Attaches an already-uploaded photograph to a property or a unit. */
export function useAttachMedia() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    { propertyId?: string; unitId?: string; storagePath: string; caption?: string }
  >({
    mutationFn: (body) => apiFetch(`/v1/organisations/${orgId}/media`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useAddOwnership() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    { propertyId: string; partyId: string; sharePercent: number; fromDate: string; toDate?: string }
  >({
    mutationFn: ({ propertyId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/properties/${propertyId}/ownerships`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useEndOwnership() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, { ownershipId: string; toDate: string }>({
    mutationFn: ({ ownershipId, toDate }) =>
      apiFetch(`/v1/organisations/${orgId}/ownerships/${ownershipId}/end`, {
        method: "POST",
        body: { toDate },
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export interface CreatePartyInput {
  name: string;
  email?: string;
  phone?: string;
  stage?: PartyStage;
  country?: "NG" | "US";
  reportingCurrency?: "NGN" | "USD";
  employer?: string;
  monthlyIncomeAmount?: string;
  monthlyIncomeCurrency?: "NGN" | "USD";
}

export function useCreateParty() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, CreatePartyInput>({
    mutationFn: (body) => apiFetch(`/v1/organisations/${orgId}/parties`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useUpdateParty() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, { partyId: string } & Partial<CreatePartyInput>>({
    mutationFn: ({ partyId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/parties/${partyId}`, { method: "PATCH", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

// --------------------------------------------------------------- screening and adverse action

/**
 * SCREENING AND ADVERSE ACTION — US JURISDICTIONS ONLY.
 *
 * The most legally consequential corner of the product, and the one where a
 * convenient shortcut is most expensive. Three rules ride on these hooks:
 *
 *   CRITERIA ARE WRITTEN, VERSIONED AND IMMUTABLE. Publishing a change creates
 *   a new version; the old one is closed, not edited. Every decision records
 *   which version it was judged against, and a criteria row rewritten after the
 *   fact would make that record a lie.
 *
 *   ADVERSE ACTION IS NOT ONLY DENIAL. Requiring a co-signer, raising the
 *   deposit, or offering terms worse than advertised all trigger it.
 *
 *   WHERE A CONSUMER REPORT WAS USED THE WORKFLOW IS TWO-STEP: a pre-adverse
 *   notice with a copy of the report and a waiting period, then a final notice.
 */

export interface ScreeningCriteria {
  id: string;
  propertyId: string | null;
  propertyName: string | null;
  version: number;
  body: string;
  incomeMultiple: string | null;
  minimumCreditScore: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  publishedByName: string | null;
  /** True for the version currently in force — the one an open effective_to. */
  isCurrent: boolean;
}

export function useScreeningCriteria(propertyId?: string) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";
  const suffix = propertyId ? `?propertyId=${propertyId}` : "";

  return useOrgQuery<{ criteria: ScreeningCriteria[] }>(
    ["org", orgId, "screening-criteria", propertyId ?? "all"],
    (id) => `/v1/organisations/${id}/screening-criteria${suffix}`,
  );
}

/** Publishing never edits — it closes the version in force and opens a new one. */
export function usePublishScreeningCriteria() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; version: number },
    ApiError,
    {
      propertyId?: string | null;
      body: string;
      incomeMultiple?: string | null;
      minimumCreditScore?: number | null;
    }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/screening-criteria`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) {
        void queryClient.invalidateQueries({ queryKey: ["org", orgId, "screening-criteria"] });
      }
    },
  });
}

export type AdverseActionReason =
  "denial" | "cosigner_required" | "increased_deposit" | "less_favourable_terms";

export interface AdverseAction {
  id: string;
  reason: AdverseActionReason;
  stage: "pre_adverse" | "final";
  consumerReportUsed: boolean;
  reportingAgencyName: string | null;
  reportingAgencyContact: string | null;
  screeningCriteriaId: string | null;
  evidenceNote: string | null;
  deliveredVia: string | null;
  deliveredOn: string | null;
  createdAt: string;
  createdByName: string | null;
}

export function useAdverseActions(applicationId: string | undefined) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<{ actions: AdverseAction[] }>(
    ["org", orgId, "adverse-actions", applicationId ?? ""],
    (id) => `/v1/organisations/${id}/applications/${applicationId}/adverse-actions`,
    { enabled: Boolean(applicationId) },
  );
}

export function useRecordAdverseAction() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; stage: string },
    ApiError,
    {
      applicationId: string;
      reason: AdverseActionReason;
      stage: "pre_adverse" | "final";
      consumerReportUsed: boolean;
      reportingAgencyName?: string | null;
      reportingAgencyContact?: string | null;
      screeningCriteriaId?: string | null;
      evidenceNote?: string | null;
      deliveredVia?: "email" | "post" | "hand" | "sms" | null;
    }
  >({
    mutationFn: ({ applicationId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/applications/${applicationId}/adverse-actions`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      if (orgId) {
        void queryClient.invalidateQueries({ queryKey: ["org", orgId, "adverse-actions"] });
      }
    },
  });
}

// --------------------------------------------------------------- vendors

export interface VendorRecord {
  id: string;
  name: string;
  trade: string;
  phone: string | null;
  email: string | null;
  avatarUrl: string | null;
  rate: Money | null;
  rateUnit: string | null;
  active: boolean;
  jobsCompleted: number;
  openJobs: number;
}

export function useVendorDirectory() {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<{ vendors: VendorRecord[] }>(
    opsKeys.vendors(orgId),
    (id) => `/v1/organisations/${id}/vendors`,
  );
}

export function useSaveVendor() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    {
      name: string;
      trade: string;
      phone?: string;
      email?: string;
      rateAmount?: string;
      rateCurrency?: "NGN" | "USD";
      rateUnit?: string;
    }
  >({
    mutationFn: (body) => apiFetch(`/v1/organisations/${orgId}/vendors`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: opsKeys.vendors(orgId) });
    },
  });
}

/**
 * One vendor, with the job history that answers "have they done this before,
 * and what did it cost".
 *
 * `billed` is grouped BY CURRENCY. A vendor who works Lagos and Houston has two
 * totals and never one — producing a single figure would need a rate, and a
 * rate belongs to a statement rather than to a directory card.
 */
export interface VendorJob {
  id: string;
  reference: string;
  title: string;
  status: WorkOrderStatus;
  urgency: "low" | "normal" | "high" | "emergency";
  reportedOn: string;
  closedAt: string | null;
  cost: Money | null;
  propertyName: string;
  unitLabel: string | null;
}

export interface VendorDetail extends VendorRecord {
  partyId: string | null;
  billed: Array<{ currency: "NGN" | "USD"; amount: string }>;
  createdAt: string;
}

export function useVendor(vendorId: string | undefined) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<{ vendor: VendorDetail; jobs: VendorJob[] }>(
    ["org", orgId, "vendor", vendorId ?? ""],
    (id) => `/v1/organisations/${id}/vendors/${vendorId}`,
    { enabled: Boolean(vendorId) },
  );
}

export function useUpdateVendor() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    {
      vendorId: string;
      name?: string;
      trade?: string;
      phone?: string | null;
      email?: string | null;
      rateAmount?: string | null;
      rateCurrency?: "NGN" | "USD" | null;
      rateUnit?: string | null;
      active?: boolean;
    }
  >({
    mutationFn: ({ vendorId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/vendors/${vendorId}`, { method: "PATCH", body }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({ queryKey: opsKeys.vendors(orgId) });
      void queryClient.invalidateQueries({
        queryKey: ["org", orgId, "vendor", variables.vendorId],
      });
    },
  });
}

/**
 * Records what a job cost, separately from closing it.
 *
 * The invoice usually arrives after the work is done. Passing nulls clears the
 * figure, because an invoice can be wrong and the fix is to remove the number
 * rather than leave one nobody stands behind.
 */
export function useRecordWorkOrderCost() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    { workOrderId: string; amount: string | null; currency: "NGN" | "USD" | null }
  >({
    mutationFn: ({ workOrderId, amount, currency }) =>
      apiFetch(`/v1/organisations/${orgId}/work-orders/${workOrderId}/cost`, {
        method: "POST",
        body: { amount, currency },
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: opsKeys.workOrder(orgId, variables.workOrderId),
      });
      void queryClient.invalidateQueries({ queryKey: opsKeys.workOrders(orgId) });
      void queryClient.invalidateQueries({ queryKey: opsKeys.vendors(orgId) });
    },
  });
}

// --------------------------------------------------------------- accounting

/**
 * EXPENSES, BUDGETS AND REPORTS.
 *
 * The other half of the ledger. Every total here arrives already grouped by
 * currency and already summed in Postgres — never reduce these in the browser.
 * A portfolio holding ₦13,500,000 and $4,600 has two totals, and a `.reduce()`
 * over parsed strings is how a rounding error reaches an owner's remittance.
 */

export const accountingKeys = {
  categories: (orgId: string) => ["org", orgId, "expense-categories"] as const,
  expenses: (orgId: string, filter: string) => ["org", orgId, "expenses", filter] as const,
  incomeStatement: (orgId: string, filter: string) =>
    ["org", orgId, "income-statement", filter] as const,
  rentRoll: (orgId: string) => ["org", orgId, "rent-roll"] as const,
  budgets: (orgId: string, filter: string) => ["org", orgId, "budgets", filter] as const,
};

export interface ExpenseCategory {
  id: string;
  key: string;
  label: string;
  /** Whose cost this usually is. A hint on the form, never a rule. */
  billableDefault: boolean;
  isCustom: boolean;
}

export interface ExpenseRow {
  id: string;
  propertyId: string;
  propertyName: string;
  unitId: string | null;
  unitLabel: string | null;
  categoryId: string;
  categoryKey: string;
  categoryLabel: string;
  workOrderId: string | null;
  workOrderReference: string | null;
  vendorId: string | null;
  vendorName: string | null;
  amount: Money;
  description: string;
  reference: string | null;
  incurredOn: string;
  paidOn: string | null;
  /** True while the agency has not settled it. */
  outstanding: boolean;
  billableToOwner: boolean;
  receiptStoragePath: string | null;
  createdAt: string;
}

export interface CurrencyTotal {
  currency: "NGN" | "USD";
  amount: string;
  count: number;
}

export function useExpenseCategories() {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<{ categories: ExpenseCategory[] }>(
    accountingKeys.categories(orgId),
    (id) => `/v1/organisations/${id}/expense-categories`,
    { staleTime: 300_000 },
  );
}

export function useExpenses(filter: {
  propertyId?: string;
  categoryId?: string;
  workOrderId?: string;
  from?: string;
  to?: string;
  unpaidOnly?: boolean;
}) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";
  const query = new URLSearchParams();
  if (filter.propertyId) query.set("propertyId", filter.propertyId);
  if (filter.categoryId) query.set("categoryId", filter.categoryId);
  if (filter.workOrderId) query.set("workOrderId", filter.workOrderId);
  if (filter.from) query.set("from", filter.from);
  if (filter.to) query.set("to", filter.to);
  if (filter.unpaidOnly) query.set("unpaidOnly", "true");
  const suffix = query.size > 0 ? `?${query.toString()}` : "";

  return useOrgQuery<{
    expenses: ExpenseRow[];
    totals: CurrencyTotal[];
    outstanding: CurrencyTotal[];
  }>(accountingKeys.expenses(orgId, suffix), (id) => `/v1/organisations/${id}/expenses${suffix}`);
}

export interface RecordExpenseInput {
  propertyId: string;
  unitId?: string;
  categoryId: string;
  workOrderId?: string;
  vendorId?: string;
  amount: string;
  currency: "NGN" | "USD";
  description: string;
  reference?: string;
  incurredOn: string;
  paidOn?: string;
  billableToOwner?: boolean;
  receiptStoragePath?: string;
}

export function useRecordExpense() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, RecordExpenseInput>({
    mutationFn: (body) => apiFetch(`/v1/organisations/${orgId}/expenses`, { method: "POST", body }),
    onSuccess: () => {
      // An expense moves the owner statement, the income statement, the budget
      // comparison and possibly a work order's cost. Enumerating those keys is
      // how one of them goes stale.
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export function useUpdateExpense() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    { expenseId: string } & Partial<Omit<RecordExpenseInput, "propertyId" | "currency">>
  >({
    mutationFn: ({ expenseId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/expenses/${expenseId}`, { method: "PATCH", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

/** Behind `payment.void`: removing a cost changes what an owner is paid. */
export function useDeleteExpense() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, { expenseId: string }>({
    mutationFn: ({ expenseId }) =>
      apiFetch(`/v1/organisations/${orgId}/expenses/${expenseId}`, { method: "DELETE" }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

export interface IncomeStatement {
  period: { from: string; to: string };
  income: Array<{ currency: "NGN" | "USD"; amount: string }>;
  expenses: Array<{ currency: "NGN" | "USD"; amount: string; billableAmount: string }>;
  expensesByCategory: Array<{
    categoryKey: string;
    categoryLabel: string;
    currency: "NGN" | "USD";
    amount: string;
    count: number;
  }>;
  /** States the cash-in / accrued-out asymmetry so no screen has to. */
  basis: string;
}

export function useIncomeStatement(filter: { from: string; to: string; propertyId?: string }) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";
  const query = new URLSearchParams({ from: filter.from, to: filter.to });
  if (filter.propertyId) query.set("propertyId", filter.propertyId);
  const suffix = `?${query.toString()}`;

  return useOrgQuery<IncomeStatement>(
    accountingKeys.incomeStatement(orgId, suffix),
    (id) => `/v1/organisations/${id}/reports/income-statement${suffix}`,
  );
}

export interface RentRollRow {
  propertyId: string;
  propertyName: string;
  unitId: string;
  unitLabel: string;
  unitStatus: string;
  tenancyId: string | null;
  tenantName: string | null;
  rent: Money | null;
  rentCycle: "annual" | "biannual" | "quarterly" | "monthly" | null;
  /** Contracted rent scaled to a year, so cycles can be compared. */
  annualised: Money | null;
  startDate: string | null;
  endDate: string | null;
  daysRemaining: number | null;
  outstanding: Money | null;
}

export function useRentRoll() {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<{
    rows: RentRollRow[];
    totals: Array<{ currency: "NGN" | "USD"; annualised: string; tenancyCount: number }>;
  }>(accountingKeys.rentRoll(orgId), (id) => `/v1/organisations/${id}/reports/rent-roll`);
}

export interface BudgetRow {
  id: string;
  propertyId: string | null;
  propertyName: string;
  categoryId: string | null;
  categoryLabel: string;
  periodYear: number;
  periodMonth: number | null;
  budgeted: Money;
  actual: Money;
}

export function useBudgets(filter: { year: number; propertyId?: string }) {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";
  const query = new URLSearchParams({ year: String(filter.year) });
  if (filter.propertyId) query.set("propertyId", filter.propertyId);
  const suffix = `?${query.toString()}`;

  return useOrgQuery<{ budgets: BudgetRow[] }>(
    accountingKeys.budgets(orgId, suffix),
    (id) => `/v1/organisations/${id}/budgets${suffix}`,
  );
}

export function useSaveBudget() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    {
      propertyId?: string | null;
      categoryId?: string | null;
      periodYear: number;
      periodMonth?: number | null;
      amount: string;
      currency: "NGN" | "USD";
      note?: string;
    }
  >({
    mutationFn: (body) => apiFetch(`/v1/organisations/${orgId}/budgets`, { method: "PUT", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

// --------------------------------------------------------------- bulk import

/**
 * BULK IMPORT.
 *
 * Preview and commit take the same body and share one resolver on the server,
 * so what the preview reports is exactly what the commit will do. Neither hook
 * caches: an import is a one-shot act against data that may have moved since
 * the file was chosen.
 */

export interface ImportRowInput {
  rowNumber: number;
  propertyName?: string;
  addressLine?: string;
  city?: string;
  region?: string;
  unitLabel?: string;
  tenantName?: string;
  tenantEmail?: string;
  tenantPhone?: string;
  rentAmount?: string;
  rentCurrency?: string;
  rentCycle?: string;
  startDate?: string;
  endDate?: string;
  /** The PDF's filename as written in the spreadsheet, for matching. */
  agreementFile?: string;
  /** Storage path, once the browser has uploaded it. Commit only. */
  agreementStoragePath?: string;
}

export interface ImportIssue {
  rowNumber: number;
  field: string;
  severity: "error" | "warning";
  message: string;
}

export interface ResolvedImportRow {
  rowNumber: number;
  propertyName: string;
  unitLabel: string;
  tenantName: string;
  rentAmount: string;
  rentCurrency: "NGN" | "USD";
  rentCycle: "annual" | "biannual" | "quarterly" | "monthly";
  startDate: string;
  endDate: string;
  agreementFile: string | null;
  agreementMatched: boolean;
  /** What committing this row would do, per entity. */
  actions: {
    property: "match" | "create" | "blocked";
    unit: "match" | "create" | "blocked";
    party: "match" | "create" | "blocked";
    tenancy: "create" | "blocked";
  };
}

export interface ImportPreview {
  rows: ResolvedImportRow[];
  issues: ImportIssue[];
  summary: {
    total: number;
    ready: number;
    blocked: number;
    propertiesToCreate: number;
    unitsToCreate: number;
    peopleToCreate: number;
    agreementsNamed: number;
  };
}

export function usePreviewImport() {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useMutation<
    ImportPreview,
    ApiError,
    { rows: ImportRowInput[]; jurisdictionCode?: string }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/import/tenancies/preview`, { method: "POST", body }),
  });
}

export function useCommitImport() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    {
      created: {
        properties: number;
        units: number;
        people: number;
        tenancies: number;
        agreements: number;
        charges: number;
        chargesSettledOnMigration: number;
      };
    },
    ApiError,
    { rows: ImportRowInput[]; jurisdictionCode?: string; elapsedRentOutstanding?: boolean }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/import/tenancies/commit`, { method: "POST", body }),
    onSuccess: () => {
      // An import touches properties, units, people, tenancies, the dashboard
      // counts and the rent roll. Enumerating those keys is how one goes stale.
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
    },
  });
}

// --------------------------------------------------------------- payments

export interface ConnectedGateway {
  gateway: "stripe" | "paystack";
  secretKeyHint: string;
  active: boolean;
  connectedAt: string;
}

/**
 * The organisation's own connected gateway accounts.
 *
 * `encryptionConfigured` is surfaced so the settings screen can say WHY
 * connecting is unavailable rather than showing a form that always fails: a
 * deployment with no SECRETS_ENCRYPTION_KEY cannot store a credential at all,
 * and that is a deployment problem, not something an admin can fix by trying
 * again.
 */
export function usePaymentGateways() {
  const { session } = useSession();
  const orgId = session?.organisationId ?? "";

  return useOrgQuery<{ gateways: ConnectedGateway[]; encryptionConfigured: boolean }>(
    ["org", orgId, "payment-gateways"],
    (id) => `/v1/organisations/${id}/payment-gateways`,
    { staleTime: 60_000 },
  );
}

export function useConnectPaymentGateway() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { gateway: string; secretKeyHint: string },
    ApiError,
    {
      gateway: "stripe" | "paystack";
      secretKey: string;
      webhookSecret?: string;
      active?: boolean;
    }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/payment-gateways`, { method: "PUT", body }),
    onSuccess: () => {
      if (orgId) {
        void queryClient.invalidateQueries({ queryKey: ["org", orgId, "payment-gateways"] });
      }
    },
  });
}

/**
 * Starts an online collection and returns somewhere to send the payer.
 *
 * Deliberately NOT invalidating the portal on success. Nothing has been paid
 * yet — the payer has only been handed a redirect, and the money is recorded
 * when the provider's webhook says so. Refreshing the balance here would show
 * a figure that is about to be wrong in one direction or the other.
 */
export function useCollectPayment() {
  const { session } = useSession();
  const orgId = session?.organisationId;

  return useMutation<
    { reference: string; redirectUrl: string; gateway: string },
    ApiError,
    { tenancyId: string; amount: string; currency: "NGN" | "USD" }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/payments/collect`, { method: "POST", body }),
  });
}

/**
 * Invites someone into the organisation.
 *
 * Requires user.invite, which is a step-up permission: in production the API
 * refuses it without a second factor and answers `mfa_required`, so the caller
 * has to surface that rather than treating it as a generic failure.
 *
 * scopePropertyIds omitted or null means unrestricted. An empty array is a
 * member who reaches no property at all, which is a real thing to want and not
 * the same as unrestricted.
 */
export function useInviteMember() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { membershipId: string; userId: string; email: string; invitationSent: boolean },
    ApiError,
    {
      email: string;
      name: string;
      roleKey: string;
      title?: string;
      scopePropertyIds?: string[] | null;
      partyId?: string;
    }
  >({
    mutationFn: (body) => apiFetch(`/v1/organisations/${orgId}/members`, { method: "POST", body }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.members(orgId) });
    },
  });
}

export interface SalesContractSummary {
  id: string;
  reference: string;
  status: "draft" | "reserved" | "exchanged" | "completed" | "cancelled";
  propertyId: string;
  propertyName: string;
  unitId: string | null;
  unitLabel: string | null;
  buyer: { id: string; name: string; email: string | null };
  price: Money;
  contractDate: string;
  completionTarget: string | null;
  completedAt: string | null;
  outstanding: string;
  invoiced: string;
  paid: string;
}

export function useSalesContracts(status?: string) {
  return useOrgQuery<{ contracts: SalesContractSummary[] }>(
    ["sales-contracts", status ?? "all"],
    (orgId) =>
      `/v1/organisations/${orgId}/sales-contracts${status && status !== "all" ? `?status=${status}` : ""}`,
  );
}

export function useSalesContract(contractId: string) {
  return useOrgQuery<{
    contract: SalesContractSummary;
    instalmentPlan: {
      id: string;
      deposit: Money;
      instalmentCount: number;
      frequency: string;
      firstDueDate: string;
      generatedAt: string | null;
    } | null;
    milestones: Array<{
      id: string;
      label: string;
      sequence: number;
      status: string;
      dueDate: string | null;
      completedAt: string | null;
      chargeId: string | null;
    }>;
    charges: Array<{
      id: string;
      label: string;
      kind: string;
      amount: Money;
      dueDate: string;
      allocated: string;
      outstanding: string;
      writtenOff: boolean;
    }>;
  }>(
    ["sales-contract", contractId],
    (orgId) => `/v1/organisations/${orgId}/sales-contracts/${contractId}`,
  );
}

export function useCreateInstalmentPlan(contractId: string) {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; chargesCreated: number },
    ApiError,
    { depositAmount: string; instalmentCount: number; frequency: string; firstDueDate: string }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/sales-contracts/${contractId}/instalment-plan`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: queryKeys.org(orgId) });
      void queryClient.invalidateQueries({ queryKey: ["sales-contract", contractId] });
      void queryClient.invalidateQueries({ queryKey: ["sales-contracts"] });
    },
  });
}

export function useUpdateMilestone(contractId: string) {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string; status: string }, ApiError, { id: string; status: string }>({
    mutationFn: ({ id, status }) =>
      apiFetch(`/v1/organisations/${orgId}/sales-contracts/${contractId}/milestones/${id}`, {
        method: "PATCH",
        body: { status },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sales-contract", contractId] });
    },
  });
}

export function useUpdateSalesContract(contractId: string) {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; status: string },
    ApiError,
    {
      status?: "draft" | "reserved" | "exchanged" | "completed" | "cancelled";
      completionTarget?: string | null;
      notes?: string | null;
    }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/sales-contracts/${contractId}`, {
        method: "PATCH",
        body,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sales-contracts"] });
      void queryClient.invalidateQueries({ queryKey: ["sales-contract", contractId] });
    },
  });
}

export function useAddSaleMilestone(contractId: string) {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    { label: string; sequence: number; dueDate?: string }
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/sales-contracts/${contractId}/milestones`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sales-contract", contractId] });
      void queryClient.invalidateQueries({ queryKey: ["sales-contracts"] });
    },
  });
}

export interface CreateSalesContractInput {
  propertyId: string;
  unitId?: string;
  buyerPartyId: string;
  reference: string;
  priceAmount: string;
  contractDate: string;
  completionTarget?: string;
  notes?: string;
}

export function useCreateSalesContract() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, CreateSalesContractInput>({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/sales-contracts`, { method: "POST", body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sales-contracts"] });
    },
  });
}

export interface RecordSalePaymentInput {
  amount: string;
  receivedOn: string;
  method: "card" | "transfer" | "cash" | "ussd" | "pos" | "ach";
  reference: string;
  note?: string;
}

export function useRecordSalePayment(contractId: string) {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; allocated: number; unallocated: string },
    ApiError,
    RecordSalePaymentInput
  >({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/sales-contracts/${contractId}/payments`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["sales-contract", contractId] });
      void queryClient.invalidateQueries({ queryKey: ["sales-contracts"] });
    },
  });
}

// --------------------------------------------------------------- review additions

export function useSetBackgroundCheck() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; status: BackgroundCheckStatus; updatedAt: string },
    ApiError,
    { applicationId: string; status: BackgroundCheckStatus }
  >({
    mutationFn: ({ applicationId, status }) =>
      apiFetch(`/v1/organisations/${orgId}/applications/${applicationId}/background-check`, {
        method: "POST",
        body: { status },
      }),
    onSuccess: () => {
      if (orgId) {
        void queryClient.invalidateQueries({ queryKey: ["org", orgId, "application"] });
        void queryClient.invalidateQueries({ queryKey: ["org", orgId, "applications"] });
      }
    },
  });
}

export interface CreateWorkOrderInput {
  propertyId: string;
  unitId?: string;
  title: string;
  description?: string;
  category?: string;
  urgency?: "low" | "normal" | "high" | "emergency";
  vendorId?: string;
  reportedByPartyId?: string;
  photoPaths?: string[];
  intakeChannel: Exclude<WorkOrderIntake, "tenant_app">;
  reportedAt?: string;
}

export function useCreateWorkOrder() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string; reference: string }, ApiError, CreateWorkOrderInput>({
    mutationFn: (body) =>
      apiFetch(`/v1/organisations/${orgId}/work-orders`, { method: "POST", body }),
    onSuccess: () => {
      if (!orgId) return;
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "work-orders"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard(orgId) });
    },
  });
}

export function useLogWorkOrderContact() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string },
    ApiError,
    {
      workOrderId: string;
      channel: "phone" | "whatsapp" | "sms" | "email" | "in_person";
      direction: "outbound" | "inbound";
      contactedAt: string;
      summary: string;
    }
  >({
    mutationFn: ({ workOrderId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/work-orders/${workOrderId}/contacts`, {
        method: "POST",
        body,
      }),
    onSuccess: (_result, variables) => {
      if (orgId) {
        void queryClient.invalidateQueries({
          queryKey: opsKeys.workOrder(orgId, variables.workOrderId),
        });
      }
    },
  });
}

export function useSetWorkOrderCompletedOn() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; completedOn: string },
    ApiError,
    { workOrderId: string; completedOn: string }
  >({
    mutationFn: ({ workOrderId, completedOn }) =>
      apiFetch(`/v1/organisations/${orgId}/work-orders/${workOrderId}/completed-on`, {
        method: "POST",
        body: { completedOn },
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: opsKeys.workOrder(orgId, variables.workOrderId),
      });
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "work-orders"] });
    },
  });
}

export function useRecordInspectionSubmission() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; status: SubmissionStatus },
    ApiError,
    {
      inspectionId: string;
      formPath: string;
      photoPaths: string[];
      submittedVia: "whatsapp" | "email" | "in_person";
      submittedOn: string;
    }
  >({
    mutationFn: ({ inspectionId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/inspections/${inspectionId}/submission`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      if (!orgId) return;
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "inspection"] });
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "inspections"] });
    },
  });
}

export function useSubmitConditionReport() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; status: SubmissionStatus },
    ApiError,
    { inspectionId: string; formPath: string; photoPaths: string[] }
  >({
    mutationFn: ({ inspectionId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/portal/condition-reports/${inspectionId}`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "portal"] });
    },
  });
}

export interface InboundApplicationEmail {
  id: string;
  fromAddress: string;
  fromName: string | null;
  subject: string;
  body: string;
  attachmentPaths: string[];
  receivedAt: string;
  status: "new" | "converted" | "dismissed";
  applicationId: string | null;
  handledAt: string | null;
  handledByName: string | null;
}

export function useInboundApplications(status: "new" | "converted" | "dismissed" | "all" = "new") {
  const { session } = useSession();
  return useOrgQuery<{ emails: InboundApplicationEmail[]; available: boolean }>(
    ["org", session?.organisationId ?? "", "inbound-applications", status],
    (orgId) => `/v1/organisations/${orgId}/inbound-applications?status=${status}`,
  );
}

export function useConvertInboundApplication() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { applicationId: string },
    ApiError,
    { emailId: string; propertyId: string; unitId?: string; name: string; phone?: string }
  >({
    mutationFn: ({ emailId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/inbound-applications/${emailId}/convert`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      if (!orgId) return;
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "inbound-applications"] });
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "applications"] });
    },
  });
}

export function useDismissInboundApplication() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ id: string }, ApiError, { emailId: string }>({
    mutationFn: ({ emailId }) =>
      apiFetch(`/v1/organisations/${orgId}/inbound-applications/${emailId}/dismiss`, {
        method: "POST",
      }),
    onSuccess: () => {
      if (orgId) {
        void queryClient.invalidateQueries({ queryKey: ["org", orgId, "inbound-applications"] });
      }
    },
  });
}

export function useInboundEmailSettings() {
  const { session } = useSession();
  return useOrgQuery<{ configured: boolean }>(
    ["org", session?.organisationId ?? "", "inbound-email"],
    (orgId) => `/v1/organisations/${orgId}/inbound-email`,
  );
}

export function useRotateInboundEmail() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<{ webhookPath: string }, ApiError, void>({
    mutationFn: () =>
      apiFetch(`/v1/organisations/${orgId}/inbound-email/rotate`, { method: "POST" }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: ["org", orgId, "inbound-email"] });
    },
  });
}

export type ScreeningStatus = "requested" | "pending" | "complete" | "cancelled" | "error";
export type ScreeningOutcome = "clear" | "consider" | "not_available";

export interface ReportingAgency {
  name: string;
  contact: string;
}

export interface ScreeningRow {
  id: string;
  provider: string;
  purpose: "tenant" | "employment";
  status: ScreeningStatus;
  result: ScreeningOutcome | null;
  providerUrl: string | null;
  reportReference: string | null;
  requestedAt: string;
  completedAt: string | null;
  lastError: string | null;
  requestedByName: string | null;
  agency: ReportingAgency;
}

export interface IncomeVerificationRow {
  id: string;
  provider: string;
  status: "pending" | "verified" | "unavailable" | "error";
  amount: Money | null;
  cadence: "monthly" | "annual" | null;
  employerName: string | null;
  confidence: string | null;
  checkedAt: string | null;
  consentGiven: boolean;
  lastError: string | null;
}

export function useApplicationScreening(applicationId: string | undefined) {
  const { session } = useSession();
  return useOrgQuery<{ screenings: ScreeningRow[]; income: IncomeVerificationRow[] }>(
    ["org", session?.organisationId ?? "", "screening", applicationId ?? ""],
    (orgId) => `/v1/organisations/${orgId}/applications/${applicationId}/screening`,
    { enabled: Boolean(applicationId) },
  );
}

export function useOrderScreening() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; provider: string; status: string; providerUrl: string | null },
    ApiError,
    { applicationId: string; packageKey?: string }
  >({
    mutationFn: ({ applicationId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/applications/${applicationId}/screening`, {
        method: "POST",
        body,
      }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      void queryClient.invalidateQueries({
        queryKey: ["org", orgId, "screening", variables.applicationId],
      });
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "application"] });
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "applications"] });
    },
  });
}

export function useOrderVendorScreening() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { id: string; provider: string; status: string; providerUrl: string | null },
    ApiError,
    { vendorId: string; packageKey?: string }
  >({
    mutationFn: ({ vendorId, ...body }) =>
      apiFetch(`/v1/organisations/${orgId}/vendors/${vendorId}/screening`, {
        method: "POST",
        body,
      }),
    onSuccess: () => {
      if (orgId) void queryClient.invalidateQueries({ queryKey: opsKeys.vendors(orgId) });
    },
  });
}

export function useRefreshScreening() {
  const { session } = useSession();
  const queryClient = useQueryClient();
  const orgId = session?.organisationId;

  return useMutation<
    { status: string; result: string | null },
    ApiError,
    { screeningId: string; applicationId?: string }
  >({
    mutationFn: ({ screeningId }) =>
      apiFetch(`/v1/organisations/${orgId}/screening/${screeningId}/refresh`, { method: "POST" }),
    onSuccess: (_result, variables) => {
      if (!orgId) return;
      if (variables.applicationId) {
        void queryClient.invalidateQueries({
          queryKey: ["org", orgId, "screening", variables.applicationId],
        });
      }
      void queryClient.invalidateQueries({ queryKey: ["org", orgId, "application"] });
    },
  });
}

export interface ProviderStatus {
  screening: Array<{
    key: string;
    name: string;
    configured: boolean;
    purposes: string[];
    environment: string | null;
    note: string | null;
  }>;
  income: {
    configured: boolean;
    provider: string;
    environment: string;
    note: string | null;
  };
  messaging: {
    smsConfigured: boolean;
    whatsappConfigured: boolean;
    emailConfigured: boolean;
    note: string | null;
  };
}

export function useProviderStatus() {
  const { session } = useSession();
  return useOrgQuery<ProviderStatus>(
    ["org", session?.organisationId ?? "", "providers"],
    (orgId) => `/v1/organisations/${orgId}/providers`,
  );
}

export interface PlatformOrganisation {
  id: string;
  slug: string;
  name: string;
  legalName: string;
  country: "NG" | "US";
  reportingCurrency: "NGN" | "USD";
  supportEmail: string | null;
  supportPhone: string | null;
  jurisdictions: string[];
  memberCount: number;
  propertyCount: number;
  tenancyCount: number;
  licenceExpiresOn: string | null;
  licenceNumber: string | null;
  archivedAt: string | null;
  createdAt: string;
}

export function usePlatformStatus() {
  const { session } = useSession();
  return useQuery<{ platformAdmin: boolean }, ApiError>({
    queryKey: ["platform", "me", session?.organisationId ?? ""],
    queryFn: () => apiFetch("/v1/platform/me"),
    enabled: Boolean(session),
    staleTime: 5 * 60_000,
  });
}

export function usePlatformOrganisations(enabled: boolean) {
  return useQuery<{ organisations: PlatformOrganisation[] }, ApiError>({
    queryKey: ["platform", "organisations"],
    queryFn: () => apiFetch("/v1/platform/organisations"),
    enabled,
  });
}

export interface PlatformAuditEntry {
  id: string;
  action: string;
  detail: Record<string, unknown>;
  occurredAt: string;
  organisationId: string | null;
  organisationName: string | null;
  actorName: string | null;
}

export function usePlatformAudit(enabled: boolean) {
  return useQuery<{ entries: PlatformAuditEntry[] }, ApiError>({
    queryKey: ["platform", "audit"],
    queryFn: () => apiFetch("/v1/platform/audit?limit=50"),
    enabled,
  });
}

export interface CreateOrganisationInput {
  name: string;
  legalName?: string;
  slug?: string;
  country: "NG" | "US";
  reportingCurrency: "NGN" | "USD";
  jurisdictions: string[];
  supportEmail?: string;
  supportPhone?: string;
  adminName: string;
  adminEmail: string;
}

export function useCreateOrganisation() {
  const queryClient = useQueryClient();
  return useMutation<
    { organisationId: string; slug: string; adminUserId: string; invitationSent: boolean },
    ApiError,
    CreateOrganisationInput
  >({
    mutationFn: (body) => apiFetch("/v1/platform/organisations", { method: "POST", body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["platform", "organisations"] });
      void queryClient.invalidateQueries({ queryKey: ["platform", "audit"] });
    },
  });
}

export function useIncomeLinkToken() {
  return useMutation<
    { linkToken: string; expiresAt: string; provider: string },
    ApiError,
    { applicationId: string; resumeToken: string }
  >({
    mutationFn: ({ applicationId, resumeToken }) =>
      publicFetch(`/v1/public/applications/${applicationId}/income/link`, {
        method: "POST",
        body: { resumeToken },
      }),
  });
}

export function useExchangeIncomeToken() {
  return useMutation<
    {
      status: string;
      amount: string | null;
      currency: string | null;
      employerName: string | null;
    },
    ApiError,
    { applicationId: string; resumeToken: string; publicToken: string }
  >({
    mutationFn: ({ applicationId, resumeToken, publicToken }) =>
      publicFetch(`/v1/public/applications/${applicationId}/income/exchange`, {
        method: "POST",
        body: { resumeToken, publicToken, consentGiven: true },
      }),
  });
}
