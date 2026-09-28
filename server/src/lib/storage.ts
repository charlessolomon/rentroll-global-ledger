import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "../env.js";
import { badRequest, internal } from "./errors.js";

/**
 * Object storage, reached only from here.
 *
 * THIS MODULE HOLDS THE SERVICE ROLE KEY. That key bypasses RLS entirely, so
 * nothing in it may take a caller-supplied path and act on it: every function
 * builds its own key from an organisation id the caller has already been
 * authorised against, and refuses anything that tries to escape that prefix.
 *
 * The browser never talks to storage with a token of its own. It asks the API
 * for a short-lived signed URL, and the API answers only after the same access
 * checks it runs for any other read. That keeps the four access layers in one
 * place instead of duplicating them as storage policies that would drift.
 */

const BUCKET = "rentroll";

/** Long enough to upload a photo on a bad connection, short enough to be
 *  useless if it leaks into a log. */
const UPLOAD_URL_TTL_SECONDS = 15 * 60;

/** Download URLs are embedded in pages that may sit open for a while. */
const DOWNLOAD_URL_TTL_SECONDS = 60 * 60;

let client: SupabaseClient | null = null;

function admin(): SupabaseClient {
  if (!client) {
    client = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return client;
}

/**
 * Object keys are `<organisationId>/<kind>/<uuid><ext>`.
 *
 * The organisation id leads so that a signing mistake is visible in the key
 * itself rather than only in an access log, and so a whole tenant's media can
 * be located or removed without a database lookup.
 */
export type MediaKind =
  | "property"
  | "unit"
  | "work-order"
  | "payment-proof"
  | "document"
  | "organisation"
  // Move-in and move-out photographs. Kept as its own kind rather than folded
  // into "unit" because it is evidence behind a deposit deduction and must
  // survive the tenancy — and the unit — that produced it.
  | "inspection";

const KINDS: readonly MediaKind[] = [
  "property",
  "unit",
  "work-order",
  "payment-proof",
  "document",
  "organisation",
  "inspection",
];

const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "application/pdf": ".pdf",
};

export function isAllowedContentType(contentType: string): boolean {
  return Object.hasOwn(EXTENSION_BY_TYPE, contentType);
}

/**
 * A signed URL the browser can PUT one object to.
 *
 * The key is generated here, never accepted from the caller — a caller-supplied
 * key is a path-traversal bug waiting to happen when the signer bypasses RLS.
 */
export async function createUploadUrl(
  organisationId: string,
  kind: MediaKind,
  contentType: string,
): Promise<{ path: string; uploadUrl: string; token: string; expiresIn: number }> {
  if (!KINDS.includes(kind)) throw badRequest(`Unknown upload kind: ${kind}`);

  const extension = EXTENSION_BY_TYPE[contentType];
  if (!extension) {
    throw badRequest(
      `${contentType} cannot be uploaded. Allowed: ${Object.keys(EXTENSION_BY_TYPE).join(", ")}.`,
    );
  }

  const path = `${organisationId}/${kind}/${crypto.randomUUID()}${extension}`;

  const { data, error } = await admin()
    .storage.from(BUCKET)
    .createSignedUploadUrl(path, { upsert: false });

  if (error || !data) {
    throw internal("Could not prepare the upload.", error);
  }

  return {
    path: data.path,
    uploadUrl: data.signedUrl,
    token: data.token,
    expiresIn: UPLOAD_URL_TTL_SECONDS,
  };
}

/**
 * Signed read URLs for stored objects.
 *
 * `organisationId` is the authorisation boundary: a path outside that prefix is
 * dropped rather than signed. The caller has already been checked against the
 * organisation, but this module cannot verify that a given object belongs to a
 * record the caller may see, so the prefix is the guarantee it can make.
 *
 * Anything already an absolute URL is returned untouched. The demo seed points
 * at picsum, and existing rows should not 404 because storage arrived later.
 */
export async function signPaths(
  organisationId: string,
  paths: readonly string[],
): Promise<Record<string, string>> {
  const signed: Record<string, string> = {};
  const toSign: string[] = [];

  for (const path of paths) {
    if (!path) continue;
    if (/^https?:\/\//i.test(path)) {
      signed[path] = path;
      continue;
    }
    if (!path.startsWith(`${organisationId}/`)) continue;
    toSign.push(path);
  }

  if (toSign.length === 0) return signed;

  const { data, error } = await admin()
    .storage.from(BUCKET)
    .createSignedUrls(toSign, DOWNLOAD_URL_TTL_SECONDS);

  // A missing object must not fail the whole page. The record still exists and
  // is worth showing; the image is what is absent.
  if (error || !data) return signed;

  for (const entry of data) {
    if (entry.signedUrl && entry.path) signed[entry.path] = entry.signedUrl;
  }

  return signed;
}

/** Convenience for a single path. Returns null rather than throwing so a
 *  missing image degrades to a placeholder. */
export async function signPath(
  organisationId: string,
  path: string | null,
): Promise<string | null> {
  if (!path) return null;
  const signed = await signPaths(organisationId, [path]);
  return signed[path] ?? null;
}

export async function putObject(
  organisationId: string,
  kind: MediaKind,
  contentType: string,
  bytes: Uint8Array,
): Promise<string> {
  if (!KINDS.includes(kind)) throw badRequest(`Unknown upload kind: ${kind}`);
  const extension = EXTENSION_BY_TYPE[contentType];
  if (!extension) throw badRequest(`${contentType} cannot be stored.`);

  const path = `${organisationId}/${kind}/${crypto.randomUUID()}${extension}`;
  const { error } = await admin()
    .storage.from(BUCKET)
    .upload(path, bytes, { contentType, upsert: false });
  if (error) throw internal("Could not store the attachment.", error);
  return path;
}
