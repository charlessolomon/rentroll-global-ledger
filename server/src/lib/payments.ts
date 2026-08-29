import { createHmac } from "node:crypto";
import { safeEqual } from "./secrets.js";

/**
 * PAYMENT COLLECTION.
 *
 * THE APP IS STILL THE LEDGER, NEVER THE WALLET. That principle is not
 * abandoned by collecting online — it is preserved by where the money goes.
 * Each organisation connects ITS OWN Stripe or Paystack account, and funds
 * settle directly to the agency. This service never holds a balance, never
 * remits, and is therefore not a money transmitter — which in the USA is a
 * state-by-state licensing regime, not a paperwork detail.
 *
 * What this module does is narrower: it starts a collection, and it recognises
 * a webhook telling us one completed. Recording the result goes through the
 * SAME ledger path as a payment keyed in by hand, so there is one definition of
 * what a payment is and one place allocation can go wrong.
 *
 * TWO PROVIDERS, ONE INTERFACE, chosen by currency rather than by a setting:
 * Paystack settles NGN, Stripe settles USD, and asking an admin to pick is
 * asking them to get it wrong.
 *
 * THE WEBHOOK IS THE ONLY TRUTH. A browser redirect saying "payment complete"
 * is a claim by the client and is never trusted — it can be forged by typing a
 * URL. Money is recorded when the provider says so, signed, and not before.
 */

export type GatewayKey = "stripe" | "paystack";

export interface GatewayCredentials {
  /** Server-side secret. Stripe restricted key, or Paystack secret key. */
  secretKey: string;
  /** Shared secret used to sign webhooks. Paystack reuses the secret key. */
  webhookSecret: string;
}

export interface CollectionRequest {
  /** Minor units — kobo, cents. Never a float, never a major-unit decimal. */
  amountMinor: number;
  currency: "NGN" | "USD";
  /** Where the provider sends the payer back to. */
  returnUrl: string;
  payerEmail: string;
  /**
   * Our own id for this collection. Round-trips through the provider and comes
   * back on the webhook, which is how an event is matched to a charge without
   * trusting anything the browser said.
   */
  reference: string;
}

export interface CollectionStarted {
  /** Where to send the payer. */
  redirectUrl: string;
  /** The provider's id, stored so a support query can be answered. */
  providerReference: string;
}

/** A completed collection, as understood from a verified webhook. */
export interface SettlementEvent {
  /** Our reference, as handed to the provider when the collection started. */
  reference: string;
  providerReference: string;
  amountMinor: number;
  currency: string;
  succeeded: boolean;
  /** The provider's own words, for the failure case. */
  detail: string | null;
}

export interface PaymentGateway {
  readonly key: GatewayKey;
  readonly currencies: readonly string[];
  start(request: CollectionRequest, credentials: GatewayCredentials): Promise<CollectionStarted>;
  /**
   * Verifies the signature over the RAW body and returns the event, or null if
   * the signature does not check out.
   *
   * Takes the raw bytes deliberately. Signature schemes cover the exact bytes
   * sent, and `JSON.stringify(JSON.parse(body))` is not those bytes — key order
   * and number formatting both move. Verifying a re-serialised body is the
   * classic way to ship a webhook endpoint that rejects every genuine event, or
   * worse, one that can be made to accept a forged one.
   */
  verifyWebhook(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    credentials: GatewayCredentials,
  ): SettlementEvent | null;
}

const TIMEOUT_MS = 20_000;

// --------------------------------------------------------------------- stripe

/**
 * Stripe, for USD.
 *
 * Uses Checkout Sessions rather than raw PaymentIntents: card data never
 * reaches this service, which keeps the PCI obligation at SAQ-A instead of
 * SAQ-D. That is the difference between a questionnaire and an audit.
 */
export class StripeGateway implements PaymentGateway {
  readonly key = "stripe" as const;
  readonly currencies = ["USD"] as const;

  /** Stripe rejects a signature older than this, and so do we. */
  private static readonly TOLERANCE_SECONDS = 300;

  async start(
    request: CollectionRequest,
    credentials: GatewayCredentials,
  ): Promise<CollectionStarted> {
    const form = new URLSearchParams({
      mode: "payment",
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": request.currency.toLowerCase(),
      "line_items[0][price_data][unit_amount]": String(request.amountMinor),
      "line_items[0][price_data][product_data][name]": "Rent payment",
      customer_email: request.payerEmail,
      success_url: request.returnUrl,
      cancel_url: request.returnUrl,
      // Returned on the webhook. The link between their event and our charge.
      client_reference_id: request.reference,
      "metadata[rentroll_reference]": request.reference,
    });

    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${credentials.secretKey}`,
        "content-type": "application/x-www-form-urlencoded",
        // Stripe deduplicates on this, so a retry after a timeout cannot
        // create a second session and charge the payer twice.
        "Idempotency-Key": request.reference,
      },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const payload = (await response.json().catch(() => ({}))) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };

    if (!response.ok || !payload.url) {
      throw new Error(
        `Stripe refused the collection (${response.status}): ${payload.error?.message ?? "unknown error"}`,
      );
    }

    return { redirectUrl: payload.url, providerReference: payload.id ?? request.reference };
  }

  verifyWebhook(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    credentials: GatewayCredentials,
  ): SettlementEvent | null {
    const header = firstHeader(headers["stripe-signature"]);
    if (!header) return null;

    // t=<unix>,v1=<hex>[,v1=<hex>...]. More than one v1 appears while a
    // webhook secret is being rotated, and both must be accepted.
    const parts = new Map<string, string[]>();
    for (const segment of header.split(",")) {
      const [key, value] = segment.split("=");
      if (!key || !value) continue;
      parts.set(key, [...(parts.get(key) ?? []), value]);
    }

    const timestamp = parts.get("t")?.[0];
    const signatures = parts.get("v1") ?? [];
    if (!timestamp || signatures.length === 0) return null;

    // A replayed event is a real attack: capture one successful payment
    // webhook, send it again, and the payer is credited twice. Idempotency at
    // the database catches it too; this catches it earlier and cheaper.
    const age = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
    if (!Number.isFinite(age) || age > StripeGateway.TOLERANCE_SECONDS) return null;

    const expected = createHmac("sha256", credentials.webhookSecret)
      .update(`${timestamp}.${rawBody}`)
      .digest("hex");

    if (!signatures.some((candidate) => safeEqual(candidate, expected))) return null;

    const event = JSON.parse(rawBody) as {
      type?: string;
      data?: { object?: Record<string, unknown> };
    };
    const object = event.data?.object ?? {};

    // Only the terminal outcomes. `checkout.session.completed` fires before an
    // asynchronous method (ACH) has actually cleared, so it is deliberately
    // NOT treated as money received — async_payment_succeeded is.
    const succeeded =
      event.type === "checkout.session.async_payment_succeeded" ||
      (event.type === "checkout.session.completed" && object["payment_status"] === "paid");

    const failed =
      event.type === "checkout.session.async_payment_failed" ||
      event.type === "checkout.session.expired";

    if (!succeeded && !failed) return null;

    const reference =
      (object["client_reference_id"] as string) ??
      ((object["metadata"] as Record<string, string>)?.["rentroll_reference"] ?? "");
    if (!reference) return null;

    return {
      reference,
      providerReference: (object["id"] as string) ?? reference,
      amountMinor: Number(object["amount_total"] ?? 0),
      currency: String(object["currency"] ?? "usd").toUpperCase(),
      succeeded,
      detail: succeeded ? null : `Stripe reported ${event.type}.`,
    };
  }
}

// ------------------------------------------------------------------- paystack

/**
 * Paystack, for NGN.
 *
 * Covers card, bank transfer and USSD in one hosted page, which matters: most
 * Nigerian rent arrives by transfer, and a card-only integration would be
 * unusable for the majority of the tenants this product serves.
 */
export class PaystackGateway implements PaymentGateway {
  readonly key = "paystack" as const;
  readonly currencies = ["NGN"] as const;

  async start(
    request: CollectionRequest,
    credentials: GatewayCredentials,
  ): Promise<CollectionStarted> {
    const response = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${credentials.secretKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: request.payerEmail,
        amount: request.amountMinor,
        currency: request.currency,
        reference: request.reference,
        callback_url: request.returnUrl,
        channels: ["card", "bank_transfer", "ussd", "bank"],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const payload = (await response.json().catch(() => ({}))) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string; reference?: string };
    };

    if (!response.ok || payload.status !== true || !payload.data?.authorization_url) {
      throw new Error(
        `Paystack refused the collection (${response.status}): ${payload.message ?? "unknown error"}`,
      );
    }

    return {
      redirectUrl: payload.data.authorization_url,
      providerReference: payload.data.reference ?? request.reference,
    };
  }

  verifyWebhook(
    rawBody: string,
    headers: Record<string, string | string[] | undefined>,
    credentials: GatewayCredentials,
  ): SettlementEvent | null {
    const signature = firstHeader(headers["x-paystack-signature"]);
    if (!signature) return null;

    // SHA-512, and over the raw body. Paystack signs with the secret key
    // itself rather than a separate webhook secret.
    const expected = createHmac("sha512", credentials.webhookSecret).update(rawBody).digest("hex");
    if (!safeEqual(signature, expected)) return null;

    const event = JSON.parse(rawBody) as {
      event?: string;
      data?: Record<string, unknown>;
    };
    const data = event.data ?? {};

    const succeeded = event.event === "charge.success";
    const failed = event.event === "charge.failed";
    if (!succeeded && !failed) return null;

    const reference = String(data["reference"] ?? "");
    if (!reference) return null;

    return {
      reference,
      providerReference: String(data["id"] ?? reference),
      amountMinor: Number(data["amount"] ?? 0),
      currency: String(data["currency"] ?? "NGN").toUpperCase(),
      succeeded,
      detail: succeeded ? null : String(data["gateway_response"] ?? "Paystack reported a failure."),
    };
  }
}

// ------------------------------------------------------------------ selection

function firstHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/**
 * Reads OUR reference out of an unverified webhook body.
 *
 * A deliberate, bounded exception to "verify before you read". The signature
 * can only be checked with the organisation's own webhook secret, and the only
 * way to know which organisation an event belongs to is the reference inside
 * it. So the body is parsed to ROUTE, and nothing more: the reference is used
 * solely to look up a row, and the signature is verified before a single field
 * is believed or anything is written.
 *
 * Returns null on anything malformed, so a body that is not even JSON is
 * rejected before it reaches a database lookup.
 */
export function peekReference(rawBody: string, key: GatewayKey): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  const body = parsed as { data?: Record<string, unknown> };
  const data = body.data ?? {};

  const raw =
    key === "stripe"
      ? ((data["object"] as Record<string, unknown> | undefined)?.["client_reference_id"] ??
        (
          (data["object"] as Record<string, unknown> | undefined)?.["metadata"] as
            | Record<string, string>
            | undefined
        )?.["rentroll_reference"])
      : data["reference"];

  if (typeof raw !== "string" || raw.length === 0 || raw.length > 200) return null;
  return raw;
}

const GATEWAYS: Record<GatewayKey, PaymentGateway> = {
  stripe: new StripeGateway(),
  paystack: new PaystackGateway(),
};

export function gateway(key: GatewayKey): PaymentGateway {
  return GATEWAYS[key];
}

/**
 * Which provider settles this currency.
 *
 * Currency decides, not configuration. An agency letting in both markets holds
 * both connections, and a Lagos tenant paying naira must not be sent to the
 * account that settles dollars.
 */
export function gatewayForCurrency(currency: string): GatewayKey | null {
  if (currency === "NGN") return "paystack";
  if (currency === "USD") return "stripe";
  return null;
}

/**
 * Major units to minor. Both providers price in minor units, and the amount
 * arrives here as a decimal STRING because the ledger refuses to let money
 * become a float.
 *
 * Parsed by text rather than by multiplying: `Number("1850.50") * 100` is
 * 185049.99999999997, and rounding that is a habit that eventually rounds the
 * wrong way on a figure someone is owed.
 */
export function toMinorUnits(amount: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!match) throw new Error(`Not an amount this can convert: ${amount}`);
  const [, whole, fraction = ""] = match;
  return Number(`${whole}${fraction.padEnd(2, "0")}`);
}

/** Minor units back to the decimal string the ledger stores. */
export function fromMinorUnits(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const absolute = Math.abs(minor);
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}
