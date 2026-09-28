import { getAccessToken, supabase } from "./supabase";

/**
 * The single door to the backend.
 *
 * Everything the app reads or writes goes through here, for three reasons:
 *
 *   - one place attaches the bearer token, so no call site can forget it;
 *   - one place turns the API's error envelope into a typed ApiError, so
 *     components branch on a code rather than parsing messages;
 *   - one place handles a 401 by clearing the session, so an expired token
 *     lands on the sign-in screen instead of an infinite spinner.
 */

const baseUrl = (import.meta.env["VITE_API_URL"] ?? "http://localhost:3001").replace(/\/$/, "");
export const apiBaseUrl = baseUrl;

export type ApiErrorCode =
  | "bad_request"
  | "unauthenticated"
  | "forbidden"
  | "mfa_required"
  | "not_found"
  | "conflict"
  | "unprocessable"
  | "rate_limited"
  | "internal";

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly requestId: string | undefined;
  /** Field-level validation messages, keyed by field path. */
  readonly fields: Record<string, string[]> | undefined;

  constructor(
    code: ApiErrorCode,
    message: string,
    status: number,
    requestId?: string,
    fields?: Record<string, string[]>,
  ) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.fields = fields;
  }

  /**
   * True when retrying might work. A 404 here often means "you cannot see
   * this", which is deliberate — scope is absent, not hidden — and retrying
   * will not change it.
   */
  get isRetryable(): boolean {
    return this.status >= 500 || this.code === "rate_limited";
  }
}

interface ErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    requestId?: string;
    fields?: Record<string, string[]>;
  };
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  /** Sent through so a browser action can be traced into the audit trail. */
  requestId?: string;
}

export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const token = await getAccessToken();

  const headers: Record<string, string> = { accept: "application/json" };
  if (token) headers["authorization"] = `Bearer ${token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.requestId) headers["x-request-id"] = options.requestId;

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      // Spread rather than `body: undefined`. Under exactOptionalPropertyTypes
      // an explicitly-undefined property is not the same as an absent one, and
      // RequestInit.body does not accept undefined.
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
      credentials: "omit",
    });
  } catch (cause) {
    // An AbortError is the caller's own doing — a cancelled query, a
    // navigation — and must propagate untouched so TanStack Query can tell it
    // apart from a real failure.
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError("internal", "Could not reach the server. Check your connection.", 0);
  }

  if (response.status === 204) return undefined as T;

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const envelope = (payload ?? {}) as ErrorEnvelope;

    // The token is gone or no longer valid. Clear it so the app falls back to
    // the sign-in screen rather than retrying with a credential that cannot
    // work.
    if (response.status === 401) {
      await supabase.auth.signOut().catch(() => {
        /* already signed out */
      });
    }

    throw new ApiError(
      (envelope.error?.code as ApiErrorCode) ?? "internal",
      envelope.error?.message ?? `Request failed with status ${response.status}.`,
      response.status,
      envelope.error?.requestId,
      envelope.error?.fields,
    );
  }

  return payload as T;
}

// ------------------------------------------------------------------ endpoints

/** Mirrors the API's session schema. Kept explicit rather than inferred so a
 *  breaking server change surfaces as a type error here. */
export interface SessionMembership {
  membershipId: string;
  organisationId: string;
  organisationName: string;
  organisationLegalName: string;
  organisationSlug: string;
  organisationLogoUrl: string | null;
  organisationBrandColor: string;
  organisationCountry: "NG" | "US";
  reportingCurrency: "NGN" | "USD";
  jurisdictions: string[];
  roleKey: string;
  roleLabel: string;
  userClass: "INTERNAL" | "EXTERNAL";
  title: string | null;
  permissions: string[];
  /** null means every property in the organisation. */
  scopePropertyIds: string[] | null;
}

export interface SessionPayload {
  user: {
    id: string;
    name: string;
    email: string;
    phone: string | null;
    avatarUrl: string | null;
    userClass: "INTERNAL" | "EXTERNAL";
  };
  memberships: SessionMembership[];
}

/**
 * The public application form's client.
 *
 * Separate from `apiFetch` because it must NOT attach a bearer token: an
 * applicant has no account, and `getAccessToken()` would attach whichever
 * staff session happens to be in localStorage if an agent opened the link on
 * their own machine — silently making a public form behave as that member.
 */
export async function publicFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.body !== undefined) headers["content-type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.signal ? { signal: options.signal } : {}),
      credentials: "omit",
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError("internal", "Could not reach the server. Check your connection.", 0);
  }

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const envelope = (payload ?? {}) as ErrorEnvelope;
    throw new ApiError(
      (envelope.error?.code as ApiErrorCode) ?? "internal",
      envelope.error?.message ?? `Request failed with status ${response.status}.`,
      response.status,
      envelope.error?.requestId,
      envelope.error?.fields,
    );
  }

  return payload as T;
}

export const api = {
  session: () => apiFetch<SessionPayload>("/v1/session"),

  organisation: (organisationId: string) =>
    apiFetch<unknown>(`/v1/organisations/${organisationId}`),

  members: (organisationId: string) =>
    apiFetch<unknown>(`/v1/organisations/${organisationId}/members`),

  jurisdictions: (asOf?: string) =>
    apiFetch<unknown>(`/v1/reference/jurisdictions${asOf ? `?asOf=${asOf}` : ""}`),

  feeTypes: (organisationId: string, jurisdiction?: string, asOf?: string) => {
    const query = new URLSearchParams();
    if (jurisdiction) query.set("jurisdiction", jurisdiction);
    if (asOf) query.set("asOf", asOf);
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    return apiFetch<unknown>(`/v1/organisations/${organisationId}/fee-types${suffix}`);
  },

  helpTerms: () => apiFetch<unknown>("/v1/reference/help-terms"),
};
