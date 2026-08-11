import type { ReactNode } from "react";
import { AlertTriangle, Lock, RefreshCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api-client";

/**
 * The three states every server-backed screen has, in one place.
 *
 * Before this, data was synchronous seed arrays and none of these existed. A
 * network introduces all three at once, and handling them ad hoc in sixteen
 * routes guarantees they are handled inconsistently — which users read as the
 * app being broken rather than merely slow.
 *
 * The error copy is deliberately specific. "Something went wrong" tells a
 * letting agent nothing; whether their session expired, they lack permission,
 * or the connection dropped changes what they should do next.
 */

interface QueryStateProps {
  isLoading: boolean;
  error: ApiError | Error | null;
  isEmpty?: boolean;
  onRetry?: (() => void) | undefined;
  /** Rows to shape the skeleton to. Defaults to a table-ish block. */
  skeleton?: ReactNode;
  empty?: ReactNode;
  children: ReactNode;
}

export function QueryState({
  isLoading,
  error,
  isEmpty = false,
  onRetry,
  skeleton,
  empty,
  children,
}: QueryStateProps) {
  if (isLoading) return <>{skeleton ?? <TableSkeleton />}</>;
  if (error) return <QueryError error={error} onRetry={onRetry} />;
  if (isEmpty && empty) return <>{empty}</>;
  return <>{children}</>;
}

export function QueryError({
  error,
  onRetry,
}: {
  error: ApiError | Error;
  // Explicit `| undefined` because exactOptionalPropertyTypes distinguishes an
  // absent property from one passed as undefined, and this is forwarded from a
  // caller whose own onRetry is optional.
  onRetry?: (() => void) | undefined;
}) {
  const api = error instanceof ApiError ? error : null;

  // A 404 from this API frequently means "outside your scope", because scope
  // is expressed as absence rather than as a refusal. Saying "not found" to
  // someone looking at a record they were told about is confusing, so the
  // permission framing is used for both.
  const presentation =
    api?.code === "forbidden" || api?.code === "not_found"
      ? {
          icon: Lock,
          title: "You do not have access to this",
          body: "Your role or property scope does not cover this record. An administrator can widen it.",
          retryable: false,
        }
      : api?.status === 0
        ? {
            icon: WifiOff,
            title: "No connection",
            body: "We could not reach the server. Check your connection and try again.",
            retryable: true,
          }
        : api?.code === "rate_limited"
          ? {
              icon: AlertTriangle,
              title: "Too many requests",
              body: "Give it a moment and try again.",
              retryable: true,
            }
          : {
              icon: AlertTriangle,
              title: "That did not load",
              body: api?.message ?? "An unexpected error occurred.",
              retryable: true,
            };

  const Icon = presentation.icon;

  return (
    <div
      role="alert"
      className="flex flex-col items-center justify-center gap-3 rounded-lg border border-border bg-elevated px-6 py-12 text-center"
    >
      <Icon className="h-6 w-6 text-muted-foreground" aria-hidden />
      <div>
        <p className="text-sm font-medium">{presentation.title}</p>
        <p className="mt-1 max-w-sm text-sm text-muted-foreground">{presentation.body}</p>
      </div>

      {presentation.retryable && onRetry ? (
        <Button variant="outline" onClick={onRetry} className="mt-1 h-9">
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          Try again
        </Button>
      ) : null}

      {/* The request id is what makes a support conversation tractable: it ties
          this exact failure to a line in the server log and the audit trail. */}
      {api?.requestId ? (
        <p className="mt-1 font-mono text-[0.7rem] text-muted-foreground">
          Reference {api.requestId}
        </p>
      ) : null}
    </div>
  );
}

export function TableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      {Array.from({ length: rows }).map((_, index) => (
        <Skeleton key={index} className="h-14 w-full rounded-lg" />
      ))}
    </div>
  );
}

export function CardGridSkeleton({ cards = 6 }: { cards?: number }) {
  return (
    <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      {Array.from({ length: cards }).map((_, index) => (
        <div key={index} className="overflow-hidden rounded-xl border border-border">
          <Skeleton className="aspect-[16/9] w-full rounded-none" />
          <div className="space-y-2 p-4">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function StatSkeleton({ tiles = 4 }: { tiles?: number }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading…</span>
      {Array.from({ length: tiles }).map((_, index) => (
        <div key={index} className="rounded-xl border border-border p-5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="mt-3 h-7 w-32" />
        </div>
      ))}
    </div>
  );
}
