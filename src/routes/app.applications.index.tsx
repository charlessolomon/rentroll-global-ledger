import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { BadgeCheck, ClipboardList, ShieldAlert } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { DensityToggle, SortableHead } from "@/components/kit/TableTools";
import { useRowNavigation, useTableDensity, useTableSort } from "@/lib/table-tools";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import { useApplications } from "@/lib/queries";
import { formatDate } from "@/lib/portfolio";
import { formatDecimal } from "@/lib/money";
import type { BackgroundCheckStatus } from "@/lib/queries";
import { BackgroundCheckPill } from "@/components/applications/BackgroundCheck";
import { InboundApplications } from "@/components/applications/InboundApplications";

export const Route = createFileRoute("/app/applications/")({
  head: () => ({
    meta: [
      { title: "Applications | Rentroll" },
      {
        name: "description",
        content:
          "Applications awaiting review, with verification status, income against rent and fee status.",
      },
    ],
  }),
  component: ApplicationsPage,
});

const STATUS_TONE: Record<string, "paid" | "due" | "overdue" | "muted"> = {
  approved: "paid",
  declined: "overdue",
  submitted: "due",
  in_review: "due",
  info_requested: "due",
  incomplete: "muted",
  withdrawn: "muted",
};

function ApplicationsPage() {
  const [status, setStatus] = useState("all");
  const { data, isLoading, error, refetch } = useApplications(
    status === "all" ? undefined : status,
  );

  const applications = data?.applications ?? [];

  const num = (value: unknown) =>
    value && typeof value === "object" && "amount" in value
      ? Number((value as { amount: string }).amount)
      : null;

  const sortAccessors = useMemo(
    () => ({
      applicant: (a: Record<string, unknown>) => String(a["applicantName"] ?? ""),
      applyingFor: (a: Record<string, unknown>) => String(a["propertyName"] ?? ""),
      income: (a: Record<string, unknown>) => num(a["monthlyIncome"]),
      identity: (a: Record<string, unknown>) => String(a["identityOutcome"] ?? ""),
      fee: (a: Record<string, unknown>) => num(a["fee"]),
      submitted: (a: Record<string, unknown>) => String(a["submittedOn"] ?? ""),
      background: (a: Record<string, unknown>) =>
        String((a["backgroundCheck"] as { status?: string } | undefined)?.status ?? ""),
      status: (a: Record<string, unknown>) => String(a["status"] ?? ""),
      decided: (a: Record<string, unknown>) => String(a["decidedOn"] ?? ""),
    }),
    [],
  );

  const { sorted, sort, toggle } = useTableSort(
    applications as Record<string, unknown>[],
    sortAccessors,
  );
  const { density, setDensity, rowClass } = useTableDensity("applications");
  const navigate = useNavigate();
  const { containerProps, rowProps } = useRowNavigation({
    rows: sorted,
    onOpen: (a) =>
      void navigate({
        to: "/app/applications/$applicationId",
        params: { applicationId: String(a["id"]) },
      }),
  });

  return (
    <AppShell
      title="Applications"
      subtitle={isLoading ? "Loading…" : `${applications.length} in your scope`}
      actions={
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[12rem]" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All applications</SelectItem>
            <SelectItem value="submitted">Submitted</SelectItem>
            <SelectItem value="in_review">In review</SelectItem>
            <SelectItem value="info_requested">Information requested</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="declined">Declined</SelectItem>
            <SelectItem value="incomplete">Incomplete</SelectItem>
          </SelectContent>
        </Select>
      }
    >
      <InboundApplications />
      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<TableSkeleton rows={5} />}
        isEmpty={applications.length === 0}
        empty={
          <EmptyState
            icon={<ClipboardList className="h-7 w-7" />}
            title="No applications"
            body="Share a property's application link and submissions will appear here."
          />
        }
      >
        <div className="mb-2 flex justify-end">
          <DensityToggle density={density} onChange={setDensity} />
        </div>

        <div
          className="overflow-x-auto rounded-xl border border-border bg-card shadow-plate"
          {...containerProps}
        >
          <Table className={rowClass}>
            <TableHeader>
              <TableRow>
                <SortableHead sortKey="applicant" sort={sort} onToggle={toggle}>
                  Applicant
                </SortableHead>
                <SortableHead sortKey="applyingFor" sort={sort} onToggle={toggle}>
                  Applying for
                </SortableHead>
                <SortableHead sortKey="income" sort={sort} onToggle={toggle}>
                  Income
                </SortableHead>
                <SortableHead sortKey="identity" sort={sort} onToggle={toggle}>
                  Identity
                </SortableHead>
                <SortableHead sortKey="fee" sort={sort} onToggle={toggle}>
                  Fee
                </SortableHead>
                <SortableHead sortKey="submitted" sort={sort} onToggle={toggle}>
                  Submitted
                </SortableHead>
                <SortableHead sortKey="background" sort={sort} onToggle={toggle}>
                  Background check
                </SortableHead>
                <SortableHead sortKey="status" sort={sort} onToggle={toggle}>
                  Decision
                </SortableHead>
                <SortableHead sortKey="decided" sort={sort} onToggle={toggle}>
                  Decided on
                </SortableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((app, rowIndex) => {
                const income = app["monthlyIncome"] as {
                  amount: string;
                  currency: "NGN" | "USD";
                } | null;
                const fee = app["fee"] as { amount: string; currency: "NGN" | "USD" } | null;
                const identity = app["identityOutcome"] as string | null;
                const status = app["status"] as string;

                return (
                  <TableRow key={app["id"] as string} {...rowProps(rowIndex)}>
                    <TableCell>
                      <Link
                        to="/app/applications/$applicationId"
                        params={{ applicationId: app["id"] as string }}
                        className="focus-ringed block font-medium hover:underline"
                      >
                        {app["applicantName"] as string}
                      </Link>
                      <span className="text-xs text-muted-foreground">
                        {(app["employer"] as string) ?? "No employer given"}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {app["propertyName"] as string}
                      {app["unitLabel"] ? ` · ${app["unitLabel"] as string}` : ""}
                    </TableCell>
                    <TableCell className="tabular text-sm">
                      {income ? formatDecimal(income.amount, income.currency) : "—"}
                      {income ? (
                        <span className="block text-xs text-muted-foreground">per month</span>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {/* Verified / not verified only. The NIN itself is never
                          stored, displayed, or logged anywhere in this product. */}
                      {identity === "verified" ? (
                        <span className="flex items-center gap-1 text-sm">
                          <BadgeCheck className="h-4 w-4 text-paid" aria-hidden />
                          Verified
                        </span>
                      ) : identity === "not_verified" ? (
                        <span className="flex items-center gap-1 text-sm text-overdue">
                          <ShieldAlert className="h-4 w-4" aria-hidden />
                          Not verified
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">Not required</span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">
                      {app["feeStatus"] === "not_required" ? (
                        <span className="text-xs text-muted-foreground">No fee</span>
                      ) : (
                        <>
                          <Pill tone={app["feeStatus"] === "paid" ? "paid" : "due"}>
                            {String(app["feeStatus"]).replace(/_/g, " ")}
                          </Pill>
                          {fee ? (
                            <span className="tabular ml-2 text-xs text-muted-foreground">
                              {formatDecimal(fee.amount, fee.currency)}
                            </span>
                          ) : null}
                        </>
                      )}
                    </TableCell>
                    <TableCell className="tabular text-sm">
                      {app["submittedOn"]
                        ? formatDate(String(app["submittedOn"]).slice(0, 10))
                        : "Not yet"}
                    </TableCell>
                    <TableCell>
                      <BackgroundCheckPill
                        status={
                          ((
                            app["backgroundCheck"] as { status?: BackgroundCheckStatus } | undefined
                          )?.status ?? "not_started") as BackgroundCheckStatus
                        }
                      />
                    </TableCell>
                    <TableCell>
                      <Pill tone={STATUS_TONE[status] ?? "muted"}>
                        {APPLICATION_STATUS[status]?.label ?? status.replace(/_/g, " ")}
                      </Pill>
                    </TableCell>
                    <TableCell className="tabular text-sm">
                      {(status === "approved" || status === "declined") && app["decidedOn"] ? (
                        <>
                          {formatDate(String(app["decidedOn"]).slice(0, 10))}
                          <span className="block text-xs text-muted-foreground">
                            {status === "approved" ? "Approved" : "Declined"}
                            {app["decidedByName"] ? ` by ${app["decidedByName"] as string}` : ""}
                          </span>
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </QueryState>
    </AppShell>
  );
}

/**
 * Shared status presentation, also used by the application detail route.
 * Kept here so both screens describe a status identically — a decision that
 * reads "declined" on one screen and "rejected" on another erodes trust in
 * both.
 */
export const APPLICATION_STATUS: Record<
  string,
  { label: string; tone: "paid" | "due" | "overdue" | "muted" }
> = {
  incomplete: { label: "Incomplete", tone: "muted" },
  submitted: { label: "Submitted", tone: "due" },
  in_review: { label: "In review", tone: "due" },
  info_requested: { label: "Information requested", tone: "due" },
  approved: { label: "Approved", tone: "paid" },
  declined: { label: "Declined", tone: "overdue" },
  withdrawn: { label: "Withdrawn", tone: "muted" },
};

export const FEE_STATUS: Record<string, { label: string; tone: "paid" | "due" | "muted" }> = {
  not_required: { label: "No fee", tone: "muted" },
  unpaid: { label: "Unpaid", tone: "due" },
  paid: { label: "Paid", tone: "paid" },
  waived: { label: "Waived", tone: "muted" },
};
