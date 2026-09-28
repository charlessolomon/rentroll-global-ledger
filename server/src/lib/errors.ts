/**
 * One error taxonomy for the whole service.
 *
 * Two rules, both about not leaking:
 *
 *   A client is told `code` and `message`. Nothing else crosses the boundary —
 *   no SQL, no constraint names, no stack. `detail` is logged and dropped.
 *
 *   NOT FOUND and FORBIDDEN are deliberately conflated for tenant-owned rows.
 *   Telling an agent scoped to two properties that a third "exists but is
 *   forbidden" leaks the existence of records they must not know about. The
 *   scope rule is "absent, not hidden", and the API says the same thing.
 */

export type ErrorCode =
  | "bad_request"
  | "unauthenticated"
  | "forbidden"
  | "mfa_required"
  | "not_found"
  | "conflict"
  | "unprocessable"
  | "rate_limited"
  | "internal";

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  // 403, not 401. The caller IS authenticated; the session simply does not
  // carry enough assurance for this particular action. A 401 would send the
  // browser to the sign-in screen, which is the wrong remedy — signing in
  // again with the same single factor changes nothing.
  mfa_required: 403,
  not_found: 404,
  conflict: 409,
  unprocessable: 422,
  rate_limited: 429,
  internal: 500,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  /** Logged, never serialised to the client. */
  readonly detail: Record<string, unknown> | undefined;
  readonly expose: boolean;

  constructor(
    code: ErrorCode,
    message: string,
    options: { detail?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.statusCode = STATUS[code];
    this.detail = options.detail;
    this.expose = code !== "internal";
  }
}

export const badRequest = (message: string, detail?: Record<string, unknown>) =>
  new AppError("bad_request", message, detail ? { detail } : {});

export const unauthenticated = (message = "Authentication required.") =>
  new AppError("unauthenticated", message);

/**
 * Use only where the caller is already known to be able to see the record and
 * is being refused a specific ACTION on it — voiding a payment, sending a
 * statement. For "may not see it at all", use notFound.
 */
export const forbidden = (message: string, detail?: Record<string, unknown>) =>
  new AppError("forbidden", message, detail ? { detail } : {});

/**
 * The caller is permitted, but the session has not proved a second factor.
 *
 * Distinct from `forbidden` because the remedy is completely different and the
 * frontend has to be able to tell them apart: `forbidden` means ask an admin,
 * `mfa_required` means enrol a second factor and re-authenticate. Collapsing
 * the two would leave a finance manager staring at "this role cannot void a
 * payment" for a role that plainly can.
 */
export const stepUpRequired = (message: string, detail?: Record<string, unknown>) =>
  new AppError("mfa_required", message, detail ? { detail } : {});

export const notFound = (what = "Record") => new AppError("not_found", `${what} not found.`);

export const conflict = (message: string, detail?: Record<string, unknown>) =>
  new AppError("conflict", message, detail ? { detail } : {});

export const unprocessable = (message: string, detail?: Record<string, unknown>) =>
  new AppError("unprocessable", message, detail ? { detail } : {});

export const internal = (message: string, cause?: unknown) =>
  new AppError("internal", message, cause !== undefined ? { cause } : {});

// --------------------------------------------------------------- postgres

interface PgErrorShape {
  code?: string;
  constraint?: string;
  detail?: string;
  table?: string;
  message?: string;
}

/**
 * A `.code` property alone is not enough to identify a Postgres error — plenty
 * of things carry one, including this module's own AppError, whose code is a
 * word like "not_found". Requiring the SQLSTATE shape (five alphanumerics)
 * stops a domain error being parsed as a database error and downgraded to a
 * generic 500.
 */
const SQLSTATE = /^[0-9A-Z]{5}$/;

function isPgError(error: unknown): error is PgErrorShape {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const { code } = error as { code?: unknown };
  return typeof code === "string" && SQLSTATE.test(code);
}

/**
 * Translates Postgres failures into the taxonomy. The database is the last
 * line of defence and its constraints fire on races the application layer
 * checked but could not hold a lock through — a unique violation here is a
 * genuine concurrent-write conflict, not a bug.
 */
export function translatePgError(error: unknown): AppError {
  // Domain errors pass through untouched. The transaction helpers funnel
  // EVERY throw from their callback through here, and a callback that raises
  // notFound() or forbidden() deliberately must not have it rewritten as an
  // "unexpected database error" — that would turn every 403 and 404 in the API
  // into a 500 and hide the refusal from the caller entirely.
  if (error instanceof AppError) {
    return error;
  }

  if (!isPgError(error) || typeof error.code !== "string") {
    return internal("Unexpected database error.", error);
  }

  const detail: Record<string, unknown> = {
    pgCode: error.code,
    constraint: error.constraint,
    table: error.table,
  };

  switch (error.code) {
    case "23505": // unique_violation
      if (error.constraint === "payments_reference_unique") {
        return new AppError(
          "conflict",
          "A payment with that reference is already recorded. Check it is not the same transfer entered twice, or use the bank's full reference.",
          { detail, cause: error },
        );
      }
      return new AppError("conflict", "That record already exists.", { detail, cause: error });

    case "23503": // foreign_key_violation
      return new AppError("unprocessable", "A referenced record does not exist.", {
        detail,
        cause: error,
      });

    case "23514": // check_violation — includes our assert_* constraint triggers
    case "23P01": // exclusion_violation — overlapping effective-dated rule versions
      return new AppError("unprocessable", constraintMessage(error), { detail, cause: error });

    case "23502": // not_null_violation
      return new AppError("unprocessable", "A required value was missing.", {
        detail,
        cause: error,
      });

    case "42501": // insufficient_privilege — an RLS policy or the append-only guard
      return new AppError("not_found", "Record not found.", { detail, cause: error });

    case "40001": // serialization_failure
    case "40P01": // deadlock_detected
      return new AppError("conflict", "The record changed while you were saving. Try again.", {
        detail,
        cause: error,
      });

    case "57014": // query_canceled — statement timeout
      return new AppError("internal", "The request took too long.", { detail, cause: error });

    default:
      return new AppError("internal", "Unexpected database error.", { detail, cause: error });
  }
}

/**
 * Our constraint triggers raise messages written for a human ("Role X belongs
 * to organisation Y"). Those are safe and useful to surface. Postgres's own
 * constraint text is not, so anything else becomes a generic message.
 */
function constraintMessage(error: PgErrorShape): string {
  const raised = error.message ?? "";
  const isOurs = /organisation|jurisdiction|scope|charge|payment|allocation/i.test(raised);
  return isOurs && raised.length < 300 ? raised : "That change is not allowed.";
}
