import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { FileSignature, Search } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { CurrencyStack } from "@/components/kit/Money";
import { EmptyState } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { DensityToggle, SortableHead } from "@/components/kit/TableTools";
import { useRowNavigation, useTableDensity, useTableSort } from "@/lib/table-tools";
import { Input } from "@/components/ui/input";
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
import { RentTimeline } from "@/components/kit/RentTimeline";
import { useTenancies, type TenancySummary } from "@/lib/queries";
import { formatDate } from "@/lib/portfolio";
import { CYCLE_LABEL, formatDecimal } from "@/lib/money";

export const Route = createFileRoute("/app/tenancies/")({
  head: () => ({
    meta: [
      { title: "Lease Management | Rentroll" },
      {
        name: "description",
        content:
          "Every tenancy with its rent, cycle, balance and remaining term, across annual Nigerian and monthly US agreements.",
      },
    ],
  }),
  component: TenanciesPage,
});

/**
 * Rent is ALWAYS shown as an amount PLUS a cycle. ₦4,500,000 per year and
 * $1,850 per month are both "the rent"; a column that dropped the cycle would
 * invite a reader to compare two numbers that are not comparable.
 */
function RentCell({ tenancy }: { tenancy: TenancySummary }) {
  return (
    <div className="text-right">
      <div className="tabular font-medium">
        {formatDecimal(tenancy.rent.amount, tenancy.rent.currency)}
      </div>
      <div className="text-xs text-muted-foreground">{CYCLE_LABEL[tenancy.rentCycle]}</div>
    </div>
  );
}

function TenanciesPage() {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");

  const { data, isLoading, error, refetch } = useTenancies();
  const tenancies = data?.tenancies ?? [];

  const filtered = tenancies.filter((tenancy) => {
    const haystack =
      `${tenancy.tenantName} ${tenancy.propertyName} ${tenancy.unitLabel}`.toLowerCase();
    const matchesQuery = query.trim() === "" || haystack.includes(query.trim().toLowerCase());
    const matchesStatus =
      status === "all" ||
      (status === "expiring" ? tenancy.daysRemaining <= 120 : tenancy.status === status);
    return matchesQuery && matchesStatus;
  });

  const sortAccessors = useMemo(
    () => ({
      tenant: (t: (typeof tenancies)[number]) => t.tenantName,
      property: (t: (typeof tenancies)[number]) => `${t.propertyName} ${t.unitLabel}`,
      rent: (t: (typeof tenancies)[number]) => Number(t.rent.amount),
      balance: (t: (typeof tenancies)[number]) => Number(t.outstanding.amount),
      ends: (t: (typeof tenancies)[number]) => t.daysRemaining,
      registration: (t: (typeof tenancies)[number]) => t.registrationStatus ?? "",
    }),
    [],
  );

  const { sorted, sort, toggle } = useTableSort(filtered, sortAccessors);
  const { density, setDensity, rowClass } = useTableDensity("tenancies");
  const navigate = useNavigate();
  const { containerProps, rowProps } = useRowNavigation({
    rows: sorted,
    onOpen: (tenancy) =>
      void navigate({ to: "/app/tenancies/$tenancyId", params: { tenancyId: tenancy.id } }),
  });

  return (
    <AppShell
      title="Lease Management"
      subtitle={isLoading ? "Loading…" : `${tenancies.length} in your scope`}
    >
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[16rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by tenant, property or unit"
            className="pl-9"
            aria-label="Search tenancies"
          />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[13rem]" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All tenancies</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="expiring">Ending within 120 days</SelectItem>
            <SelectItem value="pending_signature">Awaiting signature</SelectItem>
            <SelectItem value="ended">Ended</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<TableSkeleton rows={6} />}
        isEmpty={filtered.length === 0}
        empty={
          <EmptyState
            icon={<FileSignature className="h-7 w-7" />}
            title={tenancies.length === 0 ? "No tenancies yet" : "No tenancies match"}
            body={
              tenancies.length === 0
                ? "Once a unit is let, its tenancy and payment schedule appear here."
                : "Try a different search term or clear the status filter."
            }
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
                <SortableHead sortKey="tenant" sort={sort} onToggle={toggle}>
                  Tenant
                </SortableHead>
                <SortableHead sortKey="property" sort={sort} onToggle={toggle}>
                  Property
                </SortableHead>
                <SortableHead sortKey="rent" sort={sort} onToggle={toggle} align="right">
                  Rent
                </SortableHead>
                <TableHead className="w-[10rem]">Term</TableHead>
                <SortableHead sortKey="balance" sort={sort} onToggle={toggle} align="right">
                  Balance
                </SortableHead>
                <SortableHead sortKey="ends" sort={sort} onToggle={toggle}>
                  Term ends
                </SortableHead>
                <SortableHead sortKey="registration" sort={sort} onToggle={toggle}>
                  Registration
                </SortableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((tenancy, rowIndex) => (
                <TableRow key={tenancy.id} {...rowProps(rowIndex)}>
                  <TableCell>
                    <Link
                      to="/app/tenancies/$tenancyId"
                      params={{ tenancyId: tenancy.id }}
                      className="focus-ringed block font-medium hover:underline"
                    >
                      {tenancy.tenantName}
                    </Link>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {tenancy.propertyName}
                    <span className="ml-1.5">· {tenancy.unitLabel}</span>
                  </TableCell>
                  <TableCell className="text-right">
                    <RentCell tenancy={tenancy} />
                  </TableCell>
                  {/* The compact timeline. At this width the date rail and
                      labels are dropped — they would collide — leaving what the
                      row is actually asking: how much of the term is paid, and
                      is any of it late. */}
                  <TableCell>
                    <RentTimeline
                      startDate={tenancy.startDate}
                      endDate={tenancy.endDate}
                      segments={tenancy.timeline}
                      density="compact"
                      label={`Rent timeline for ${tenancy.tenantName}`}
                    />
                  </TableCell>
                  <TableCell className="text-right">
                    {Number(tenancy.outstanding.amount) > 0 ? (
                      <CurrencyStack
                        totals={[
                          {
                            currency: tenancy.outstanding.currency,
                            amount: Number(tenancy.outstanding.amount),
                          },
                        ]}
                        tone={tenancy.overdueCount > 0 ? "overdue" : "due"}
                        className="items-end text-sm"
                      />
                    ) : (
                      <span className="text-sm text-muted-foreground">Settled</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="tabular text-sm">{formatDate(tenancy.endDate)}</div>
                    {/* Under 120 days is when notice periods start to matter in
                        both markets — 180 days in Lagos, 30–60 in the US. */}
                    {tenancy.daysRemaining <= 120 ? (
                      <div
                        className={
                          tenancy.daysRemaining <= 60
                            ? "text-xs font-medium text-overdue"
                            : "text-xs text-muted-foreground"
                        }
                      >
                        {tenancy.daysRemaining} days left
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell>
                    {tenancy.registrationStatus ? (
                      <Pill
                        tone={
                          tenancy.registrationStatus === "registered"
                            ? "paid"
                            : tenancy.registrationStatus === "rejected"
                              ? "overdue"
                              : "due"
                        }
                      >
                        {tenancy.registrationStatus.replace(/_/g, " ")}
                      </Pill>
                    ) : (
                      <span className="text-xs text-muted-foreground">Not required</span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </QueryState>
    </AppShell>
  );
}
