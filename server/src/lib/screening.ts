import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../env.js";
import { badRequest, forbidden, internal } from "./errors.js";

export type ScreeningProviderKey = "checkr" | "rentprep" | "mock";
export type ScreeningPurpose = "tenant" | "employment";
export type ScreeningSubject = "applicant" | "vendor" | "staff";
export type ScreeningStatus = "requested" | "pending" | "complete" | "cancelled" | "error";
export type ScreeningResult = "clear" | "consider" | "not_available";

export interface ScreeningSubjectDetails {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | undefined;
  workLocationState?: string | undefined;
  workLocationCountry?: string | undefined;
}

export interface ScreeningOrderRequest {
  purpose: ScreeningPurpose;
  subjectKind: ScreeningSubject;
  subject: ScreeningSubjectDetails;
  packageKey: string;
  idempotencyKey: string;
}

export interface ScreeningOrder {
  provider: string;
  providerReference: string;
  status: ScreeningStatus;
  result: ScreeningResult | null;
  providerUrl: string | null;
}

export interface ScreeningEvent {
  providerReference: string;
  status: ScreeningStatus;
  result: ScreeningResult | null;
  reportReference: string | null;
  providerUrl: string | null;
  occurredAt: string;
}

export interface ReportingAgency {
  name: string;
  contact: string;
}

export interface ScreeningProvider {
  readonly key: ScreeningProviderKey;
  readonly name: string;
  readonly agency: ReportingAgency;
  readonly supportedPurposes: readonly ScreeningPurpose[];
  order(request: ScreeningOrderRequest): Promise<ScreeningOrder>;
  fetch(providerReference: string): Promise<ScreeningEvent>;
  verifyWebhook(rawBody: string, signature: string | undefined): boolean;
  parseWebhook(rawBody: string): ScreeningEvent | null;
}

const CHECKR_STATUS: Record<string, ScreeningStatus> = {
  pending: "pending",
  complete: "complete",
  consider: "complete",
  clear: "complete",
  suspended: "error",
  dispute: "pending",
  canceled: "cancelled",
  cancelled: "cancelled",
};

const CHECKR_RESULT: Record<string, ScreeningResult> = {
  clear: "clear",
  consider: "consider",
};

function toResult(value: unknown): ScreeningResult | null {
  if (typeof value !== "string") return null;
  return CHECKR_RESULT[value.toLowerCase()] ?? null;
}

export class CheckrProvider implements ScreeningProvider {
  readonly key = "checkr" as const;
  readonly name = "Checkr";
  readonly agency: ReportingAgency = {
    name: "Checkr, Inc.",
    contact:
      "Checkr, Inc., One Montgomery Street, Suite 2000, San Francisco, CA 94104. support@checkr.com, +1 844-824-3257, https://checkr.com/consumer-reports",
  };

  readonly supportedPurposes: readonly ScreeningPurpose[];

  constructor(
    private readonly apiKey: string,
    private readonly webhookSecret: string,
    private readonly baseUrl: string,
    tenantScreeningApproved: boolean,
  ) {
    this.supportedPurposes = tenantScreeningApproved
      ? (["employment", "tenant"] as const)
      : (["employment"] as const);
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      authorization: `Basic ${Buffer.from(`${this.apiKey}:`).toString("base64")}`,
      "content-type": "application/json",
      ...extra,
    };
  }

  private async request<T>(
    path: string,
    init: { method: string; body?: unknown; idempotencyKey?: string },
  ): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: init.method,
      headers: this.headers(init.idempotencyKey ? { "Idempotency-Key": init.idempotencyKey } : {}),
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(20_000),
    });

    const text = await response.text();
    if (!response.ok) {
      throw internal(`Checkr refused the request (${response.status}).`, text.slice(0, 500));
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  async order(request: ScreeningOrderRequest): Promise<ScreeningOrder> {
    if (!this.supportedPurposes.includes(request.purpose)) {
      throw forbidden(
        "This Checkr account is approved for employment screening only. Screening a rental " +
          "applicant with it would use an employment-purpose consumer report to decide a " +
          "tenancy, which the FCRA does not permit. Set CHECKR_TENANT_SCREENING_APPROVED " +
          "once Checkr has approved tenant screening on the account.",
      );
    }

    const candidate = await this.request<{ id: string }>("/candidates", {
      method: "POST",
      idempotencyKey: `${request.idempotencyKey}-candidate`,
      body: {
        first_name: request.subject.firstName,
        last_name: request.subject.lastName,
        email: request.subject.email,
        ...(request.subject.phone ? { phone: request.subject.phone } : {}),
      },
    });

    const invitation = await this.request<{
      id: string;
      status?: string;
      invitation_url?: string;
      report_id?: string;
    }>("/invitations", {
      method: "POST",
      idempotencyKey: `${request.idempotencyKey}-invitation`,
      body: {
        candidate_id: candidate.id,
        package: request.packageKey,
        work_locations: [
          {
            country: request.subject.workLocationCountry ?? "US",
            ...(request.subject.workLocationState
              ? { state: request.subject.workLocationState }
              : {}),
          },
        ],
      },
    });

    return {
      provider: this.name,
      providerReference: invitation.id,
      status: "requested",
      result: null,
      providerUrl: invitation.invitation_url ?? null,
    };
  }

  async fetch(providerReference: string): Promise<ScreeningEvent> {
    const invitation = await this.request<{
      id: string;
      status?: string;
      report_id?: string | null;
    }>(`/invitations/${encodeURIComponent(providerReference)}`, { method: "GET" });

    if (!invitation.report_id) {
      return {
        providerReference,
        status: invitation.status === "expired" ? "cancelled" : "requested",
        result: null,
        reportReference: null,
        providerUrl: null,
        occurredAt: new Date().toISOString(),
      };
    }

    const report = await this.request<{ id: string; status?: string; result?: string }>(
      `/reports/${encodeURIComponent(invitation.report_id)}`,
      { method: "GET" },
    );

    return {
      providerReference,
      status: CHECKR_STATUS[String(report.status)] ?? "pending",
      result: toResult(report.result),
      reportReference: report.id,
      providerUrl: null,
      occurredAt: new Date().toISOString(),
    };
  }

  verifyWebhook(rawBody: string, signature: string | undefined): boolean {
    if (!signature) return false;
    const expected = createHmac("sha256", this.webhookSecret).update(rawBody).digest("hex");
    const given = Buffer.from(signature.trim(), "utf8");
    const mine = Buffer.from(expected, "utf8");
    if (given.length !== mine.length) return false;
    return timingSafeEqual(given, mine);
  }

  parseWebhook(rawBody: string): ScreeningEvent | null {
    const payload = JSON.parse(rawBody) as {
      type?: string;
      data?: { object?: Record<string, unknown> };
    };
    const object = payload.data?.object;
    if (!object) return null;

    const invitationId =
      typeof object["invitation_id"] === "string"
        ? object["invitation_id"]
        : typeof object["id"] === "string" && String(payload.type).startsWith("invitation")
          ? object["id"]
          : null;
    if (!invitationId) return null;

    const status = String(payload.type).startsWith("report")
      ? (CHECKR_STATUS[String(object["status"])] ?? "pending")
      : "requested";

    return {
      providerReference: invitationId,
      status,
      result: toResult(object["result"]),
      reportReference: typeof object["id"] === "string" ? object["id"] : null,
      providerUrl: null,
      occurredAt: new Date().toISOString(),
    };
  }
}

export class RentPrepProvider implements ScreeningProvider {
  readonly key = "rentprep" as const;
  readonly name = "RentPrep";
  readonly agency: ReportingAgency = {
    name: "RentPrep",
    contact:
      "RentPrep, 5500 Main Street, Suite 300, Williamsville, NY 14221. support@rentprep.com, +1 888-928-2042, https://rentprep.com",
  };
  readonly supportedPurposes: readonly ScreeningPurpose[] = ["tenant"] as const;

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string,
    private readonly webhookSecret: string | null,
  ) {}

  private async request<T>(path: string, init: { method: string; body?: unknown }): Promise<T> {
    const response = await fetch(`${this.baseUrl.replace(/\/$/, "")}${path}`, {
      method: init.method,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(20_000),
    });

    const text = await response.text();
    if (!response.ok) {
      throw internal(`RentPrep refused the request (${response.status}).`, text.slice(0, 500));
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  async order(request: ScreeningOrderRequest): Promise<ScreeningOrder> {
    if (request.purpose !== "tenant") {
      throw forbidden("RentPrep screens rental applicants only.");
    }

    const created = await this.request<Record<string, unknown>>("/orders", {
      method: "POST",
      body: {
        external_id: request.idempotencyKey,
        package: request.packageKey,
        applicant: {
          first_name: request.subject.firstName,
          last_name: request.subject.lastName,
          email: request.subject.email,
          ...(request.subject.phone ? { phone: request.subject.phone } : {}),
        },
      },
    });

    return mapRentPrepOrder(created);
  }

  async fetch(providerReference: string): Promise<ScreeningEvent> {
    const found = await this.request<Record<string, unknown>>(
      `/orders/${encodeURIComponent(providerReference)}`,
      { method: "GET" },
    );
    return mapRentPrepEvent(found, providerReference);
  }

  verifyWebhook(rawBody: string, signature: string | undefined): boolean {
    if (!this.webhookSecret) return false;
    if (!signature) return false;
    const expected = createHmac("sha256", this.webhookSecret).update(rawBody).digest("hex");
    const given = Buffer.from(signature.trim(), "utf8");
    const mine = Buffer.from(expected, "utf8");
    if (given.length !== mine.length) return false;
    return timingSafeEqual(given, mine);
  }

  parseWebhook(rawBody: string): ScreeningEvent | null {
    const payload = JSON.parse(rawBody) as Record<string, unknown>;
    const reference =
      typeof payload["order_id"] === "string"
        ? payload["order_id"]
        : typeof payload["id"] === "string"
          ? payload["id"]
          : null;
    if (!reference) return null;
    return mapRentPrepEvent(payload, reference);
  }
}

const RENTPREP_STATUS: Record<string, ScreeningStatus> = {
  received: "requested",
  processing: "pending",
  pending: "pending",
  in_progress: "pending",
  complete: "complete",
  completed: "complete",
  cancelled: "cancelled",
  canceled: "cancelled",
  failed: "error",
};

const RENTPREP_RESULT: Record<string, ScreeningResult> = {
  pass: "clear",
  clear: "clear",
  approved: "clear",
  review: "consider",
  consider: "consider",
  fail: "consider",
  declined: "consider",
};

export function mapRentPrepOrder(payload: Record<string, unknown>): ScreeningOrder {
  const reference =
    typeof payload["id"] === "string"
      ? payload["id"]
      : typeof payload["order_id"] === "string"
        ? payload["order_id"]
        : null;
  if (!reference) {
    throw internal("RentPrep did not return an order reference.");
  }
  return {
    provider: "RentPrep",
    providerReference: reference,
    status: RENTPREP_STATUS[String(payload["status"] ?? "received")] ?? "requested",
    result: RENTPREP_RESULT[String(payload["result"] ?? "")] ?? null,
    providerUrl: typeof payload["report_url"] === "string" ? payload["report_url"] : null,
  };
}

export function mapRentPrepEvent(
  payload: Record<string, unknown>,
  providerReference: string,
): ScreeningEvent {
  return {
    providerReference,
    status: RENTPREP_STATUS[String(payload["status"] ?? "")] ?? "pending",
    result: RENTPREP_RESULT[String(payload["result"] ?? "")] ?? null,
    reportReference:
      typeof payload["report_id"] === "string" ? payload["report_id"] : providerReference,
    providerUrl: typeof payload["report_url"] === "string" ? payload["report_url"] : null,
    occurredAt: new Date().toISOString(),
  };
}

export class MockScreeningProvider implements ScreeningProvider {
  readonly key = "mock" as const;
  readonly name = "Screening (mock)";
  readonly agency: ReportingAgency = {
    name: "Screening (mock)",
    contact: "No report was ordered. This is a development placeholder.",
  };
  readonly supportedPurposes: readonly ScreeningPurpose[] = ["tenant", "employment"] as const;

  async order(request: ScreeningOrderRequest): Promise<ScreeningOrder> {
    return {
      provider: this.name,
      providerReference: `MOCK-${createHash("sha256")
        .update(request.idempotencyKey)
        .digest("hex")
        .slice(0, 16)
        .toUpperCase()}`,
      status: "pending",
      result: null,
      providerUrl: null,
    };
  }

  async fetch(providerReference: string): Promise<ScreeningEvent> {
    const digest = createHash("sha256").update(providerReference).digest();
    const consider = digest[0]! % 4 === 0;
    return {
      providerReference,
      status: "complete",
      result: consider ? "consider" : "clear",
      reportReference: providerReference,
      providerUrl: null,
      occurredAt: new Date().toISOString(),
    };
  }

  verifyWebhook(): boolean {
    return false;
  }

  parseWebhook(): ScreeningEvent | null {
    return null;
  }
}

export function screeningProvider(key: ScreeningProviderKey): ScreeningProvider {
  if (key === "checkr") {
    if (!env.CHECKR_API_KEY || !env.CHECKR_WEBHOOK_SECRET) {
      throw badRequest("Checkr is not configured on this deployment.");
    }
    return new CheckrProvider(
      env.CHECKR_API_KEY,
      env.CHECKR_WEBHOOK_SECRET,
      env.checkrBaseUrl,
      env.CHECKR_TENANT_SCREENING_APPROVED,
    );
  }

  if (key === "rentprep") {
    if (!env.RENTPREP_API_KEY || !env.RENTPREP_BASE_URL) {
      throw badRequest("RentPrep is not configured on this deployment.");
    }
    return new RentPrepProvider(
      env.RENTPREP_API_KEY,
      env.RENTPREP_BASE_URL,
      env.RENTPREP_WEBHOOK_SECRET ?? null,
    );
  }

  return new MockScreeningProvider();
}

export function providerForPurpose(purpose: ScreeningPurpose): ScreeningProviderKey {
  if (purpose === "tenant") {
    if (env.RENTPREP_API_KEY && env.RENTPREP_BASE_URL) return "rentprep";
    if (env.CHECKR_API_KEY && env.CHECKR_TENANT_SCREENING_APPROVED) return "checkr";
    return "mock";
  }
  if (env.CHECKR_API_KEY) return "checkr";
  return "mock";
}

export function configuredScreeningProviders(): Array<{
  key: ScreeningProviderKey;
  name: string;
  configured: boolean;
  purposes: readonly ScreeningPurpose[];
  environment: string | null;
  note: string | null;
}> {
  const checkrConfigured = Boolean(env.CHECKR_API_KEY && env.CHECKR_WEBHOOK_SECRET);
  const rentprepConfigured = Boolean(env.RENTPREP_API_KEY && env.RENTPREP_BASE_URL);

  return [
    {
      key: "rentprep",
      name: "RentPrep",
      configured: rentprepConfigured,
      purposes: ["tenant"],
      environment: rentprepConfigured ? "partner" : null,
      note: rentprepConfigured
        ? null
        : "Set RENTPREP_API_KEY and RENTPREP_BASE_URL to screen rental applicants.",
    },
    {
      key: "checkr",
      name: "Checkr",
      configured: checkrConfigured,
      purposes: env.CHECKR_TENANT_SCREENING_APPROVED
        ? (["employment", "tenant"] as const)
        : (["employment"] as const),
      environment: checkrConfigured ? env.CHECKR_ENVIRONMENT : null,
      note: !checkrConfigured
        ? "Set CHECKR_API_KEY and CHECKR_WEBHOOK_SECRET to screen vendors and staff."
        : env.CHECKR_TENANT_SCREENING_APPROVED
          ? null
          : "Approved for employment purpose only. Rental applicants are refused until Checkr approves tenant screening on this account and CHECKR_TENANT_SCREENING_APPROVED is set.",
    },
  ];
}
