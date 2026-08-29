import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../env.js";

/**
 * ENCRYPTION FOR SECRETS HELD ON BEHALF OF SOMEONE ELSE.
 *
 * Each organisation connects its OWN payment gateway account, so this service
 * stores their Stripe restricted key and their Paystack secret key. Those are
 * not our secrets to lose: a leaked row here lets someone charge an agency's
 * customers and read their settlement history.
 *
 * They are therefore encrypted at rest with a key this service holds and the
 * database does not. A dump of the database — a backup on a laptop, a
 * misconfigured replica, a support export — yields ciphertext.
 *
 * AES-256-GCM, because the alternative is CBC and a separate MAC that someone
 * eventually forgets to check. GCM authenticates the ciphertext as part of
 * decrypting it, so a tampered row fails to open rather than opening to
 * something an attacker chose.
 *
 * THE ORGANISATION ID IS ADDITIONAL AUTHENTICATED DATA. It is not encrypted —
 * it is bound. Moving a ciphertext from one organisation's row to another's
 * makes it fail to decrypt, so a SQL injection that can write rows still cannot
 * make organisation A pay into organisation B's gateway.
 *
 * WHAT THIS IS NOT. It is not a KMS. The key sits in the environment, so
 * anything that can read the process environment can read the secrets. That is
 * a real limit and the honest next step is envelope encryption with a managed
 * key — but it is strictly better than plaintext in a table, and the format
 * below carries a version byte so the upgrade does not require a migration.
 */

/** Version marker, so the format can change without ambiguity about old rows. */
const FORMAT = "v1";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const KEY_BYTES = 32;

let cachedKey: Buffer | null = null;

/**
 * The master key, decoded once.
 *
 * Throws rather than falling back to a derived or default key. A "helpful"
 * fallback here would mean secrets encrypted under a key an attacker can also
 * derive, which is indistinguishable from plaintext and looks safe.
 */
function masterKey(): Buffer {
  if (cachedKey) return cachedKey;

  if (!env.SECRETS_ENCRYPTION_KEY) {
    throw new Error(
      "SECRETS_ENCRYPTION_KEY is not configured. Payment gateway credentials " +
        "cannot be stored without it. Generate one with: " +
        "node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"",
    );
  }

  const key = Buffer.from(env.SECRETS_ENCRYPTION_KEY, "base64");
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `SECRETS_ENCRYPTION_KEY must decode to ${KEY_BYTES} bytes, got ${key.length}. ` +
        "It should be base64 of 32 random bytes.",
    );
  }

  cachedKey = key;
  return key;
}

/** True when a key is configured and usable, without throwing. */
export function secretsAvailable(): boolean {
  try {
    masterKey();
    return true;
  } catch {
    return false;
  }
}

/**
 * Encrypts a secret, bound to the organisation it belongs to.
 *
 * Returns `v1.<iv>.<tag>.<ciphertext>`, all base64url. One string, so it is one
 * column and there is no way to store the IV and forget the tag.
 */
export function encryptSecret(plaintext: string, organisationId: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, masterKey(), iv);
  cipher.setAAD(Buffer.from(organisationId, "utf8"));

  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return [
    FORMAT,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

/**
 * Decrypts a secret for the organisation it was encrypted for.
 *
 * Throws on a wrong organisation, a tampered ciphertext or a rotated key. All
 * three are the same class of event — this value cannot be trusted — and none
 * of them should return a string.
 */
export function decryptSecret(encoded: string, organisationId: string): string {
  const parts = encoded.split(".");
  if (parts.length !== 4 || parts[0] !== FORMAT) {
    throw new Error("Stored secret is not in a recognised format.");
  }

  const [, ivPart, tagPart, dataPart] = parts;
  const decipher = createDecipheriv(
    ALGORITHM,
    masterKey(),
    Buffer.from(ivPart!, "base64url"),
  );
  decipher.setAAD(Buffer.from(organisationId, "utf8"));
  decipher.setAuthTag(Buffer.from(tagPart!, "base64url"));

  try {
    return Buffer.concat([
      decipher.update(Buffer.from(dataPart!, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Deliberately not the underlying message, which differs between "bad tag"
    // and "bad key" and would tell an attacker which one they got wrong.
    throw new Error("Stored secret could not be decrypted.");
  }
}

/**
 * Shows enough of a credential to recognise it, and not enough to use it.
 *
 * An admin who has connected two Stripe accounts needs to tell them apart on a
 * settings screen. Four trailing characters does that; anything more starts
 * being useful to someone reading over a shoulder.
 */
export function maskSecret(plaintext: string): string {
  if (plaintext.length <= 8) return "••••";
  return `••••${plaintext.slice(-4)}`;
}

/**
 * Constant-time string comparison for signatures and tokens.
 *
 * `===` on a signature leaks its prefix through timing. The length check first
 * is not a leak worth caring about — signature lengths are fixed and public —
 * but timingSafeEqual throws on a length mismatch, so it has to happen.
 */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
