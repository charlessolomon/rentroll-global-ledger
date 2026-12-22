import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Building2, CheckCircle2, Circle, CircleDot, Landmark, Plus } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { CurrencyStack } from "@/components/kit/Money";
import { Pill } from "@/components/kit/Pill";
import { QueryState } from "@/components/kit/QueryState";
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { useSalesContract, useSalesContracts, useUpdateMilestone } from "@/lib/queries";
import { AddMilestoneForm, ContractControls } from "@/components/sales/ContractControls";
import { useSession } from "@/lib/session-context";
import { can } from "@/lib/permissions";
import { formatDecimal } from "@/lib/money";
import {
  InstalmentPlanForm,
  NewContractDialog,
  RecordSalePaymentForm,
} from "@/components/sales/SalesForms";
import type { CurrencyCode } from "@/types";

export const Route = createFileRoute("/app/sales")({
  head: () => ({ meta: [{ title: "Sales — Rentroll" }] }),
  component: SalesPage,
});

const STATUS_TONE: Record<string, "info" | "paid" | "due" | "overdue" | "muted"> = {
  draft: "muted",
  reserved: "due",
  exchanged: "info",
  completed: "paid",
  cancelled: "overdue",
};

const STATUSES = [
  ["all", "All contracts"],
  ["draft", "Draft"],
  ["reserved", "Reserved"],
  ["exchanged", "Exchanged"],
  ["completed", "Completed"],
  ["cancelled", "Cancelled"],
] as const;

const MILESTONE_ICON: Record<string, typeof Circle> = {
  pending: Circle,
  in_progress: CircleDot,
  complete: CheckCircle2,
  verified: CheckCircle2,
};

function ContractDetail({ contractId }: { contractId: string }) {
  const { data, isLoading, error, refetch } = useSalesContract(contractId);
  const today = new Date().toISOString().slice(0, 10);
  const updateMilestone = useUpdateMilestone(contractId);
  const { session } = useSession();
  const canEdit = can(session, "sale.create");
  const canRecord = can(session, "payment.record");

  return (
    <QueryState
      isLoading={isLoading}
      error={error}
      onRetry={() => void refetch()}
      skeleton={<Skeleton className="h-64 w-full" />}
    >
      {data ? (
        <div className="space-y-6">
          <ContractControls
            contractId={contractId}
            status={data.contract.status}
            completionTarget={data.contract.completionTarget}
            outstanding={data.contract.outstanding}
            canEdit={canEdit}
          />

          <div className="grid grid-cols-3 gap-3">
            <StatTile label="Price" footnote={data.contract.reference}>
              <span className="tabular">
                {formatDecimal(data.contract.price.amount, data.contract.price.currency)}
              </span>
            </StatTile>
            <StatTile label="Paid" footnote="Allocated against instalments">
              <span className="tabular">
                {formatDecimal(data.contract.paid, data.contract.price.currency)}
              </span>
            </StatTile>
            <StatTile
              label="Outstanding"
              footnote={Number(data.contract.outstanding) === 0 ? "Fully paid" : "Still to collect"}
            >
              <span className="tabular">
                {formatDecimal(data.contract.outstanding, data.contract.price.currency)}
              </span>
            </StatTile>
          </div>

          <section>
            <SectionHeading
              title="Instalments"
              description="Raised on the same ledger as rent, so a payment is recorded and allocated the usual way."
            />
            {data.charges.length === 0 ? (
              canEdit && data.contract.status !== "cancelled" ? (
                <InstalmentPlanForm
                  contractId={contractId}
                  price={data.contract.price.amount}
                  currency={data.contract.price.currency as "NGN" | "USD"}
                  contractDate={data.contract.contractDate}
                />
              ) : (
                <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                  No instalment plan yet.
                </p>
              )
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border">
                <Table>
                  <TableBody>
                    {data.charges.map((charge) => (
                      <TableRow key={charge.id}>
                        <TableCell className="font-medium">{charge.label}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {charge.dueDate}
                        </TableCell>
                        <TableCell className="tabular text-right">
                          {formatDecimal(charge.amount.amount, charge.amount.currency)}
                        </TableCell>
                        <TableCell className="tabular text-right text-sm">
                          {Number(charge.outstanding) === 0 ? (
                            <Pill tone="paid">paid</Pill>
                          ) : charge.dueDate < today ? (
                            <span className="inline-flex items-center gap-2">
                              <span className="tabular">
                                {formatDecimal(charge.outstanding, charge.amount.currency)}
                              </span>
                              <Pill tone="overdue">overdue</Pill>
                            </span>
                          ) : (
                            <span className="text-muted-foreground">
                              {formatDecimal(charge.outstanding, charge.amount.currency)} left
                            </span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>

          {canRecord &&
          data.charges.length > 0 &&
          Number(data.contract.outstanding) > 0 &&
          data.contract.status !== "cancelled" ? (
            <section>
              <SectionHeading
                title="Record a payment"
                description="Applied to the oldest unpaid instalment first."
              />
              <RecordSalePaymentForm
                contractId={contractId}
                currency={data.contract.price.currency as "NGN" | "USD"}
                outstanding={data.contract.outstanding}
              />
            </section>
          ) : null}

          <section>
            <SectionHeading
              title="Milestones"
              description="What the buyer is paying against as the building progresses."
            />
            {data.milestones.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                No milestones recorded for this contract.
              </p>
            ) : (
              <ol className="space-y-2">
                {data.milestones.map((milestone) => {
                  const Icon = MILESTONE_ICON[milestone.status] ?? Circle;
                  const done = milestone.status === "complete" || milestone.status === "verified";
                  return (
                    <li
                      key={milestone.id}
                      className="flex items-center gap-3 rounded-lg border border-border p-3"
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${done ? "text-[--color-status-paid]" : "text-muted-foreground"}`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium">{milestone.label}</div>
                        <div className="text-xs text-muted-foreground">
                          {milestone.completedAt
                            ? `Completed ${milestone.completedAt}`
                            : milestone.dueDate
                              ? `Due ${milestone.dueDate}`
                              : "No date set"}
                        </div>
                      </div>
                      {canEdit && !done ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={updateMilestone.isPending}
                          onClick={() =>
                            updateMilestone.mutate({ id: milestone.id, status: "complete" })
                          }
                        >
                          Mark complete
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}
            {canEdit && data.contract.status !== "cancelled" ? (
              <AddMilestoneForm contractId={contractId} nextSequence={data.milestones.length} />
            ) : null}
          </section>
        </div>
      ) : null}
    </QueryState>
  );
}

function SalesPage() {
  const [status, setStatus] = useState<string>("all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { session } = useSession();
  const canCreate = can(session, "sale.create");

  const { data, isLoading, error, refetch } = useSalesContracts(status);
  const contracts = useMemo(() => data?.contracts ?? [], [data]);

  const sortAccessors = useMemo(
    () => ({
      reference: (c: (typeof contracts)[number]) => c.reference,
      buyer: (c: (typeof contracts)[number]) => c.buyer.name,
      property: (c: (typeof contracts)[number]) => c.propertyName,
      price: (c: (typeof contracts)[number]) => Number(c.price.amount),
      outstanding: (c: (typeof contracts)[number]) => Number(c.outstanding),
      contractDate: (c: (typeof contracts)[number]) => c.contractDate,
      status: (c: (typeof contracts)[number]) => c.status,
    }),
    [],
  );

  const { sorted, sort, toggle } = useTableSort(contracts, sortAccessors, {
    key: "contractDate",
    direction: "desc",
  });
  const { density, setDensity, rowClass } = useTableDensity("sales");
  const { containerProps, rowProps } = useRowNavigation({
    rows: sorted,
    onOpen: (contract) => setOpenId(contract.id),
  });

  const totals = useMemo(() => {
    const byCurrency = new Map<CurrencyCode, number>();
    for (const contract of contracts) {
      const key = contract.price.currency as CurrencyCode;
      byCurrency.set(key, (byCurrency.get(key) ?? 0) + Number(contract.outstanding));
    }
    return [...byCurrency].map(([currency, amount]) => ({ currency, amount }));
  }, [contracts]);

  const open = sorted.find((c) => c.id === openId) ?? null;

  return (
    <AppShell
      title="Sales"
      actions={
        canCreate ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> New contract
          </Button>
        ) : null
      }
      subtitle={
        isLoading
          ? "Loading…"
          : `${contracts.length} ${contracts.length === 1 ? "contract" : "contracts"}`
      }
    >
      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3">
        <StatTile label="Contracts" footnote="Across your portfolio">
          <span className="tabular">{contracts.length}</span>
        </StatTile>
        <StatTile label="Outstanding" footnote="Still to collect on these contracts">
          <CurrencyStack totals={totals} />
        </StatTile>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[13rem]" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUSES.map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="ml-auto">
          <DensityToggle density={density} onChange={setDensity} />
        </div>
      </div>

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<Skeleton className="h-64 w-full rounded-xl" />}
        isEmpty={contracts.length === 0}
        empty={
          <EmptyState
            icon={<Landmark className="h-7 w-7" />}
            title={status === "all" ? "No sales contracts yet" : "None with that status"}
            body={
              status === "all"
                ? "Off-plan and completed sales appear here, with their instalment schedule and construction milestones."
                : "Try a different status filter."
            }
          />
        }
      >
        <div
          className="overflow-x-auto rounded-xl border border-border bg-card shadow-plate"
          {...containerProps}
        >
          <Table className={rowClass}>
            <TableHeader>
              <TableRow>
                <SortableHead sortKey="reference" sort={sort} onToggle={toggle}>
                  Reference
                </SortableHead>
                <SortableHead sortKey="buyer" sort={sort} onToggle={toggle}>
                  Buyer
                </SortableHead>
                <SortableHead sortKey="property" sort={sort} onToggle={toggle}>
                  Property
                </SortableHead>
                <SortableHead sortKey="price" sort={sort} onToggle={toggle} align="right">
                  Price
                </SortableHead>
                <SortableHead sortKey="outstanding" sort={sort} onToggle={toggle} align="right">
                  Outstanding
                </SortableHead>
                <SortableHead sortKey="contractDate" sort={sort} onToggle={toggle}>
                  Contract date
                </SortableHead>
                <SortableHead sortKey="status" sort={sort} onToggle={toggle}>
                  Status
                </SortableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((contract, rowIndex) => (
                <TableRow
                  key={contract.id}
                  {...rowProps(rowIndex)}
                  onDoubleClick={() => setOpenId(contract.id)}
                >
                  <TableCell className="font-mono text-xs">{contract.reference}</TableCell>
                  <TableCell className="font-medium">{contract.buyer.name}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <Building2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">
                        {contract.propertyName}
                        {contract.unitLabel ? ` · ${contract.unitLabel}` : ""}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="tabular text-right">
                    {formatDecimal(contract.price.amount, contract.price.currency)}
                  </TableCell>
                  <TableCell className="tabular text-right">
                    {Number(contract.outstanding) === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      formatDecimal(contract.outstanding, contract.price.currency)
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {contract.contractDate}
                  </TableCell>
                  <TableCell>
                    <Pill tone={STATUS_TONE[contract.status] ?? "muted"}>{contract.status}</Pill>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </QueryState>

      <Sheet open={openId !== null} onOpenChange={(next) => !next && setOpenId(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>{open?.buyer.name ?? "Contract"}</SheetTitle>
            <SheetDescription>
              {open ? `${open.reference} · ${open.propertyName}` : null}
            </SheetDescription>
          </SheetHeader>
          <div className="mt-6">{openId ? <ContractDetail contractId={openId} /> : null}</div>
        </SheetContent>
      </Sheet>

      <NewContractDialog open={creating} onOpenChange={setCreating} onCreated={setOpenId} />
    </AppShell>
  );
}
