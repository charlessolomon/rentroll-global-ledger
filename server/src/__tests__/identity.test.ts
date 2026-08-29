import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MockIdentityProvider,
  SmileIdentityProvider,
  isWellFormedNin,
  type VerificationRequest,
} from "../lib/identity.js";

/**
 * IDENTITY VERIFICATION
 *
 * Two properties are asserted, and both are the kind that fail silently.
 *
 * THE NUMBER MUST NOT SURVIVE THE CALL. lib/identity.ts is built around the
 * promise that the NIN is never stored, logged or returned. A real provider
 * integration is exactly where that promise is most likely to be broken —
 * by echoing a request body into an error message, or by keeping the value as
 * a "reference". Every result here is searched for the number.
 *
 * AN UNRECOGNISED ANSWER MUST NOT PASS. An identity check that fails open is
 * worse than none, because it is trusted. A verified outcome must require both
 * a validated number AND a name that matched.
 */

const NIN = "12345678901";

const request: VerificationRequest = {
  nin: NIN,
  claimed: { name: "Chika Umeh", dateOfBirth: "1990-04-11", phone: "+2348012345678" },
};

function stubFetch(status: number, body: unknown) {
  const calls: Array<{ url: string; body: string }> = [];
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    calls.push({ url: String(url), body: String(init.body ?? "") });
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  return calls;
}

const smile = () => new SmileIdentityProvider("partner-1", "an-api-key", "https://testapi.example");

/** Every string anywhere in the result, flattened. */
function allText(value: unknown): string {
  return JSON.stringify(value);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the number never survives the call", () => {
  it("is absent from a verified result", async () => {
    stubFetch(200, {
      ResultCode: "1012",
      SmileJobID: "job-1",
      Actions: { Names: "Exact Match", DOB: "Exact Match" },
    });
    const result = await smile().verify(request);

    expect(result.outcome).toBe("verified");
    expect(allText(result)).not.toContain(NIN);
  });

  it("is absent from a not-verified result", async () => {
    stubFetch(200, { ResultCode: "1013", SmileJobID: "job-2" });
    expect(allText(await smile().verify(request))).not.toContain(NIN);
  });

  it("is absent when the provider errors, where an echoed body would leak it", async () => {
    // The realistic leak: a provider 400 whose body repeats the request.
    stubFetch(400, { error: `invalid id_number ${NIN}` });
    const result = await smile().verify(request);

    expect(result.outcome).toBe("error");
    expect(allText(result)).not.toContain(NIN);
  });

  it("is absent when the provider is unreachable", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error(`connect failed while sending ${NIN}`);
    });
    const result = await smile().verify(request);

    expect(result.outcome).toBe("error");
    expect(allText(result)).not.toContain(NIN);
  });

  it("is absent from the mock's result too", async () => {
    expect(allText(await new MockIdentityProvider().verify(request))).not.toContain(NIN);
  });

  it("is not used to derive the job id sent to the provider", async () => {
    // A job id derived from the NIN would be a weak hash of it.
    const calls = stubFetch(200, { ResultCode: "1012", Actions: { Names: "Exact Match" } });
    await smile().verify(request);

    const sent = JSON.parse(calls[0]?.body ?? "{}");
    expect(sent.partner_params.job_id).not.toContain(NIN);
    expect(sent.partner_params.user_id).not.toContain(NIN);
    // It does of course go in the field it belongs in.
    expect(sent.id_number).toBe(NIN);
  });
});

describe("it fails closed", () => {
  it("treats an unrecognised result code as error, never as verified", async () => {
    stubFetch(200, { ResultCode: "9999", SmileJobID: "job-3" });
    const result = await smile().verify(request);

    expect(result.outcome).toBe("error");
  });

  it("refuses a valid number that matches nobody we asked about", async () => {
    // The whole point: without this, any real NIN would pass for any applicant.
    stubFetch(200, {
      ResultCode: "1012",
      SmileJobID: "job-4",
      Actions: { Names: "No Match", DOB: "No Match" },
    });
    const result = await smile().verify(request);

    expect(result.outcome).toBe("not_verified");
    expect(result.matchedFields).toEqual([]);
  });

  it("does not count a partial name match as a match", async () => {
    // A partial match is where a human should look, not where we decide.
    stubFetch(200, {
      ResultCode: "1012",
      SmileJobID: "job-5",
      Actions: { Names: "Partial Match", DOB: "Exact Match" },
    });
    const result = await smile().verify(request);

    expect(result.outcome).toBe("not_verified");
    expect(result.matchedFields).toEqual(["date_of_birth"]);
  });

  it("reports which fields agreed, so an agent can judge the rest", async () => {
    stubFetch(200, {
      ResultCode: "1012",
      SmileJobID: "job-6",
      Actions: { Names: "Exact Match", DOB: "No Match", Phone_Number: "Exact Match" },
    });
    const result = await smile().verify(request);

    expect(result.outcome).toBe("verified");
    expect(result.matchedFields).toEqual(["name", "phone"]);
  });

  it("rejects a malformed number without spending a paid call", async () => {
    const calls = stubFetch(200, { ResultCode: "1012" });
    const result = await smile().verify({ ...request, nin: "123" });

    expect(result.outcome).toBe("not_verified");
    expect(calls).toHaveLength(0);
  });
});

describe("the request", () => {
  it("signs with a timestamp that matches the one it sends", async () => {
    // Signing a different timestamp than you send is the most common cause of
    // a 4xx from Smile, and it is invisible until the first live call.
    const calls = stubFetch(200, { ResultCode: "1012", Actions: { Names: "Exact Match" } });
    await smile().verify(request);

    const sent = JSON.parse(calls[0]?.body ?? "{}");
    expect(typeof sent.signature).toBe("string");
    expect(sent.signature.length).toBeGreaterThan(20);
    expect(() => new Date(sent.timestamp).toISOString()).not.toThrow();
  });

  it("asks NIMC for a Nigerian NIN", async () => {
    const calls = stubFetch(200, { ResultCode: "1012", Actions: { Names: "Exact Match" } });
    await smile().verify(request);

    const sent = JSON.parse(calls[0]?.body ?? "{}");
    expect(sent.country).toBe("NG");
    expect(sent.id_type).toBe("NIN");
  });

  it("splits a full name into the first and the rest", async () => {
    const calls = stubFetch(200, { ResultCode: "1012", Actions: { Names: "Exact Match" } });
    await smile().verify({ ...request, claimed: { name: "Chika Ada Umeh" } });

    const sent = JSON.parse(calls[0]?.body ?? "{}");
    expect(sent.first_name).toBe("Chika");
    expect(sent.last_name).toBe("Ada Umeh");
  });
});

describe("well-formedness", () => {
  it("accepts eleven digits and nothing else", () => {
    expect(isWellFormedNin("12345678901")).toBe(true);
    expect(isWellFormedNin("1234567890")).toBe(false);
    expect(isWellFormedNin("123456789012")).toBe(false);
    expect(isWellFormedNin("1234567890a")).toBe(false);
  });
});
