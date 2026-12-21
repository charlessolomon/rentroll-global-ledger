import { ExternalLink, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/kit/Pill";
import { describeApiError } from "@/lib/form-errors";
import { formatDate } from "@/lib/portfolio";
import { formatDecimal } from "@/lib/money";
import {
  useApplicationScreening,
  useOrderScreening,
  useRefreshScreening,
  type ScreeningRow,
} from "@/lib/queries";

const STATUS: Record<
  string,
  { label: string; tone: "paid" | "due" | "overdue" | "muted" | "info" }
> = {
  requested: { label: "Invited", tone: "due" },
  pending: { label: "In progress", tone: "due" },
  complete: { label: "Complete", tone: "paid" },
  cancelled: { label: "Cancelled", tone: "muted" },
  error: { label: "Failed", tone: "overdue" },
};

const RESULT: Record<string, { label: string; tone: "paid" | "overdue" | "muted" }> = {
  clear: { label: "Clear", tone: "paid" },
  consider: { label: "Consider", tone: "overdue" },
  not_available: { label: "Not available", tone: "muted" },
};

export function ScreeningPanel({
  applicationId,
  canReview,
  screeningEnabled,
}: {
  applicationId: string;
  canReview: boolean;
  screeningEnabled: boolean;
}) {
  const { data } = useApplicationScreening(applicationId);
  const order = useOrderScreening();
  const refresh = useRefreshScreening();

  const screenings = data?.screenings ?? [];
  const income = data?.income ?? [];
  const open = screenings.find((row) => row.status === "requested" || row.status === "pending");

  if (!screeningEnabled && screenings.length === 0 && income.length === 0) return null;

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
            <ShieldCheck className="h-4 w-4 text-muted-foreground" aria-hidden />
            Screening
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Ordered from a licensed agency, which invites the applicant directly. The report itself
            stays with the agency — only the outcome is recorded here.
          </p>
        </div>
        {canReview && screeningEnabled ? (
          <Button
            size="sm"
            disabled={Boolean(open) || order.isPending}
            onClick={() =>
              order.mutate(
                { applicationId },
                {
                  onSuccess: (result) =>
                    toast.success(`Screening ordered with ${result.provider}.`),
                  onError: (cause) =>
                    toast.error("The screening was not ordered", {
                      description: describeApiError(cause),
                    }),
                },
              )
            }
          >
            {order.isPending ? "Ordering…" : open ? "In progress" : "Order screening"}
          </Button>
        ) : null}
      </div>

      {screenings.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">
          {screeningEnabled
            ? "Nothing ordered yet."
            : "Consumer-report screening applies to United States properties only."}
        </p>
      ) : (
        <ul className="mt-4 divide-y divide-border">
          {screenings.map((row) => (
            <ScreeningRowView
              key={row.id}
              row={row}
              applicationId={applicationId}
              canReview={canReview}
              onRefresh={() =>
                refresh.mutate(
                  { screeningId: row.id, applicationId },
                  {
                    onError: (cause) =>
                      toast.error("Could not refresh", { description: describeApiError(cause) }),
                  },
                )
              }
              refreshing={refresh.isPending}
            />
          ))}
        </ul>
      )}

      {income.length > 0 ? (
        <div className="mt-5 border-t border-border pt-4">
          <h4 className="text-sm font-medium">Income verified from bank data</h4>
          <ul className="mt-2 space-y-2">
            {income.map((row) => (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <span className="flex items-center gap-2">
                  <Pill tone={row.status === "verified" ? "paid" : "muted"}>
                    {row.status === "verified" ? "Verified" : "Not available"}
                  </Pill>
                  {row.employerName ? (
                    <span className="text-muted-foreground">{row.employerName}</span>
                  ) : null}
                </span>
                <span className="tabular">
                  {row.amount ? (
                    <>
                      {formatDecimal(row.amount.amount, row.amount.currency)}
                      <span className="ml-1 text-xs text-muted-foreground">
                        {row.cadence === "annual" ? "per year" : "per month"}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-muted-foreground">{row.lastError ?? "—"}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            Confirmed by {income[0]?.provider === "plaid" ? "Plaid" : "a development placeholder"}{" "}
            with the applicant&apos;s consent. Bank credentials are never stored.
          </p>
        </div>
      ) : null}
    </section>
  );
}

function ScreeningRowView({
  row,
  canReview,
  onRefresh,
  refreshing,
}: {
  row: ScreeningRow;
  applicationId: string;
  canReview: boolean;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const status = STATUS[row.status] ?? { label: row.status, tone: "muted" as const };
  const result = row.result ? RESULT[row.result] : null;

  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Pill tone={status.tone}>{status.label}</Pill>
          {result ? <Pill tone={result.tone}>{result.label}</Pill> : null}
          <span className="text-sm font-medium">{row.provider}</span>
          <span className="text-xs text-muted-foreground">
            ordered {formatDate(row.requestedAt.slice(0, 10))}
            {row.requestedByName ? ` by ${row.requestedByName}` : ""}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {row.providerUrl ? (
            <a
              href={row.providerUrl}
              target="_blank"
              rel="noreferrer"
              className="focus-ringed inline-flex h-9 items-center gap-1 rounded-md border border-border px-2.5 text-xs hover:bg-muted"
            >
              <ExternalLink className="h-3 w-3" aria-hidden /> Open
            </a>
          ) : null}
          {canReview && row.status !== "complete" ? (
            <Button size="sm" variant="ghost" onClick={onRefresh} disabled={refreshing}>
              <RefreshCw className="mr-1.5 h-3 w-3" aria-hidden /> Check
            </Button>
          ) : null}
        </div>
      </div>

      {row.result ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Reported by {row.agency.name}. A decision less favourable than advertised requires an
          adverse action notice naming them.
        </p>
      ) : null}
      {row.lastError ? <p className="mt-1 text-xs text-overdue">{row.lastError}</p> : null}
    </li>
  );
}
