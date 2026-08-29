import { createHash, createHmac, randomUUID } from "node:crypto";
import { env } from "../env.js";

/**
 * IDENTITY VERIFICATION — Nigeria, NIMC/NIN.
 *
 * About the PERSON, during their application. A step inside the form, never a
 * link to another app and never a second user record.
 *
 * THE NUMBER IS NEVER STORED, LOGGED, RETURNED OR PERSISTED ANYWHERE.
 *
 * That is the single rule this module exists to enforce, and it is enforced
 * structurally rather than by discipline:
 *
 *   - the NIN exists only as a local parameter inside `verify()`;
 *   - nothing this module returns contains it, or any substring of it;
 *   - the result type has no field it could be smuggled into;
 *   - the request logger redacts `*.nin` and `*.national_identity_number`
 *     (see app.ts), so even a mistaken log line drops it;
 *   - what IS kept is the outcome, which fields matched, the provider, its
 *     reference, the timestamp and the consent record. Never the value, never
 *     an ID photograph.
 *
 * A provider is an adapter. Swapping NIMC for Dojah, VerifyMe or Smile is a new
 * implementation of `IdentityProvider` and a row change — no call site moves.
 */

/** Matches public.verification_outcome. `error` means the provider could not
 *  answer — a normal state for NIMC, not an application fault. */
export type VerificationOutcome = "pending" | "verified" | "not_verified" | "error";

/** Fields a provider may report as matching. Never their values. */
export type MatchableField = "name" | "date_of_birth" | "phone" | "gender";

export interface VerificationRequest {
  /** The number. Local to the call. Never stored, never returned. */
  nin: string;
  /** What we hold on file, to compare against. */
  claimed: {
    name: string;
    dateOfBirth?: string | undefined;
    phone?: string | undefined;
  };
}

/**
 * What a verification leaves behind.
 *
 * Note what is absent: no `nin`, no `value`, no `raw`, no `photo`. There is
 * nowhere in this shape for the number to survive the call.
 */
export interface VerificationResult {
  outcome: VerificationOutcome;
  matchedFields: MatchableField[];
  provider: string;
  /** The provider's own id for the check, for dispute resolution. */
  providerReference: string | null;
  checkedAt: string;
  /** Present only when the outcome is `error`. Never contains the NIN. */
  unavailableReason?: string;
}

export interface IdentityProvider {
  readonly name: string;
  verify(request: VerificationRequest): Promise<VerificationResult>;
}

/** NIN format check. Eleven digits. Does not prove the number exists. */
export function isWellFormedNin(nin: string): boolean {
  return /^\d{11}$/.test(nin.trim());
}

/**
 * The mock provider.
 *
 * Deterministic rather than random: the same NIN always produces the same
 * outcome, so a demo, a screenshot and a test agree with each other, and an
 * agent stepping through the flow twice does not get a different answer.
 *
 * The NIN is hashed ONLY to derive that determinism. The hash is used as a
 * branch selector and then discarded — it is never returned or stored, because
 * a stored hash of an eleven-digit number is trivially reversible by brute
 * force and would therefore be the number.
 */
export class MockIdentityProvider implements IdentityProvider {
  readonly name = "NIMC (mock)";

  async verify(request: VerificationRequest): Promise<VerificationResult> {
    const checkedAt = new Date().toISOString();

    if (!isWellFormedNin(request.nin)) {
      return {
        outcome: "not_verified",
        matchedFields: [],
        provider: this.name,
        providerReference: null,
        checkedAt,
      };
    }

    // Discarded as soon as the branch is chosen. See the note above.
    const digest = createHash("sha256").update(request.nin.trim()).digest();
    const selector = digest[0]! % 10;

    // 0 — the provider is down. A real NIMC integration is unavailable often
    // enough that the UI must handle it as a normal state, not an error.
    if (selector === 0) {
      return {
        outcome: "error",
        matchedFields: [],
        provider: this.name,
        providerReference: null,
        checkedAt,
        unavailableReason: "The identity service did not respond. Try again shortly.",
      };
    }

    // 1 — a genuine mismatch.
    if (selector === 1) {
      return {
        outcome: "not_verified",
        matchedFields: [],
        provider: this.name,
        providerReference: reference(digest),
        checkedAt,
      };
    }

    // 2 — a partial match: the name matches but the date of birth does not.
    // This is the interesting case, because the agent must decide, and it is
    // exactly what "which fields matched" exists to express.
    const matchedFields: MatchableField[] = ["name"];
    if (selector !== 2 && request.claimed.dateOfBirth) matchedFields.push("date_of_birth");
    if (selector > 4 && request.claimed.phone) matchedFields.push("phone");

    return {
      outcome: selector === 2 ? "not_verified" : "verified",
      matchedFields,
      provider: this.name,
      providerReference: reference(digest),
      checkedAt,
    };
  }
}

function reference(digest: Buffer): string {
  return `NIMC-${digest.subarray(1, 5).toString("hex").toUpperCase()}`;
}

/**
 * SMILE IDENTITY — Enhanced KYC against NIMC.
 *
 * THE MODULE'S ONE RULE SURVIVES THE INTEGRATION. The number is a local
 * parameter, it is sent to Smile over TLS, and it is not written to the result,
 * to a log, or to the database. Nothing below puts it in a field that leaves
 * this function.
 *
 * AUTHENTICATION is a signature rather than a bearer token: HMAC-SHA256 over
 * `timestamp + partner_id + "sid_request"`, keyed with the API key, base64. The
 * API key therefore never crosses the wire, which is the point — a captured
 * request cannot be replayed into a different one.
 *
 * WHAT COUNTS AS A MATCH is Smile's `Actions` object, not our own comparison of
 * strings. Deciding "Chika Umeh" against "Umeh Chika" ourselves would be a
 * second, worse implementation of a problem the provider already solves, and it
 * would disagree with the provider's own audit record of the same check.
 *
 * ANYTHING UNRECOGNISED IS AN ERROR, NEVER A PASS. A result code this adapter
 * does not know is reported as `error` — the provider could not answer — rather
 * than being optimistically read as verified. An identity check that fails open
 * is worse than no identity check, because it is trusted.
 */
export class SmileIdentityProvider implements IdentityProvider {
  readonly name = "Smile Identity (NIMC)";

  constructor(
    private readonly partnerId: string,
    private readonly apiKey: string,
    private readonly baseUrl: string,
  ) {}

  /**
   * Smile's request signature.
   *
   * The timestamp must be ISO-8601 and must match the one sent in the body;
   * signing a different timestamp than you send is the most common cause of a
   * 4xx here, so both come from one value.
   */
  private sign(timestamp: string): string {
    return createHmac("sha256", this.apiKey)
      .update(`${timestamp}${this.partnerId}sid_request`)
      .digest("base64");
  }

  async verify(request: VerificationRequest): Promise<VerificationResult> {
    const checkedAt = new Date().toISOString();

    // Refused before it reaches the wire. Eleven digits is a property of the
    // number itself, and spending a paid API call to be told so is waste.
    if (!isWellFormedNin(request.nin)) {
      return {
        outcome: "not_verified",
        matchedFields: [],
        provider: this.name,
        providerReference: null,
        checkedAt,
      };
    }

    const timestamp = new Date().toISOString();
    const [firstName, ...restOfName] = request.claimed.name.trim().split(/\s+/);

    let payload: SmileResponse;
    try {
      const response = await fetch(`${this.baseUrl.replace(/\/$/, "")}/id_verification`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          partner_id: this.partnerId,
          signature: this.sign(timestamp),
          timestamp,
          country: "NG",
          id_type: "NIN",
          id_number: request.nin.trim(),
          first_name: firstName ?? "",
          last_name: restOfName.join(" "),
          ...(request.claimed.dateOfBirth ? { dob: request.claimed.dateOfBirth } : {}),
          ...(request.claimed.phone ? { phone_number: request.claimed.phone } : {}),
          partner_params: {
            // Correlates our record with Smile's. Deliberately random rather
            // than derived from the NIN, which would make it a weak hash of it.
            job_id: randomUUID(),
            user_id: randomUUID(),
            job_type: 5,
          },
        }),
        signal: AbortSignal.timeout(20_000),
      });

      if (!response.ok) {
        return {
          outcome: "error",
          matchedFields: [],
          provider: this.name,
          providerReference: null,
          checkedAt,
          // The status only. A provider's error body can echo the request,
          // and the request contains the number.
          unavailableReason: `The identity service returned ${response.status}. Try again shortly.`,
        };
      }

      payload = (await response.json()) as SmileResponse;
    } catch {
      return {
        outcome: "error",
        matchedFields: [],
        provider: this.name,
        providerReference: null,
        checkedAt,
        unavailableReason: "The identity service did not respond. Try again shortly.",
      };
    }

    const providerReference = payload.SmileJobID ?? null;
    const actions = payload.Actions ?? {};

    // 1012 — the number exists and was validated. 1013 / 1011 — it does not.
    // Anything else is not a documented outcome this adapter can interpret.
    if (payload.ResultCode === "1013" || payload.ResultCode === "1011") {
      return {
        outcome: "not_verified",
        matchedFields: [],
        provider: this.name,
        providerReference,
        checkedAt,
      };
    }

    if (payload.ResultCode !== "1012") {
      return {
        outcome: "error",
        matchedFields: [],
        provider: this.name,
        providerReference,
        checkedAt,
        unavailableReason: "The identity service gave an answer we could not interpret.",
      };
    }

    // The number is real. Whether it is THIS person is the Actions object.
    const matchedFields: MatchableField[] = [];
    if (isMatch(actions.Names)) matchedFields.push("name");
    if (isMatch(actions.DOB)) matchedFields.push("date_of_birth");
    if (isMatch(actions.Phone_Number)) matchedFields.push("phone");
    if (isMatch(actions.Gender)) matchedFields.push("gender");

    // A valid number that matches nobody we asked about is NOT a verification.
    // It is the single most important line in this file: without it, any real
    // NIN would pass for any applicant.
    return {
      outcome: matchedFields.includes("name") ? "verified" : "not_verified",
      matchedFields,
      provider: this.name,
      providerReference,
      checkedAt,
    };
  }
}

/** Only the fields this adapter reads. Everything else Smile returns is ignored. */
interface SmileResponse {
  ResultCode?: string;
  ResultText?: string;
  SmileJobID?: string;
  Actions?: {
    Names?: string;
    DOB?: string;
    Phone_Number?: string;
    Gender?: string;
  };
}

/**
 * Smile reports each field as "Exact Match", "Partial Match", "No Match" or
 * "Not Applicable". Only an exact match counts.
 *
 * A partial match is deliberately NOT treated as a match: it is the state where
 * a human should look, and `matchedFields` exists precisely so the agent sees
 * which parts agreed rather than a single yes or no.
 */
function isMatch(action: string | undefined): boolean {
  return action === "Exact Match";
}

/**
 * The provider in use.
 *
 * Smile when it is configured, the mock otherwise. Unlike the email transport
 * this is NOT forced in production: an agency letting only in the USA has no
 * NIMC to check against, and refusing to boot for a missing Nigerian identity
 * provider would be wrong. What must never happen is silently reporting a mock
 * verification as real, and it cannot — the provider's name is stored on every
 * `identity_verifications` row, and the mock's says so.
 */
export function identityProvider(): IdentityProvider {
  if (env.SMILE_PARTNER_ID && env.SMILE_API_KEY) {
    return new SmileIdentityProvider(env.SMILE_PARTNER_ID, env.SMILE_API_KEY, env.smileBaseUrl);
  }
  return new MockIdentityProvider();
}

/** The consent text the applicant agrees to. Versioned, because what someone
 *  consented to must be reconstructable years later. */
export const CONSENT_TEXT_VERSION = "2026-08-01";

export const CONSENT_TEXT =
  "I consent to my identity being checked against the National Identity " +
  "Management Commission's records for the purpose of this rental application. " +
  "I understand my identity number is used only for this check and is not stored.";
