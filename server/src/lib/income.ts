import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
} from "node:crypto";
import { env } from "../env.js";
import { badRequest, internal, unprocessable } from "./errors.js";

export type IncomeStatus = "pending" | "verified" | "unavailable" | "error";
export type IncomeCadence = "monthly" | "annual";
export type IncomeProviderKey = "plaid" | "mock";

export const DEFAULT_DAYS_REQUESTED = 365;

const DAYS_IN_MONTH = 30.44;

export interface IncomeLinkSession {
  linkToken: string;
  expiresAt: string;
  provider: string;
  daysRequested: number;
}

export interface IncomeVerificationResult {
  provider: string;
  providerReference: string | null;
  status: IncomeStatus;
  amount: string | null;
  currency: "USD" | null;
  cadence: IncomeCadence | null;
  employerName: string | null;
  confidence: string | null;
  daysRequested: number;
  checkedAt: string;
  unavailableReason?: string;
}

export interface IncomeProvider {
  readonly name: string;
  readonly key: IncomeProviderKey;
  ensureUser(input: { clientUserId: string; existingUserId: string | null }): Promise<string>;
  createLinkSession(input: {
    providerUserId: string;
    daysRequested?: number | undefined;
    webhookUrl?: string | undefined;
    redirectUri?: string | undefined;
  }): Promise<IncomeLinkSession>;
  fetchIncome(input: {
    providerUserId: string;
    daysRequested?: number | undefined;
  }): Promise<IncomeVerificationResult>;
}

const PLAID_COUNTRIES = ["US"] as const;

export function incomeVerificationSupported(countryCode: string | null | undefined): boolean {
  return (PLAID_COUNTRIES as readonly string[]).includes(String(countryCode ?? "").toUpperCase());
}

export interface BankIncomeSource {
  income_description?: string;
  total_amount?: number;
  pay_frequency?: string;
  income_category?: string;
  start_date?: string;
  end_date?: string;
}

export function spanInDays(
  startDate: string | undefined,
  endDate: string | undefined,
  fallbackDays: number,
): number {
  if (!startDate || !endDate) return fallbackDays;
  const start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return fallbackDays;
  const days = Math.round((end - start) / 86_400_000) + 1;
  return days >= 1 ? days : fallbackDays;
}

export function monthlyFromSource(source: BankIncomeSource, daysRequested: number): string | null {
  const total = source.total_amount;
  if (typeof total !== "number" || !Number.isFinite(total) || total <= 0) return null;
  const days = spanInDays(source.start_date, source.end_date, daysRequested);
  if (days < 1) return null;
  return ((total * DAYS_IN_MONTH) / days).toFixed(2);
}

export function pickPrimarySource(sources: readonly BankIncomeSource[]): BankIncomeSource | null {
  let best: BankIncomeSource | null = null;
  for (const source of sources) {
    const amount = typeof source.total_amount === "number" ? source.total_amount : 0;
    const bestAmount = typeof best?.total_amount === "number" ? best.total_amount : -1;
    if (amount > bestAmount) best = source;
  }
  return best;
}

interface BankIncomeReport {
  bank_income_id?: string;
  days_requested?: number;
  bank_income_summary?: {
    total_amounts?: Array<{ amount?: number; iso_currency_code?: string }>;
  };
  items?: Array<{ bank_income_sources?: BankIncomeSource[] }>;
}

export class PlaidIncomeProvider implements IncomeProvider {
  readonly name = "Plaid";
  readonly key = "plaid" as const;

  constructor(
    private readonly clientId: string,
    private readonly secret: string,
    private readonly baseUrl: string,
  ) {}

  private async request<T>(path: string, body: Record<string, unknown>): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: this.clientId, secret: this.secret, ...body }),
      signal: AbortSignal.timeout(25_000),
    });

    const text = await response.text();
    if (!response.ok) {
      const parsed = (() => {
        try {
          return JSON.parse(text) as { error_message?: string; error_code?: string };
        } catch {
          return null;
        }
      })();
      throw internal(
        `Plaid refused the request (${response.status}).`,
        parsed?.error_message ?? parsed?.error_code ?? text.slice(0, 300),
      );
    }
    return JSON.parse(text) as T;
  }

  async ensureUser(input: {
    clientUserId: string;
    existingUserId: string | null;
  }): Promise<string> {
    if (input.existingUserId) return input.existingUserId;

    const created = await this.request<{ user_id?: string; user_token?: string }>("/user/create", {
      client_user_id: input.clientUserId,
    });

    const userId = created.user_id ?? created.user_token;
    if (!userId) throw internal("Plaid created a user but returned no identifier.");
    return userId;
  }

  async createLinkSession(input: {
    providerUserId: string;
    daysRequested?: number | undefined;
    webhookUrl?: string | undefined;
    redirectUri?: string | undefined;
  }): Promise<IncomeLinkSession> {
    const daysRequested = input.daysRequested ?? DEFAULT_DAYS_REQUESTED;

    const created = await this.request<{ link_token: string; expiration: string }>(
      "/link/token/create",
      {
        user_id: input.providerUserId,
        client_name: "Rentroll",
        products: ["income_verification"],
        income_verification: {
          income_source_types: ["bank"],
          bank_income: { days_requested: daysRequested },
        },
        country_codes: [...PLAID_COUNTRIES],
        language: "en",
        ...(input.webhookUrl ? { webhook: input.webhookUrl } : {}),
        ...(input.redirectUri ? { redirect_uri: input.redirectUri } : {}),
      },
    );

    return {
      linkToken: created.link_token,
      expiresAt: created.expiration,
      provider: this.name,
      daysRequested,
    };
  }

  async fetchIncome(input: {
    providerUserId: string;
    daysRequested?: number | undefined;
  }): Promise<IncomeVerificationResult> {
    const checkedAt = new Date().toISOString();
    const requested = input.daysRequested ?? DEFAULT_DAYS_REQUESTED;

    const answer = await this.request<{ bank_income?: BankIncomeReport[] }>(
      "/credit/bank_income/get",
      { user_id: input.providerUserId, options: { count: 1 } },
    );

    const report = answer.bank_income?.[0];
    const sources = (report?.items ?? []).flatMap((item) => item.bank_income_sources ?? []);
    const source = pickPrimarySource(sources);
    const daysRequested = report?.days_requested ?? requested;
    const monthly = source ? monthlyFromSource(source, daysRequested) : null;
    const currency =
      (report?.bank_income_summary?.total_amounts?.[0]?.iso_currency_code as "USD") ?? "USD";

    if (!monthly || !source) {
      return {
        provider: this.name,
        providerReference: report?.bank_income_id ?? null,
        status: "unavailable",
        amount: null,
        currency: null,
        cadence: null,
        employerName: source?.income_description ?? null,
        confidence: null,
        daysRequested,
        checkedAt,
        unavailableReason:
          "Plaid connected the account but reported no recognisable income deposits.",
      };
    }

    return {
      provider: this.name,
      providerReference: report?.bank_income_id ?? null,
      status: "verified",
      amount: monthly,
      currency,
      cadence: "monthly",
      employerName: source.income_description ?? null,
      confidence: source.income_category ?? source.pay_frequency ?? null,
      daysRequested,
      checkedAt,
    };
  }

  async webhookVerificationKey(keyId: string): Promise<Record<string, unknown>> {
    const answer = await this.request<{ key?: Record<string, unknown> }>(
      "/webhook_verification_key/get",
      { key_id: keyId },
    );
    if (!answer.key) throw internal("Plaid returned no webhook verification key.");
    return answer.key;
  }
}

function base64UrlToBuffer(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

export interface PlaidWebhookClaims {
  iat?: number;
  request_body_sha256?: string;
}

export async function verifyPlaidWebhook(input: {
  rawBody: string;
  token: string | undefined;
  fetchKey: (keyId: string) => Promise<Record<string, unknown>>;
  now?: number;
}): Promise<boolean> {
  if (!input.token) return false;

  const parts = input.token.split(".");
  if (parts.length !== 3) return false;
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];

  let header: { alg?: string; kid?: string };
  try {
    header = JSON.parse(base64UrlToBuffer(encodedHeader).toString("utf8")) as {
      alg?: string;
      kid?: string;
    };
  } catch {
    return false;
  }

  if (header.alg !== "ES256" || !header.kid) return false;

  let key: Record<string, unknown>;
  try {
    key = await input.fetchKey(header.kid);
  } catch {
    return false;
  }

  let signatureValid = false;
  try {
    const publicKey = createPublicKey({ key: key as never, format: "jwk" });
    signatureValid = verifySignature(
      "sha256",
      Buffer.from(`${encodedHeader}.${encodedPayload}`, "utf8"),
      { key: publicKey, dsaEncoding: "ieee-p1363" },
      base64UrlToBuffer(encodedSignature),
    );
  } catch {
    return false;
  }
  if (!signatureValid) return false;

  let claims: PlaidWebhookClaims;
  try {
    claims = JSON.parse(base64UrlToBuffer(encodedPayload).toString("utf8")) as PlaidWebhookClaims;
  } catch {
    return false;
  }

  const now = input.now ?? Date.now();
  if (typeof claims.iat !== "number" || now - claims.iat * 1000 > 5 * 60_000) return false;

  const expected = createHash("sha256").update(input.rawBody, "utf8").digest("hex");
  const given = String(claims.request_body_sha256 ?? "");
  if (given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(given, "utf8"), Buffer.from(expected, "utf8"));
}

export class MockIncomeProvider implements IncomeProvider {
  readonly name = "Plaid (mock)";
  readonly key = "mock" as const;

  async ensureUser(input: {
    clientUserId: string;
    existingUserId: string | null;
  }): Promise<string> {
    if (input.existingUserId) return input.existingUserId;
    return `usr-mock-${createHash("sha256").update(input.clientUserId).digest("hex").slice(0, 16)}`;
  }

  async createLinkSession(input: {
    providerUserId: string;
    daysRequested?: number | undefined;
  }): Promise<IncomeLinkSession> {
    const digest = createHash("sha256").update(input.providerUserId).digest("hex");
    return {
      linkToken: `link-mock-${digest.slice(0, 24)}`,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      provider: this.name,
      daysRequested: input.daysRequested ?? DEFAULT_DAYS_REQUESTED,
    };
  }

  async fetchIncome(input: {
    providerUserId: string;
    daysRequested?: number | undefined;
  }): Promise<IncomeVerificationResult> {
    const checkedAt = new Date().toISOString();
    const daysRequested = input.daysRequested ?? DEFAULT_DAYS_REQUESTED;
    const digest = createHash("sha256").update(input.providerUserId).digest();
    const selector = digest[0]! % 8;

    if (selector === 0) {
      return {
        provider: this.name,
        providerReference: null,
        status: "unavailable",
        amount: null,
        currency: null,
        cadence: null,
        employerName: null,
        confidence: null,
        daysRequested,
        checkedAt,
        unavailableReason: "No recognisable income deposits were found on the linked account.",
      };
    }

    const monthly = 3200 + (digest[1]! % 40) * 125;
    return {
      provider: this.name,
      providerReference: `MOCK-${digest.toString("hex").slice(0, 16).toUpperCase()}`,
      status: "verified",
      amount: monthly.toFixed(2),
      currency: "USD",
      cadence: "monthly",
      employerName: selector % 2 === 0 ? "Memorial Hermann" : "Royal Caribbean",
      confidence: "HIGH",
      daysRequested,
      checkedAt,
    };
  }
}

export function incomeProvider(): IncomeProvider {
  if (env.PLAID_CLIENT_ID && env.PLAID_SECRET) {
    return new PlaidIncomeProvider(env.PLAID_CLIENT_ID, env.PLAID_SECRET, env.plaidBaseUrl);
  }
  return new MockIncomeProvider();
}

export function incomeProviderConfigured(): boolean {
  return Boolean(env.PLAID_CLIENT_ID && env.PLAID_SECRET);
}

export function incomeWebhookUrl(): string | undefined {
  if (!env.PUBLIC_API_URL) return undefined;
  return `${env.PUBLIC_API_URL.replace(/\/$/, "")}/webhooks/screening/plaid`;
}

export function assertIncomeSupported(countryCode: string | null | undefined): void {
  if (!incomeVerificationSupported(countryCode)) {
    throw badRequest(
      "Income verification is available for United States properties only. Plaid does not " +
        "operate in Nigeria.",
    );
  }
}

export function assertLinkSessionExists(providerUserId: string | null | undefined): string {
  if (!providerUserId) {
    throw unprocessable(
      "No income verification was started for this application. Open the bank connection step " +
        "again before submitting a result.",
    );
  }
  return providerUserId;
}
