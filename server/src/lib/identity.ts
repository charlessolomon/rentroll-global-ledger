import { createHash } from "node:crypto";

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
 * The provider in use.
 *
 * A real integration replaces this one line. Everything above it — the consent
 * record, the outcome, the matched-field list, the refusal to store the number
 * — is provider-independent and does not change.
 */
export function identityProvider(): IdentityProvider {
  return new MockIdentityProvider();
}

/** The consent text the applicant agrees to. Versioned, because what someone
 *  consented to must be reconstructable years later. */
export const CONSENT_TEXT_VERSION = "2026-08-01";

export const CONSENT_TEXT =
  "I consent to my identity being checked against the National Identity " +
  "Management Commission's records for the purpose of this rental application. " +
  "I understand my identity number is used only for this check and is not stored.";
