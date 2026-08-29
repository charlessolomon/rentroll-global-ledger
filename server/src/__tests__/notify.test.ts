import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CompositeNotificationProvider,
  InAppProvider,
  MockNotificationProvider,
  ResendEmailProvider,
  SmtpEmailProvider,
  TwilioProvider,
  render,
  type NotificationProvider,
} from "../lib/notify.js";

/**
 * nodemailer is replaced wholesale. These tests are about how an SMTP reply is
 * CLASSIFIED, not about whether a socket can be opened, and a real transport
 * here would make the suite depend on a mail relay being reachable.
 */
const sendMail = vi.hoisted(() => vi.fn());
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, close: () => undefined }) },
}));

/**
 * DELIVERY ADAPTERS
 *
 * What matters here is not that a message was formatted correctly — it is
 * whether a failure is classified as PERMANENT or TRANSIENT, because that
 * single boolean decides whether the worker retires a reminder or retries it
 * five times.
 *
 * That distinction used to be a regular expression over the MOCK's error
 * wording, which meant every real provider's hard failures — an invalid
 * number, an unsubscribed recipient — were treated as temporary and retried
 * until the attempt counter ran out. These tests exist so that cannot return.
 *
 * No network. `fetch` is stubbed, so the assertions are about our handling of
 * a provider's answer rather than about the provider being up.
 */

const message = {
  channel: "email" as const,
  destination: "chika.umeh@example.com",
  subject: "Your rent is due",
  body: "Rent of ₦450,000 falls due on 2026-09-01.",
  reference: "rent_due_14:charge:abc-123:email",
};

/** Replaces global fetch with one canned response, and reports what it was called with. */
function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Resend", () => {
  it("returns the provider id so a delivery can be evidenced later", async () => {
    stubFetch(200, { id: "re_9f3a" });
    const result = await new ResendEmailProvider("re_key", "Rent <rent@x.ng>").send(message);

    expect(result.delivered).toBe(true);
    expect(result.providerReference).toBe("re_9f3a");
  });

  it("sends the reference as an idempotency key so a retry cannot double-send", async () => {
    const calls = stubFetch(200, { id: "re_9f3a" });
    await new ResendEmailProvider("re_key", "Rent <rent@x.ng>").send(message);

    expect(calls[0]?.init.headers).toMatchObject({ "Idempotency-Key": message.reference });
  });

  it("treats a 422 as permanent — a rejected address will still be rejected", async () => {
    stubFetch(422, { message: "Invalid `to` field" });
    const result = await new ResendEmailProvider("re_key", "Rent <rent@x.ng>").send(message);

    expect(result.delivered).toBe(false);
    expect(result.permanent).toBe(true);
  });

  it("treats a 429 as transient — rate limiting is what retrying is for", async () => {
    stubFetch(429, { message: "Too many requests" });
    const result = await new ResendEmailProvider("re_key", "Rent <rent@x.ng>").send(message);

    expect(result.permanent).toBe(false);
  });

  it("treats a 503 as transient", async () => {
    stubFetch(503, { message: "Service unavailable" });
    const result = await new ResendEmailProvider("re_key", "Rent <rent@x.ng>").send(message);

    expect(result.permanent).toBe(false);
  });

  it("rejects a malformed address without spending a request", async () => {
    const calls = stubFetch(200, { id: "unused" });
    const result = await new ResendEmailProvider("re_key", "Rent <rent@x.ng>").send({
      ...message,
      destination: "not-an-address",
    });

    expect(result.permanent).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("reports an unreachable provider as transient, not as a delivery", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("ETIMEDOUT");
    });
    const result = await new ResendEmailProvider("re_key", "Rent <rent@x.ng>").send(message);

    expect(result.delivered).toBe(false);
    expect(result.permanent).toBe(false);
  });
});

describe("SMTP", () => {
  const smtp = () =>
    new SmtpEmailProvider("smtp.gmail.com", 587, "rent@x.ng", "app-password", "Rent <rent@x.ng>");

  afterEach(() => {
    sendMail.mockReset();
  });

  it("keeps the Message-ID, which is proof we SENT and not that they received", async () => {
    sendMail.mockResolvedValue({ messageId: "<abc@rentroll>" });
    const result = await smtp().send(message);

    expect(result.delivered).toBe(true);
    expect(result.providerReference).toBe("<abc@rentroll>");
  });

  it("carries the queue reference in a header so a bounce can be traced back", async () => {
    sendMail.mockResolvedValue({ messageId: "<abc@rentroll>" });
    await smtp().send(message);

    expect(sendMail.mock.calls[0]?.[0]).toMatchObject({
      headers: { "X-Rentroll-Reference": message.reference },
    });
  });

  it("treats a 5xx reply as permanent", async () => {
    // 550 is a refusal that will be repeated — including Gmail's daily quota.
    sendMail.mockRejectedValue(Object.assign(new Error("quota exceeded"), { responseCode: 550 }));
    const result = await smtp().send(message);

    expect(result.delivered).toBe(false);
    expect(result.permanent).toBe(true);
  });

  it("treats a 4xx reply as transient", async () => {
    sendMail.mockRejectedValue(Object.assign(new Error("try later"), { responseCode: 421 }));
    const result = await smtp().send(message);

    expect(result.permanent).toBe(false);
  });

  it("treats a socket failure with no reply code as transient", async () => {
    sendMail.mockRejectedValue(new Error("ECONNRESET"));
    const result = await smtp().send(message);

    expect(result.delivered).toBe(false);
    expect(result.permanent).toBe(false);
  });

  it("rejects a malformed address without opening a connection", async () => {
    const result = await smtp().send({ ...message, destination: "not-an-address" });

    expect(result.permanent).toBe(true);
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe("Twilio", () => {
  const sms = { ...message, channel: "sms" as const, destination: "+2348012345678" };
  const twilio = () => new TwilioProvider("ACsid", "token", "+14155550100", "+2348000000000", null);

  it("delivers and keeps the message sid", async () => {
    stubFetch(201, { sid: "SM123" });
    const result = await twilio().send(sms);

    expect(result.delivered).toBe(true);
    expect(result.providerReference).toBe("SM123");
  });

  it("normalises a human-typed number to E.164", async () => {
    const calls = stubFetch(201, { sid: "SM123" });
    await twilio().send({ ...sms, destination: "234 801 234-5678" });

    expect(new URLSearchParams(calls[0]?.init.body as string).get("To")).toBe("+2348012345678");
  });

  it("prefixes both ends of a WhatsApp conversation", async () => {
    const calls = stubFetch(201, { sid: "SM123" });
    await twilio().send({ ...sms, channel: "whatsapp" });

    const form = new URLSearchParams(calls[0]?.init.body as string);
    expect(form.get("To")).toBe("whatsapp:+2348012345678");
    expect(form.get("From")).toBe("whatsapp:+2348000000000");
  });

  it("sends an approved template by SID when one is configured", async () => {
    const calls = stubFetch(201, { sid: "SM123" });
    const withTemplate = new TwilioProvider("ACsid", "token", null, "+2348000000000", "HXabc");
    await withTemplate.send({ ...sms, channel: "whatsapp" });

    const form = new URLSearchParams(calls[0]?.init.body as string);
    expect(form.get("ContentSid")).toBe("HXabc");
    // The figures stay ours: the template carries the rendered text as its variable.
    expect(JSON.parse(form.get("ContentVariables") ?? "{}")).toEqual({ "1": sms.body });
    expect(form.get("Body")).toBeNull();
  });

  it.each([
    [21211, "invalid number"],
    [21610, "unsubscribed recipient"],
    [21614, "not a mobile"],
    [63003, "WhatsApp recipient not found"],
    [63016, "free-form outside the session window"],
  ])("treats code %i as permanent (%s)", async (code) => {
    stubFetch(400, { code, message: "rejected" });
    const result = await twilio().send(sms);

    expect(result.delivered).toBe(false);
    expect(result.permanent).toBe(true);
  });

  it("treats an unrecognised failure as transient rather than guessing", async () => {
    stubFetch(500, { code: 20500, message: "internal" });
    const result = await twilio().send(sms);

    expect(result.permanent).toBe(false);
  });

  it("refuses a channel it has no sender for", async () => {
    const emailOnlySender = new TwilioProvider("ACsid", "token", null, null, null);
    const result = await emailOnlySender.send(sms);

    expect(result.delivered).toBe(false);
    expect(result.permanent).toBe(true);
    expect(result.error).toMatch(/No Twilio sender/);
  });
});

describe("the composite", () => {
  it("routes each channel to the adapter that owns it", async () => {
    stubFetch(200, { id: "re_1" });
    const composite = new CompositeNotificationProvider([
      new ResendEmailProvider("re_key", "Rent <rent@x.ng>"),
      new InAppProvider(),
    ]);

    expect(composite.channels).toContain("email");
    expect(composite.channels).toContain("in_app");
    await expect(composite.send(message)).resolves.toMatchObject({ delivered: true });
  });

  it("FAILS a channel it has no adapter for, rather than reporting success", async () => {
    // An organisation with WhatsApp templates enabled and no WhatsApp
    // credentials must produce visible errors, not a queue draining to nothing.
    const composite = new CompositeNotificationProvider([new InAppProvider()]);
    const result = await composite.send({ ...message, channel: "whatsapp" });

    expect(result.delivered).toBe(false);
    expect(result.permanent).toBe(true);
    expect(result.error).toMatch(/No provider is configured/);
  });

  it("gives the first registered adapter precedence for a shared channel", async () => {
    const first: NotificationProvider = {
      name: "first",
      channels: ["email"],
      send: async () => ({ delivered: true, providerReference: "FIRST" }),
    };
    const second: NotificationProvider = {
      name: "second",
      channels: ["email"],
      send: async () => ({ delivered: true, providerReference: "SECOND" }),
    };

    const result = await new CompositeNotificationProvider([first, second]).send(message);
    expect(result.providerReference).toBe("FIRST");
  });
});

describe("in-app", () => {
  it("is delivered by existing — the row in notifications IS the delivery", async () => {
    const result = await new InAppProvider().send({ ...message, channel: "in_app" });
    expect(result.delivered).toBe(true);
  });
});

describe("the mock", () => {
  it("marks its references so they can never be mistaken for real deliveries", async () => {
    const result = await new MockNotificationProvider().send(message);
    if (result.delivered) expect(result.providerReference).toMatch(/^MOCK-/);
  });

  it("classifies an unusable destination as permanent", async () => {
    const result = await new MockNotificationProvider().send({
      ...message,
      destination: "nonsense",
    });
    expect(result.permanent).toBe(true);
  });
});

describe("placeholder rendering", () => {
  it("leaves an unknown placeholder visible rather than blanking it", () => {
    // "your rent of {{amount}} is due" gets fixed; "your rent of  is due" ships.
    expect(render("rent of {{amount}} due", {})).toBe("rent of {{amount}} due");
  });

  it("substitutes what it has", () => {
    expect(render("rent of {{amount}} due", { amount: "₦450,000" })).toBe("rent of ₦450,000 due");
  });
});
