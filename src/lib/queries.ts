import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { apiFetch, ApiError } from "@/lib/api-client";
import { useSession } from "@/lib/session-context";
import type { RentTimelineSegment } from "@/components/kit/RentTimeline";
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
  collectedThisMonth: Array<{ currency: "NGN" | "USD"; amount: string }>;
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

export function useTenancy(tenancyId: string | undefined) {
  const { session } = useSession();
  return useOrgQuery<{
    tenancy: Record<string, unknown>;
    charges: TenancyCharge[];
    payments: Array<Record<string, unknown>>;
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

export function useParties(stage?: string) {
  const { session } = useSession();
  return useOrgQuery<{ parties: Array<Record<string, unknown>> }>(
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
export function useFxRates() {
  return useQuery({
    queryKey: ["reference", "fx-rates"],
    queryFn: () => apiFetch<{ rates: FxRate[] }>("/v1/reference/fx-rates"),
    staleTime: 30 * 60_000,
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
  cost: Money | null;
  propertyId: string;
  propertyName: string;
  unitId: string | null;
  unitLabel: string | null;
  jurisdictionCode: string;
  photos: string[];
  vendor: VendorRef | null;
  reportedByName: string | null;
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
  }>(
    opsKeys.workOrder(session?.organisationId ?? "", workOrderId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/work-orders/${workOrderId}`,
    { enabled: Boolean(workOrderId) },
  );
}

export function useVendors() {
  const { session } = useSession();
  return useOrgQuery<{ vendors: Array<Record<string, unknown>> }>(
    opsKeys.vendors(session?.organisationId ?? ""),
    (orgId) => `/v1/organisations/${orgId}/vendors`,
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
