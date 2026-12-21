import { afterEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import {
  CheckrProvider,
  MockScreeningProvider,
  RentPrepProvider,
  mapRentPrepEvent,
  mapRentPrepOrder,
} from "../lib/screening.js";
import {
  MockIncomeProvider,
  PlaidIncomeProvider,
  assertIncomeSupported,
  incomeVerificationSupported,
} from "../lib/income.js";

const SECRET = "whsec_test_secret_value";

function checkr(tenantApproved: boolean): CheckrProvider {
  return new CheckrProvider(
    "key_test",
    SECRET,
    "https://api.checkr-staging.com/v1",
    tenantApproved,
  );
}

function sign(body: string): string {
  return createHmac("sha256", SECRET).update(body).digest("hex");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Checkr FCRA purpose guard", () => {
  it("refuses a rental applicant on an employment-only account", async () => {
    await expect(
      checkr(false).order({
        purpose: "tenant",
        subjectKind: "applicant",
        subject: { firstName: "Ada", lastName: "Eze", email: "ada@example.com" },
        packageKey: "tenant_standard",
        idempotencyKey: "k1",
      }),
    ).rejects.toThrow(/FCRA does not permit/i);
  });

  it("never reaches the network when the purpose is refused", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    await expect(
      checkr(false).order({
        purpose: "tenant",
        subjectKind: "applicant",
        subject: { firstName: "Ada", lastName: "Eze", email: "ada@example.com" },
        packageKey: "tenant_standard",
        idempotencyKey: "k2",
      }),
    ).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });

  it("allows employment purpose on the same account", () => {
    expect(checkr(false).supportedPurposes).toEqual(["employment"]);
  });

  it("allows both once the account is declared approved", () => {
    expect(checkr(true).supportedPurposes).toEqual(["employment", "tenant"]);
  });
});

describe("Checkr webhook verification", () => {
  const body = JSON.stringify({
    type: "report.completed",
    data: { object: { id: "rep_1", invitation_id: "inv_1", status: "complete", result: "clear" } },
  });

  it("accepts a correct signature", () => {
    expect(checkr(false).verifyWebhook(body, sign(body))).toBe(true);
  });

  it("rejects a wrong signature", () => {
    expect(checkr(false).verifyWebhook(body, sign(`${body} `))).toBe(false);
  });

  it("rejects a missing signature", () => {
    expect(checkr(false).verifyWebhook(body, undefined)).toBe(false);
  });

  it("rejects a signature of the wrong length without throwing", () => {
    expect(checkr(false).verifyWebhook(body, "abc")).toBe(false);
  });

  it("maps a completed report to the invitation it belongs to", () => {
    const event = checkr(false).parseWebhook(body);
    expect(event).toMatchObject({
      providerReference: "inv_1",
      status: "complete",
      result: "clear",
      reportReference: "rep_1",
    });
  });

  it("maps a consider result", () => {
    const considered = JSON.stringify({
      type: "report.completed",
      data: {
        object: { id: "rep_2", invitation_id: "inv_2", status: "complete", result: "consider" },
      },
    });
    expect(checkr(false).parseWebhook(considered)?.result).toBe("consider");
  });

  it("returns null for a payload with no invitation", () => {
    expect(checkr(false).parseWebhook(JSON.stringify({ type: "account.credentialed" }))).toBeNull();
  });
});

describe("RentPrep mapping", () => {
  it("maps an order acknowledgement", () => {
    expect(mapRentPrepOrder({ id: "ord_1", status: "processing" })).toMatchObject({
      providerReference: "ord_1",
      status: "pending",
    });
  });

  it("accepts order_id as the reference", () => {
    expect(mapRentPrepOrder({ order_id: "ord_2", status: "received" }).providerReference).toBe(
      "ord_2",
    );
  });

  it("refuses a payload with no reference rather than inventing one", () => {
    expect(() => mapRentPrepOrder({ status: "processing" })).toThrow(/order reference/i);
  });

  it("maps a completed report with a result and url", () => {
    expect(
      mapRentPrepEvent(
        { status: "complete", result: "review", report_id: "rep_9", report_url: "https://x/y" },
        "ord_3",
      ),
    ).toMatchObject({
      status: "complete",
      result: "consider",
      reportReference: "rep_9",
      providerUrl: "https://x/y",
    });
  });

  it("treats an unknown status as pending rather than complete", () => {
    expect(mapRentPrepEvent({ status: "something_new" }, "ord_4").status).toBe("pending");
  });

  it("screens applicants only", async () => {
    const provider = new RentPrepProvider("key", "https://partner.example", SECRET);
    await expect(
      provider.order({
        purpose: "employment",
        subjectKind: "vendor",
        subject: { firstName: "A", lastName: "B", email: "a@b.co" },
        packageKey: "p",
        idempotencyKey: "k",
      }),
    ).rejects.toThrow(/rental applicants only/i);
  });

  it("refuses webhooks when no secret is configured", () => {
    const provider = new RentPrepProvider("key", "https://partner.example", null);
    expect(provider.verifyWebhook("{}", sign("{}"))).toBe(false);
  });
});

describe("the screening mock", () => {
  it("is deterministic for the same order", async () => {
    const provider = new MockScreeningProvider();
    const first = await provider.fetch("ref-abc");
    const second = await provider.fetch("ref-abc");
    expect(first.result).toBe(second.result);
  });

  it("never verifies a webhook", () => {
    expect(new MockScreeningProvider().verifyWebhook()).toBe(false);
  });
});

describe("income verification geography", () => {
  it("is available for the United States", () => {
    expect(incomeVerificationSupported("US")).toBe(true);
  });

  it("is not available for Nigeria", () => {
    expect(incomeVerificationSupported("NG")).toBe(false);
    expect(() => assertIncomeSupported("NG")).toThrow(/does not operate in Nigeria/i);
  });

  it("is not available for an unknown country", () => {
    expect(incomeVerificationSupported(null)).toBe(false);
  });
});

describe("Plaid income verification", () => {
  function stubFetch(handlers: Record<string, unknown>) {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const path = new URL(url).pathname;
        calls.push(path);
        const payload = handlers[path];
        if (payload === undefined) {
          return new Response(JSON.stringify({ error_message: "unexpected" }), { status: 400 });
        }
        return new Response(JSON.stringify(payload), { status: 200 });
      }),
    );
    return calls;
  }

  const provider = new PlaidIncomeProvider("client", "secret", "https://sandbox.plaid.com");

  it("returns the verified figure and employer", async () => {
    stubFetch({
      "/item/public_token/exchange": { access_token: "access-sandbox-1", item_id: "item-1" },
      "/credit/bank_income/get": {
        bank_income: [
          {
            bank_income_id: "inc-1",
            bank_income_sources: [
              {
                employer_name: "Memorial Hermann",
                total_amount: 6200,
                iso_currency_code: "USD",
                income_category: "SALARY",
              },
            ],
          },
        ],
      },
      "/item/remove": { removed: true },
    });

    const result = await provider.verify("public-sandbox-1");
    expect(result).toMatchObject({
      status: "verified",
      amount: "6200.00",
      currency: "USD",
      cadence: "monthly",
      employerName: "Memorial Hermann",
      providerReference: "inc-1",
    });
  });

  it("discards the access token even on the happy path", async () => {
    const calls = stubFetch({
      "/item/public_token/exchange": { access_token: "access-sandbox-2", item_id: "item-2" },
      "/credit/bank_income/get": {
        bank_income: [{ bank_income_sources: [{ total_amount: 1000 }] }],
      },
      "/item/remove": { removed: true },
    });
    await provider.verify("public-sandbox-2");
    expect(calls).toContain("/item/remove");
  });

  it("discards the access token even when the income call fails", async () => {
    const calls = stubFetch({
      "/item/public_token/exchange": { access_token: "access-sandbox-3", item_id: "item-3" },
      "/item/remove": { removed: true },
    });
    await expect(provider.verify("public-sandbox-3")).rejects.toThrow();
    expect(calls).toContain("/item/remove");
  });

  it("reports unavailable rather than verified when no income is found", async () => {
    stubFetch({
      "/item/public_token/exchange": { access_token: "access-sandbox-4", item_id: "item-4" },
      "/credit/bank_income/get": { bank_income: [{ bank_income_sources: [] }] },
      "/item/remove": { removed: true },
    });
    const result = await provider.verify("public-sandbox-4");
    expect(result.status).toBe("unavailable");
    expect(result.amount).toBeNull();
  });

  it("never returns the access token in its result", async () => {
    stubFetch({
      "/item/public_token/exchange": { access_token: "access-sandbox-5", item_id: "item-5" },
      "/credit/bank_income/get": {
        bank_income: [{ bank_income_sources: [{ total_amount: 2500 }] }],
      },
      "/item/remove": { removed: true },
    });
    const result = await provider.verify("public-sandbox-5");
    expect(JSON.stringify(result)).not.toContain("access-sandbox-5");
  });
});

describe("the income mock", () => {
  it("is deterministic", async () => {
    const provider = new MockIncomeProvider();
    const a = await provider.verify("token-1");
    const b = await provider.verify("token-1");
    expect(a).toEqual({ ...b, checkedAt: a.checkedAt });
  });

  it("produces a usable monthly figure", async () => {
    const result = await new MockIncomeProvider().verify("token-happy");
    if (result.status === "verified") {
      expect(Number(result.amount)).toBeGreaterThan(0);
      expect(result.cadence).toBe("monthly");
    }
  });
});
