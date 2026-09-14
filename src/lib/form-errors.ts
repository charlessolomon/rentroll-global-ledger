import { ApiError } from "./api-client";
import { IMPORT_COLUMNS } from "./csv";

/**
 * TURNING AN API ERROR INTO SOMETHING A PERSON CAN ACT ON.
 *
 * The API answers a failed validation with `{ code: "bad_request", message:
 * "The request did not validate.", fields: { yearBuilt: ["..."] } }`. Every
 * call site used to toast `error.message` alone, which told the user only that
 * something, somewhere, was wrong — and dropped the one part of the envelope
 * that named the offending input.
 *
 * `describeApiError` folds the field detail back into the sentence. `fieldErrors`
 * hands the same detail to a form so it can mark the input itself, which is the
 * better signal when the form is on screen; the toast is the backstop for when
 * it is not.
 */

/** Field paths as the API spells them, mapped to the label the form shows. */
const FIELD_LABELS: Record<string, string> = {
  name: "Name",
  addressLine: "Street address",
  city: "City",
  region: "State or region",
  jurisdictionCode: "Jurisdiction",
  propertyType: "Type",
  yearBuilt: "Year built",
  description: "Description",
  applicationFeeMode: "Application fee",
  applicationFeeAmount: "Application fee amount",
  applicationFeeCurrency: "Fee currency",
  rent: "Rent",
  rentAmount: "Rent",
  rentCycle: "Rent cycle",
  startDate: "Start date",
  endDate: "End date",
  depositAmount: "Deposit",
  amount: "Amount",
  receivedOn: "Date received",
  reference: "Reference",
  email: "Email",
  phone: "Phone",
  rateAmount: "Rate",
  rateUnit: "Rate unit",
};

/** The import wizard names its own columns; reuse those labels verbatim. */
for (const column of IMPORT_COLUMNS) {
  FIELD_LABELS[column.key] ??= column.label;
}

export function labelForField(path: string): string {
  // Body paths arrive as "body/yearBuilt" or "rows.3.rentCycle". The last
  // segment is the field; anything before it is structure the user never typed.
  const leaf = path.split(/[./]/).filter(Boolean).pop() ?? path;
  return (
    FIELD_LABELS[leaf] ??
    // Fall back to de-camel-casing, so an unmapped field still reads as English
    // rather than as an identifier.
    leaf.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())
  );
}

/** Field messages keyed by the leaf field name, for inline display on a form. */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || !error.fields) return {};

  const out: Record<string, string> = {};
  for (const [path, messages] of Object.entries(error.fields)) {
    const leaf = path.split(/[./]/).filter(Boolean).pop() ?? path;
    const first = messages[0];
    if (first) out[leaf] = first;
  }
  return out;
}

/**
 * One sentence fit for a toast.
 *
 * Names the fields when the API named them, because "The request did not
 * validate" sends someone hunting across a fourteen-field form.
 */
export function describeApiError(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return error instanceof Error && error.message
      ? error.message
      : "Something went wrong. Please try again.";
  }

  const entries = Object.entries(error.fields ?? {});

  if (entries.length > 0) {
    // Two at most. A list of nine field names in a toast is a wall, and the
    // form marks each one anyway.
    const named = entries.slice(0, 2).map(([path, messages]) => {
      const message = messages[0] ?? "is not valid.";
      // The server's own wording is usually the more precise one ("Number must
      // be less than or equal to 2100"); keep it, prefixed by the field.
      return `${labelForField(path)}: ${message.replace(/\.$/, "")}`;
    });
    const rest = entries.length - named.length;
    return `${named.join("; ")}${rest > 0 ? `; and ${rest} more field${rest === 1 ? "" : "s"}` : ""}.`;
  }

  if (error.status === 0) return error.message;
  if (error.code === "forbidden") return error.message || "Your role cannot do that.";
  if (error.status >= 500) {
    return error.requestId ? `${error.message} (reference ${error.requestId})` : error.message;
  }

  return error.message;
}
