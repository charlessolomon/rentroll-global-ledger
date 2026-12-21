import { createHash } from "node:crypto";
import { env } from "../env.js";
import { badRequest, internal } from "./errors.js";

export type IncomeStatus = "pending" | "verified" | "unavailable" | "error";
export type IncomeCadence = "monthly" | "annual";

export interface IncomeLinkSession {
  linkToken: string;
  expiresAt: string;
  provider: string;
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
  checkedAt: string;
  unavailableReason?: string;
}

export interface IncomeProvider {
  readonly name: string;
  createLinkSession(input: {
    partyId: string;
    applicationId: string;
    legalName: string;
    redirectUri?: string | undefined;
  }): Promise<IncomeLinkSession>;
  verify(publicToken: string): Promise<IncomeVerificationResult>;
}

const PLAID_COUNTRIES = ["US"] as const;

export function incomeVerificationSupported(countryCode: string | null | undefined): boolean {
  return (PLAID_COUNTRIES as readonly string[]).includes(String(countryCode ?? "").toUpperCase());
}

function decimalFromNumber(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value.toFixed(2);
}

export class PlaidIncomeProvider implements IncomeProvider {
  readonly name = "Plaid";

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
      const detail = (() => {
        try {
          const parsed = JSON.parse(text) as { error_message?: string; error_code?: string };
          return parsed.error_message ?? parsed.error_code ?? text.slice(0, 300);
        } catch {
          return text.slice(0, 300);
        }
      })();
      throw internal(`Plaid refused the request (${response.status}).`, detail);
    }
    return JSON.parse(text) as T;
  }

  async createLinkSession(input: {
    partyId: string;
    applicationId: string;
    legalName: string;
    redirectUri?: string | undefined;
  }): Promise<IncomeLinkSession> {
    const created = await this.request<{ link_token: string; expiration: string }>(
      "/link/token/create",
      {
        user: { client_user_id: input.partyId, legal_name: input.legalName },
        client_name: "Rentroll",
        products: ["income_verification"],
        income_verification: { income_source_types: ["bank"] },
        country_codes: [...PLAID_COUNTRIES],
        language: "en",
        ...(input.redirectUri ? { redirect_uri: input.redirectUri } : {}),
      },
    );

    return {
      linkToken: created.link_token,
      expiresAt: created.expiration,
      provider: this.name,
    };
  }

  async verify(publicToken: string): Promise<IncomeVerificationResult> {
    const checkedAt = new Date().toISOString();

    const exchanged = await this.request<{ access_token: string; item_id: string }>(
      "/item/public_token/exchange",
      { public_token: publicToken },
    );

    try {
      const summary = await this.request<{
        bank_income?: Array<{
          bank_income_id?: string;
          bank_income_summary?: {
            total_amounts?: Array<{ amount?: number; iso_currency_code?: string }>;
            income_sources_count?: number;
          };
          bank_income_sources?: Array<{
            employer_name?: string;
            total_amount?: number;
            iso_currency_code?: string;
            income_category?: string;
            pay_frequency?: string;
          }>;
        }>;
      }>("/credit/bank_income/get", {
        user_token: undefined,
        access_token: exchanged.access_token,
      });

      const record = summary.bank_income?.[0];
      const source = record?.bank_income_sources?.[0];
      const monthly = decimalFromNumber(source?.total_amount);

      if (!monthly) {
        return {
          provider: this.name,
          providerReference: record?.bank_income_id ?? exchanged.item_id,
          status: "unavailable",
          amount: null,
          currency: null,
          cadence: null,
          employerName: source?.employer_name ?? null,
          confidence: null,
          checkedAt,
          unavailableReason:
            "Plaid connected the account but reported no recognisable income deposits.",
        };
      }

      return {
        provider: this.name,
        providerReference: record?.bank_income_id ?? exchanged.item_id,
        status: "verified",
        amount: monthly,
        currency: (source?.iso_currency_code as "USD") ?? "USD",
        cadence: "monthly",
        employerName: source?.employer_name ?? null,
        confidence: source?.income_category ?? null,
        checkedAt,
      };
    } finally {
      await this.request("/item/remove", { access_token: exchanged.access_token }).catch(
        () => undefined,
      );
    }
  }
}

export class MockIncomeProvider implements IncomeProvider {
  readonly name = "Plaid (mock)";

  async createLinkSession(input: {
    partyId: string;
    applicationId: string;
    legalName: string;
  }): Promise<IncomeLinkSession> {
    const digest = createHash("sha256").update(input.applicationId).digest("hex");
    return {
      linkToken: `link-mock-${digest.slice(0, 24)}`,
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      provider: this.name,
    };
  }

  async verify(publicToken: string): Promise<IncomeVerificationResult> {
    const checkedAt = new Date().toISOString();
    const digest = createHash("sha256").update(publicToken).digest();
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

export function assertIncomeSupported(countryCode: string | null | undefined): void {
  if (!incomeVerificationSupported(countryCode)) {
    throw badRequest(
      "Income verification is available for United States properties only. Plaid does not " +
        "operate in Nigeria.",
    );
  }
}
