import { apiFetch } from "@/lib/api-client";

/**
 * Uploading a file, from the browser.
 *
 * Three steps, and the middle one deliberately does not go through the API:
 *
 *   1. ask the API for a signed URL — it checks permission and builds the key;
 *   2. PUT the bytes straight to storage — a phone photo is several megabytes
 *      and routing it through the API would double the transfer, occupy a
 *      request slot for the duration, and buy nothing;
 *   3. hand the returned PATH to whichever endpoint owns the record.
 *
 * The browser never holds a storage credential and never chooses a key. It
 * receives a URL that is valid for one object for a few minutes.
 *
 * A path is not a URL. Paths are what get stored; `signMedia` turns them back
 * into fetchable URLs at render time, and those expire.
 */

export type UploadKind =
  "property" | "unit" | "work-order" | "payment-proof" | "document" | "organisation" | "inspection";

interface SignedUpload {
  path: string;
  uploadUrl: string;
  token: string;
  expiresIn: number;
}

export class UploadError extends Error {
  // `override` because Error already declares `cause` under ES2022.
  override readonly cause: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "UploadError";
    this.cause = cause;
  }
}

/** Uploads one file and resolves to the stored path. */
export async function uploadFile(
  organisationId: string,
  kind: UploadKind,
  file: File,
  options: { signal?: AbortSignal } = {},
): Promise<string> {
  const signed = await apiFetch<SignedUpload>(`/v1/organisations/${organisationId}/uploads`, {
    method: "POST",
    body: { kind, contentType: file.type },
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const response = await fetch(signed.uploadUrl, {
    method: "PUT",
    headers: { "content-type": file.type },
    body: file,
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (!response.ok) {
    // The signed URL is single-use and short-lived, so a failure here is
    // usually an expiry or a size rejection — both worth saying plainly.
    throw new UploadError(
      response.status === 413
        ? "That file is too large. The limit is 15 MB."
        : "The upload did not complete. Try again.",
    );
  }

  return signed.path;
}

/** Uploads several files, preserving order. */
export async function uploadFiles(
  organisationId: string,
  kind: UploadKind,
  files: readonly File[],
  options: { signal?: AbortSignal } = {},
): Promise<string[]> {
  const paths: string[] = [];
  // Sequential on purpose: these are typically phone photos on a Lagos mobile
  // connection, and three parallel multi-megabyte PUTs is how you get three
  // timeouts instead of three uploads.
  for (const file of files) {
    paths.push(await uploadFile(organisationId, kind, file, options));
  }
  return paths;
}

/**
 * Turns stored paths into URLs that can be put in `src`.
 *
 * Signed URLs expire, so the result is for immediate rendering and must not be
 * persisted anywhere. Anything already absolute is passed straight back, which
 * is what keeps the demo seed's picsum images working alongside real uploads.
 */
export async function signMedia(
  organisationId: string,
  paths: readonly string[],
): Promise<Record<string, string>> {
  const wanted = paths.filter(Boolean);
  if (wanted.length === 0) return {};

  const { urls } = await apiFetch<{ urls: Record<string, string> }>(
    `/v1/organisations/${organisationId}/media/sign`,
    { method: "POST", body: { paths: wanted } },
  );
  return urls;
}
