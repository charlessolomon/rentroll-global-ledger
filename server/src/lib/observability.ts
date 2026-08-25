import * as Sentry from "@sentry/node";
import { env } from "../env.js";

/**
 * ERROR REPORTING
 *
 * Until this existed, the only record of a production failure was a pino line
 * on Render's log tail. That is enough to confirm a failure someone has already
 * reported, and useless for noticing one nobody has — which is most of them.
 *
 * THREE RULES SHAPE THIS FILE.
 *
 * 1. IT IS OPTIONAL. With no DSN configured nothing initialises and every
 *    function here is a no-op, so development and CI are unaffected and a
 *    missing DSN can never be the reason the service fails to start.
 *
 * 2. ONLY OUR BUGS. A 404, a 403, a failed validation and a rate-limit are all
 *    the system working. Reporting them buries the twelve real defects a month
 *    under ten thousand events, and the practical result of a noisy error
 *    tracker is that nobody reads it. Only 5xx and genuinely unhandled throws
 *    are sent.
 *
 * 3. THE REDACTION LIST IS THE SAME ONE. app.ts already refuses to let a
 *    credential or a regulated identifier into the log stream. Sentry is
 *    another log stream — a third party's, outside our infrastructure — so the
 *    same rules apply, more strictly. The NIN in particular is never persisted
 *    anywhere by design (see lib/identity.ts), and that promise does not stop
 *    at the boundary of a vendor's SDK.
 */

/** Anything matching these is removed from an event before it leaves. */
const SENSITIVE_KEY = /^(authorization|cookie|set-cookie|x-supabase-auth)$/i;
const SENSITIVE_FIELD =
  /(password|token|access_token|refresh_token|secret|serviceRoleKey|service_role|apikey|api_key|nin|national_identity_number)/i;

const REDACTED = "[redacted]";

let initialised = false;

/**
 * Walks an event and removes anything that should never leave the building.
 *
 * Deliberately recursive and key-based rather than value-based: a regular
 * expression over values would have to guess what a credential looks like, and
 * would miss the one shape nobody anticipated. The key is what we know.
 */
function scrub(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== "object") return value;

  if (Array.isArray(value)) return value.map((entry) => scrub(entry, depth + 1));

  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    result[key] =
      SENSITIVE_KEY.test(key) || SENSITIVE_FIELD.test(key) ? REDACTED : scrub(entry, depth + 1);
  }
  return result;
}

/**
 * Starts error reporting, if it is configured.
 *
 * Call before building the app, so a failure during startup is still reported.
 */
export function initObservability(): void {
  if (initialised || !env.SENTRY_DSN) return;

  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT ?? env.NODE_ENV,
    // Set by Render to the deployed commit, which is what turns "this broke"
    // into "this broke in that change".
    release: env.RENDER_GIT_COMMIT ?? undefined,

    // OFF by default. Tracing on every request is the expensive part of an APM
    // and the least useful at this size; turn it up deliberately when there is
    // a latency question worth the sampling.
    tracesSampleRate: env.SENTRY_TRACES_SAMPLE_RATE,

    // Never attach IP addresses, cookies or request bodies automatically. What
    // reaches Sentry is what this file has explicitly allowed.
    sendDefaultPii: false,

    beforeSend(event) {
      if (event.request) {
        delete event.request.cookies;
        delete event.request.data;
        if (event.request.headers) {
          event.request.headers = scrub(event.request.headers) as Record<string, string>;
        }
      }
      if (event.extra) event.extra = scrub(event.extra) as Record<string, unknown>;
      if (event.contexts) event.contexts = scrub(event.contexts) as typeof event.contexts;
      // The user is identified by id only. An email address is personal data
      // that adds nothing to a stack trace. An event carrying a user with no
      // id has nothing left worth keeping, so the whole field goes.
      if (event.user) {
        const { id } = event.user;
        if (id === undefined) delete event.user;
        else event.user = { id };
      }
      return event;
    },
  });

  initialised = true;
}

/** True when errors are actually going somewhere. */
export function observabilityEnabled(): boolean {
  return initialised;
}

export interface ErrorContext {
  requestId?: string | undefined;
  userId?: string | undefined;
  organisationId?: string | undefined;
  method?: string | undefined;
  route?: string | undefined;
}

/**
 * Reports a server-side fault.
 *
 * The context is deliberately narrow — ids and the route, never the payload —
 * because that is enough to find the request in the logs, and the logs are
 * where the detail belongs.
 */
export function captureError(error: unknown, context: ErrorContext = {}): void {
  if (!initialised) return;

  Sentry.withScope((scope) => {
    if (context.requestId) scope.setTag("request_id", context.requestId);
    if (context.route) scope.setTag("route", context.route);
    if (context.method) scope.setTag("method", context.method);
    if (context.organisationId) scope.setTag("organisation_id", context.organisationId);
    if (context.userId) scope.setUser({ id: context.userId });
    Sentry.captureException(error);
  });
}

/**
 * Exported for tests. The scrubber is the only thing standing between a stack
 * trace and a third party's servers, so it is asserted directly rather than
 * inferred from an event that did not happen to contain anything sensitive.
 */
export const __testing = { scrub };

/**
 * Waits for queued events to be sent.
 *
 * Matters most for the cron: a short-lived process that exits immediately
 * after a failure exits before the report leaves, so the one run that needed
 * reporting is the one that reports nothing.
 */
export async function flushObservability(timeoutMs = 2_000): Promise<void> {
  if (!initialised) return;
  try {
    await Sentry.flush(timeoutMs);
  } catch {
    // Never let telemetry failure change the exit path.
  }
}
