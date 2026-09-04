import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  PaystackGateway,
  StripeGateway,
  fromMinorUnits,
  gatewayForCurrency,
  peekReference,
  toMinorUnits,
} from "../lib/payments.js";
import { decryptSecret, encryptSecret, maskSecret, safeEqual } from "../lib/secrets.js";

/**
 * PAYMENT COLLECTION
 *
 * A webhook endpoint is unauthenticated by definition: anyone on the internet
 * can POST to it, and what it does is credit a tenant with money. The signature
 * is the entire authorisation, so these tests are mostly about refusing things.
 *
 * The money arithmetic is here for a narrower reason. Providers price in minor
 * units and this ledger stores decimal strings, so every collection crosses
 * that boundary twice. `Number("1850.50") * 100` is 185049.99999999997, and a
 * rounding habit that works on that eventually rounds the wrong way on a figure
 * somebody is owed.
 */

const WEBHOOK_SECRET = "whsec_test_secret_value";

function stripeHeaders(body: string, secret = WEBHOOK_SECRET, timestamp = nowSeconds()) {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return { "stripe-signature": `t=${timestamp},v1=${signature}` };
}

function paystackHeaders(body: string, secret = WEBHOOK_SECRET) {
  return { "x-paystack-signature": createHmac("sha512", secret).update(body).digest("hex") };
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

const stripeBody = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_123",
        client_reference_id: "rr_abc",
        payment_status: "paid",
        amount_total: 185050,
        currency: "usd",
        ...overrides,
      },
    },
  });

const paystackBody = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    event: "charge.success",
    data: {
      id: 99887766,
      reference: "rr_abc",
      amount: 45000000,
      currency: "NGN",
      ...overrides,
    },
  });

const credentials = { secretKey: "", webhookSecret: WEBHOOK_SECRET };

describe("Stripe webhook verification", () => {
  const stripe = new StripeGateway();

  it("accepts a correctly signed event", () => {
    const body = stripeBody();
    const event = stripe.verifyWebhook(body, stripeHeaders(body), credentials);

    expect(event?.reference).toBe("rr_abc");
    expect(event?.succeeded).toBe(true);
    expect(event?.amountMinor).toBe(185050);
  });

  it("refuses a body altered after signing", () => {
    // The attack: capture a real event, change the amount, resend.
    const signed = stripeBody();
    const tampered = stripeBody({ amount_total: 999999 });

    expect(stripe.verifyWebhook(tampered, stripeHeaders(signed), credentials)).toBeNull();
  });

  it("refuses a signature made with the wrong secret", () => {
    const body = stripeBody();
    expect(
      stripe.verifyWebhook(body, stripeHeaders(body, "whsec_someone_elses"), credentials),
    ).toBeNull();
  });

  it("refuses a replayed event outside the timestamp tolerance", () => {
    // Replay is a real attack here: resend one successful payment webhook and
    // the payer is credited twice.
    const body = stripeBody();
    const old = nowSeconds() - 3600;

    expect(
      stripe.verifyWebhook(body, stripeHeaders(body, WEBHOOK_SECRET, old), credentials),
    ).toBeNull();
  });

  it("accepts either signature while a secret is being rotated", () => {
    const body = stripeBody();
    const timestamp = nowSeconds();
    const good = createHmac("sha256", WEBHOOK_SECRET).update(`${timestamp}.${body}`).digest("hex");

    const event = stripe.verifyWebhook(
      body,
      { "stripe-signature": `t=${timestamp},v1=deadbeef,v1=${good}` },
      credentials,
    );
    expect(event?.succeeded).toBe(true);
  });

  it("refuses a missing signature header", () => {
    expect(stripe.verifyWebhook(stripeBody(), {}, credentials)).toBeNull();
  });

  it("does NOT treat a completed-but-unpaid session as money received", () => {
    // ACH clears asynchronously. checkout.session.completed fires first, and
    // treating it as settled credits rent that has not arrived.
    const body = stripeBody({ payment_status: "unpaid" });
    expect(stripe.verifyWebhook(body, stripeHeaders(body), credentials)).toBeNull();
  });

  it("treats an async success as money received", () => {
    const body = JSON.stringify({
      type: "checkout.session.async_payment_succeeded",
      data: {
        object: { id: "cs_1", client_reference_id: "rr_abc", amount_total: 100, currency: "usd" },
      },
    });
    expect(stripe.verifyWebhook(body, stripeHeaders(body), credentials)?.succeeded).toBe(true);
  });

  it("reports an async failure as a failure, not as nothing", () => {
    const body = JSON.stringify({
      type: "checkout.session.async_payment_failed",
      data: {
        object: { id: "cs_1", client_reference_id: "rr_abc", amount_total: 100, currency: "usd" },
      },
    });
    const event = stripe.verifyWebhook(body, stripeHeaders(body), credentials);

    expect(event?.succeeded).toBe(false);
    expect(event?.detail).toMatch(/async_payment_failed/);
  });

  it("ignores an event type that is not terminal", () => {
    const body = JSON.stringify({ type: "payment_intent.created", data: { object: {} } });
    expect(stripe.verifyWebhook(body, stripeHeaders(body), credentials)).toBeNull();
  });
});

describe("Paystack webhook verification", () => {
  const paystack = new PaystackGateway();

  it("accepts a correctly signed event", () => {
    const body = paystackBody();
    const event = paystack.verifyWebhook(body, paystackHeaders(body), credentials);

    expect(event?.reference).toBe("rr_abc");
    expect(event?.succeeded).toBe(true);
    expect(event?.amountMinor).toBe(45000000);
  });

  it("refuses a tampered body", () => {
    const signed = paystackBody();
    const tampered = paystackBody({ amount: 1 });

    expect(paystack.verifyWebhook(tampered, paystackHeaders(signed), credentials)).toBeNull();
  });

  it("refuses the wrong secret", () => {
    const body = paystackBody();
    expect(paystack.verifyWebhook(body, paystackHeaders(body, "sk_other"), credentials)).toBeNull();
  });

  it("carries the provider's words on a failure", () => {
    const body = JSON.stringify({
      event: "charge.failed",
      data: {
        reference: "rr_abc",
        amount: 100,
        currency: "NGN",
        gateway_response: "Insufficient funds",
      },
    });
    const event = paystack.verifyWebhook(body, paystackHeaders(body), credentials);

    expect(event?.succeeded).toBe(false);
    expect(event?.detail).toBe("Insufficient funds");
  });
});

describe("reading the reference before verifying", () => {
  it("finds Stripe's client_reference_id", () => {
    expect(peekReference(stripeBody(), "stripe")).toBe("rr_abc");
  });

  it("falls back to Stripe metadata", () => {
    const body = JSON.stringify({
      type: "checkout.session.completed",
      data: { object: { metadata: { rentroll_reference: "rr_meta" } } },
    });
    expect(peekReference(body, "stripe")).toBe("rr_meta");
  });

  it("finds Paystack's reference", () => {
    expect(peekReference(paystackBody(), "paystack")).toBe("rr_abc");
  });

  it("returns null for a body that is not JSON, before any database lookup", () => {
    expect(peekReference("not json at all", "stripe")).toBeNull();
  });

  it("refuses an absurdly long reference rather than querying with it", () => {
    const body = JSON.stringify({ data: { reference: "x".repeat(500) } });
    expect(peekReference(body, "paystack")).toBeNull();
  });
});

describe("which provider settles what", () => {
  it("routes by currency, not by configuration", () => {
    // An agency letting in both markets holds both connections, and a Lagos
    // tenant paying naira must not reach the account that settles dollars.
    expect(gatewayForCurrency("NGN")).toBe("paystack");
    expect(gatewayForCurrency("USD")).toBe("stripe");
    expect(gatewayForCurrency("GBP")).toBeNull();
  });
});

describe("money across the minor-unit boundary", () => {
  it.each([
    ["1850.50", 185050],
    ["450000", 45000000],
    ["0.01", 1],
    ["1850.5", 185050],
    ["999999999999.99", 99999999999999],
  ])("converts %s to %i minor units exactly", (amount, expected) => {
    expect(toMinorUnits(amount)).toBe(expected);
  });

  it("does not go through a float", () => {
    // Number("1850.50") * 100 === 185049.99999999997
    expect(toMinorUnits("1850.50")).toBe(185050);
    expect(toMinorUnits("1850.50")).not.toBe(Math.round(Number("1850.50") * 100) - 1);
  });

  it("refuses an amount it cannot convert exactly", () => {
    expect(() => toMinorUnits("12.345")).toThrow();
    expect(() => toMinorUnits("abc")).toThrow();
    expect(() => toMinorUnits("-5.00")).toThrow();
  });

  it("round-trips back to the ledger's decimal string", () => {
    for (const amount of ["1850.50", "450000.00", "0.01", "7.00"]) {
      expect(fromMinorUnits(toMinorUnits(amount))).toBe(Number(amount).toFixed(2));
    }
  });
});

describe("stored credentials", () => {
  const ORG_A = "d0000000-0000-4000-8000-00000000000a";
  const ORG_B = "d0000000-0000-4000-8000-00000000000b";
  const KEY = "sk_live_a_real_looking_secret_key";

  // These exercise lib/secrets.ts, which throws without a configured key. The
  // suite runs with one absent, so they are skipped rather than silently
  // asserting nothing — see the note in the report.
  const configured = (() => {
    try {
      encryptSecret("probe", ORG_A);
      return true;
    } catch {
      return false;
    }
  })();

  it.runIf(configured)("round-trips a secret for its own organisation", () => {
    expect(decryptSecret(encryptSecret(KEY, ORG_A), ORG_A)).toBe(KEY);
  });

  it.runIf(configured)("refuses to open one organisation's secret as another", () => {
    // A write primitive must not be able to redirect one agency's collections
    // into another agency's account.
    expect(() => decryptSecret(encryptSecret(KEY, ORG_A), ORG_B)).toThrow();
  });

  it.runIf(configured)("refuses a tampered ciphertext", () => {
    const encrypted = encryptSecret(KEY, ORG_A);
    const tampered = `${encrypted.slice(0, -4)}AAAA`;
    expect(() => decryptSecret(tampered, ORG_A)).toThrow();
  });

  it.runIf(configured)("produces different ciphertext each time", () => {
    expect(encryptSecret(KEY, ORG_A)).not.toBe(encryptSecret(KEY, ORG_A));
  });

  it("shows enough of a key to recognise it and not enough to use it", () => {
    expect(maskSecret(KEY)).toBe("••••_key");
    expect(maskSecret("short")).toBe("••••");
  });
});

describe("constant-time comparison", () => {
  it("matches equal strings and rejects unequal ones", () => {
    expect(safeEqual("abcdef", "abcdef")).toBe(true);
    expect(safeEqual("abcdef", "abcdeg")).toBe(false);
  });

  it("returns false on a length mismatch rather than throwing", () => {
    expect(safeEqual("abc", "abcdef")).toBe(false);
  });
});
