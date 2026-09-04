import { createHash, randomInt, timingSafeEqual } from "node:crypto";

/**
 * CONFIRMATION CODES FOR THE PUBLIC APPLICATION FORM.
 *
 * The spec asks for contact details to be confirmed by a code sent over email
 * or WhatsApp before the application proper begins. That step is what makes the
 * email address a claim the applicant has PROVED rather than one they merely
 * typed — and without it, `POST /public/apply/:slug/start` handed an existing
 * applicant's saved answers and resume token to anyone who knew their address.
 *
 * So this is an authentication primitive, and it is treated like one: the code
 * is never stored, never logged and never returned over HTTP.
 */

/**
 * Fifteen minutes.
 *
 * Long enough to arrive, be read on a phone and be typed back on a bad
 * connection; short enough that a code left in an inbox is not a standing key
 * to the application. A confirmation code with a long life is a password with a
 * bad memory.
 */
export const CODE_TTL_MINUTES = 15;

/**
 * Five guesses, then the code is dead and a new one must be requested.
 *
 * Six digits is a million possibilities, which is ample against five attempts
 * and worth nothing without a ceiling: unbounded, a script walks the whole
 * space in minutes. The ceiling lives in the database rather than in memory
 * because the API runs as more than one instance.
 */
export const MAX_ATTEMPTS = 5;

/** Six digits, including leading zeros. */
export function generateCode(): string {
  // randomInt is rejection-sampled, so every value in the range is equally
  // likely. `Math.random() * 1e6` is not, and neither is anything using `%`.
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** Exactly six digits. Whitespace and the spaces people type are tolerated. */
export function normaliseCode(code: string): string {
  return code.replace(/\s+/g, "");
}

export function isWellFormedCode(code: string): boolean {
  return /^\d{6}$/.test(normaliseCode(code));
}

/**
 * SHA-256 of the code, bound to the property it was issued for.
 *
 * The property id is mixed in for two reasons. A hash captured from one
 * property's row cannot be replayed against another, and two applicants who
 * happen to be issued the same six digits do not produce the same stored value
 * — which would otherwise be visible in the table as a matching pair.
 *
 * A plain digest rather than a slow KDF is the right call here and only here:
 * the input is a six-digit number that lives for fifteen minutes behind a
 * five-attempt ceiling, so the ceiling is what bounds guessing, not the cost of
 * a hash. Nothing else in this system may be hashed this way.
 */
export function hashCode(code: string, propertyId: string): string {
  return createHash("sha256")
    .update(`${propertyId}:${normaliseCode(code)}`)
    .digest("hex");
}

/**
 * Constant-time comparison.
 *
 * `===` on the hex strings would leak, through timing, how many leading
 * characters matched. That is a thin channel against a hash, but this is the
 * comparison that decides whether someone reaches another person's application,
 * and there is no reason to leave it open.
 */
export function codeMatches(supplied: string, storedHash: string, propertyId: string): boolean {
  if (!isWellFormedCode(supplied)) return false;

  const a = Buffer.from(hashCode(supplied, propertyId), "hex");
  const b = Buffer.from(storedHash, "hex");

  // timingSafeEqual throws on a length mismatch, which would itself be a signal.
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** The message the applicant receives. Deliberately short: it is read on a phone. */
export function codeMessage(
  code: string,
  organisationName: string,
): { subject: string; body: string } {
  return {
    subject: `${code} is your ${organisationName} application code`,
    body:
      `Your confirmation code is ${code}.\n\n` +
      `It expires in ${CODE_TTL_MINUTES} minutes and can only be used once. ` +
      `If you did not start an application with ${organisationName}, ignore this message — ` +
      `nobody can continue without this code.`,
  };
}
