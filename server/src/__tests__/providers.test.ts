import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  sign as signBuffer,
  type KeyObject,
} from "node:crypto";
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
  monthlyFromSource,
  pickPrimarySource,
  verifyPlaidWebhook,
  type IncomeProvider,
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

describe("Plaid request bodies", () => {
  interface Sent {
    path: string;
    body: Record<string, unknown>;
  }

  function stubPlaid(handlers: Record<string, unknown>): Sent[] {
    const sent: Sent[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body?: string }) => {
        const path = new URL(url).pathname;
        sent.push({ path, body: JSON.parse(init.body ?? "{}") as Record<string, unknown> });
        const payload = handlers[path];
        if (payload === undefined) {
          return new Response(JSON.stringify({ error_code: "UNEXPECTED" }), { status: 400 });
        }
        return new Response(JSON.stringify(payload), { status: 200 });
      }),
    );
    return sent;
  }

  const provider = new PlaidIncomeProvider("client-id", "secret", "https://sandbox.plaid.com");

  const incomeReport = {
    bank_income: [
      {
        bank_income_id: "inc-1",
        days_requested: 365,
        bank_income_summary: { total_amounts: [{ amount: 73056, iso_currency_code: "USD" }] },
        items: [
          {
            bank_income_sources: [
              {
                income_description: "MEMORIAL HERMANN PAYROLL",
                total_amount: 73056,
                pay_frequency: "BIWEEKLY",
                income_category: "SALARY",
                start_date: "2026-01-01",
                end_date: "2026-12-31",
              },
            ],
          },
        ],
      },
    ],
  };

  it("creates the user with client_user_id and reads back user_id", async () => {
    const sent = stubPlaid({ "/user/create": { user_id: "usr_abc", request_id: "r" } });
    const userId = await provider.ensureUser({ clientUserId: "party-1", existingUserId: null });

    expect(userId).toBe("usr_abc");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe("/user/create");
    expect(sent[0]!.body).toMatchObject({ client_user_id: "party-1" });
  });

  it("does not call /user/create again when the party already has one", async () => {
    const sent = stubPlaid({});
    const userId = await provider.ensureUser({
      clientUserId: "party-1",
      existingUserId: "usr_existing",
    });

    expect(userId).toBe("usr_existing");
    expect(sent).toHaveLength(0);
  });

  it("sends user_id at the top level of the link token, not inside user", async () => {
    const sent = stubPlaid({
      "/link/token/create": { link_token: "link-1", expiration: "2026-12-21T12:00:00Z" },
    });
    await provider.createLinkSession({ providerUserId: "usr_abc" });

    const body = sent[0]!.body;
    expect(body["user_id"]).toBe("usr_abc");
    expect(body["user"]).toBeUndefined();
  });

  it("sends the required days_requested under income_verification.bank_income", async () => {
    const sent = stubPlaid({
      "/link/token/create": { link_token: "link-1", expiration: "2026-12-21T12:00:00Z" },
    });
    await provider.createLinkSession({ providerUserId: "usr_abc", daysRequested: 180 });

    const income = sent[0]!.body["income_verification"] as Record<string, unknown>;
    expect(income["income_source_types"]).toEqual(["bank"]);
    expect(income["bank_income"]).toEqual({ days_requested: 180 });
  });

  it("passes the webhook url through on the link token", async () => {
    const sent = stubPlaid({
      "/link/token/create": { link_token: "link-1", expiration: "2026-12-21T12:00:00Z" },
    });
    await provider.createLinkSession({
      providerUserId: "usr_abc",
      webhookUrl: "https://api.example.com/webhooks/screening/plaid",
    });

    expect(sent[0]!.body["webhook"]).toBe("https://api.example.com/webhooks/screening/plaid");
  });

  it("asks for income by user_id and never by access_token", async () => {
    const sent = stubPlaid({ "/credit/bank_income/get": incomeReport });
    await provider.fetchIncome({ providerUserId: "usr_abc" });

    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toBe("/credit/bank_income/get");
    expect(sent[0]!.body["user_id"]).toBe("usr_abc");
    expect(sent[0]!.body).not.toHaveProperty("access_token");
    expect(sent[0]!.body).not.toHaveProperty("user_token");
  });

  it("never exchanges a public token, because bank income does not need one", async () => {
    const sent = stubPlaid({ "/credit/bank_income/get": incomeReport });
    await provider.fetchIncome({ providerUserId: "usr_abc" });

    expect(sent.map((call) => call.path)).not.toContain("/item/public_token/exchange");
    expect(sent.map((call) => call.path)).not.toContain("/item/remove");
  });

  it("carries the credentials on every call", async () => {
    const sent = stubPlaid({ "/credit/bank_income/get": incomeReport });
    await provider.fetchIncome({ providerUserId: "usr_abc" });

    expect(sent[0]!.body).toMatchObject({ client_id: "client-id", secret: "secret" });
  });

  it("reads the employer from income_description, nested under items", async () => {
    stubPlaid({ "/credit/bank_income/get": incomeReport });
    const result = await provider.fetchIncome({ providerUserId: "usr_abc" });

    expect(result.employerName).toBe("MEMORIAL HERMANN PAYROLL");
    expect(result.status).toBe("verified");
  });

  it("converts the windowed total into a monthly figure", async () => {
    stubPlaid({ "/credit/bank_income/get": incomeReport });
    const result = await provider.fetchIncome({ providerUserId: "usr_abc" });

    expect(Number(result.amount)).toBeGreaterThan(5500);
    expect(Number(result.amount)).toBeLessThan(6500);
    expect(result.cadence).toBe("monthly");
    expect(result.daysRequested).toBe(365);
  });

  it("reports unavailable when the report carries no sources", async () => {
    stubPlaid({
      "/credit/bank_income/get": { bank_income: [{ bank_income_id: "inc-2", items: [] }] },
    });
    const result = await provider.fetchIncome({ providerUserId: "usr_abc" });

    expect(result.status).toBe("unavailable");
    expect(result.amount).toBeNull();
  });
});

describe("turning a Plaid total into a monthly figure", () => {
  it("divides a year of earnings into a month", () => {
    expect(
      monthlyFromSource(
        { total_amount: 73056, start_date: "2026-01-01", end_date: "2026-12-31" },
        365,
      ),
    ).toBe("6092.67");
  });

  it("uses the real span, not the window asked for", () => {
    const sixtyDays = monthlyFromSource(
      { total_amount: 12000, start_date: "2026-11-01", end_date: "2026-12-30" },
      365,
    );
    expect(Number(sixtyDays)).toBeGreaterThan(6000);
  });

  it("falls back to days requested when the source carries no dates", () => {
    expect(monthlyFromSource({ total_amount: 12176 }, 365)).toBe("1015.45");
  });

  it("refuses a zero or negative total", () => {
    expect(monthlyFromSource({ total_amount: 0 }, 365)).toBeNull();
    expect(monthlyFromSource({ total_amount: -5 }, 365)).toBeNull();
  });

  it("picks the largest income source as the primary one", () => {
    const picked = pickPrimarySource([
      { income_description: "SIDE GIG", total_amount: 900 },
      { income_description: "MAIN JOB", total_amount: 54000 },
    ]);
    expect(picked?.income_description).toBe("MAIN JOB");
  });
});

describe("Plaid webhook verification", () => {
  const body = JSON.stringify({ webhook_type: "INCOME", user_id: "usr_abc" });

  async function makeToken(options: {
    alg?: string;
    iat?: number;
    sha?: string;
    key: { privateKey: KeyObject; publicKey: KeyObject };
  }) {
    const header = { alg: options.alg ?? "ES256", kid: "kid-1", typ: "JWT" };
    const claims = {
      iat: options.iat ?? Math.floor(Date.now() / 1000),
      request_body_sha256: options.sha ?? createHash("sha256").update(body, "utf8").digest("hex"),
    };
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const signingInput = `${encode(header)}.${encode(claims)}`;
    const signature = signBuffer("sha256", Buffer.from(signingInput), {
      key: options.key.privateKey,
      dsaEncoding: "ieee-p1363",
    });
    return `${signingInput}.${signature.toString("base64url")}`;
  }

  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = keys.publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  const fetchKey = async () => jwk;

  it("accepts a correctly signed webhook", async () => {
    const token = await makeToken({ key: keys });
    expect(await verifyPlaidWebhook({ rawBody: body, token, fetchKey })).toBe(true);
  });

  it("rejects a missing header", async () => {
    expect(await verifyPlaidWebhook({ rawBody: body, token: undefined, fetchKey })).toBe(false);
  });

  it("rejects an algorithm other than ES256", async () => {
    const token = await makeToken({ key: keys, alg: "HS256" });
    expect(await verifyPlaidWebhook({ rawBody: body, token, fetchKey })).toBe(false);
  });

  it("rejects a body that does not match the hash claim", async () => {
    const token = await makeToken({ key: keys });
    expect(await verifyPlaidWebhook({ rawBody: `${body} tampered`, token, fetchKey })).toBe(false);
  });

  it("rejects a webhook older than five minutes", async () => {
    const token = await makeToken({ key: keys, iat: Math.floor(Date.now() / 1000) - 400 });
    expect(await verifyPlaidWebhook({ rawBody: body, token, fetchKey })).toBe(false);
  });

  it("rejects a signature made with a different key", async () => {
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const token = await makeToken({ key: other });
    expect(await verifyPlaidWebhook({ rawBody: body, token, fetchKey })).toBe(false);
  });

  it("rejects when the key cannot be fetched", async () => {
    const token = await makeToken({ key: keys });
    expect(
      await verifyPlaidWebhook({
        rawBody: body,
        token,
        fetchKey: async () => {
          throw new Error("down");
        },
      }),
    ).toBe(false);
  });
});

describe("the income mock", () => {
  it("is deterministic for the same user", async () => {
    const provider = new MockIncomeProvider();
    const a = await provider.fetchIncome({ providerUserId: "usr-1" });
    const b = await provider.fetchIncome({ providerUserId: "usr-1" });
    expect(a).toEqual({ ...b, checkedAt: a.checkedAt });
  });

  it("reuses an existing user id", async () => {
    const provider = new MockIncomeProvider();
    expect(await provider.ensureUser({ clientUserId: "party-1", existingUserId: "usr-kept" })).toBe(
      "usr-kept",
    );
  });

  it("satisfies the same interface as the real provider", () => {
    const mock: IncomeProvider = new MockIncomeProvider();
    expect(typeof mock.ensureUser).toBe("function");
    expect(typeof mock.createLinkSession).toBe("function");
    expect(typeof mock.fetchIncome).toBe("function");
  });
});
