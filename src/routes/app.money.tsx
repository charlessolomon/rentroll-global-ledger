import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Banknote, Receipt } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { CurrencyStack } from "@/components/kit/Money";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { DensityToggle, SortableHead } from "@/components/kit/TableTools";
import { useRowNavigation, useTableDensity, useTableSort } from "@/lib/table-tools";
import { Pill } from "@/components/kit/Pill";
import {
  AllocationPanel,
  allocationIsValid,
  allocationPayload,
} from "@/components/money/AllocationPanel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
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
import { QueryState, StatSkeleton, TableSkeleton } from "@/components/kit/QueryState";
import {
  useCharges,
  useDashboard,
  useRecordPayment,
  useTenancies,
  useTenancy,
  type ChargeRow,
} from "@/lib/queries";
import { useCan } from "@/lib/session-context";
import { formatDate } from "@/lib/portfolio";
import { formatDecimal } from "@/lib/money";
import { CollectedThisMonth } from "@/components/money/CollectedThisMonth";

export const Route = createFileRoute("/app/money")({
  head: () => ({
    meta: [
      { title: "Payments | Rentroll" },
      {
        name: "description",
        content:
          "Charges, payments and allocation. The app is the ledger, never the wallet — funds settle directly to your own processor.",
      },
    ],
  }),
  component: MoneyPage,
});

const STATUSES = [
  { value: "all", label: "All charges" },
  { value: "overdue", label: "Overdue" },
  { value: "part_paid", label: "Part paid" },
  { value: "due", label: "Due" },
  { value: "paid", label: "Paid" },
] as const;

function statusTone(status: ChargeRow["status"]) {
  if (status === "paid") return "paid" as const;
  if (status === "overdue") return "overdue" as const;
  return "due" as const;
}

function MoneyPage() {
  const [status, setStatus] = useState<string>("overdue");
  const canRecord = useCan("payment.record");

  const filter = status === "all" ? undefined : (status as ChargeRow["status"]);
  const { data, isLoading, error, refetch } = useCharges(filter);
  const { data: dashboard, isLoading: statsLoading } = useDashboard();

  const charges = data?.charges ?? [];

  const sortAccessors = useMemo(
    () => ({
      tenant: (c: (typeof charges)[number]) => c.tenantName,
      covers: (c: (typeof charges)[number]) => c.label,
      due: (c: (typeof charges)[number]) => c.dueDate,
      amount: (c: (typeof charges)[number]) => Number(c.amount.amount),
      outstanding: (c: (typeof charges)[number]) => Number(c.outstanding.amount),
      status: (c: (typeof charges)[number]) => c.status,
    }),
    [],
  );

  const { sorted, sort, toggle } = useTableSort(charges, sortAccessors, {
    key: "due",
    direction: "asc",
  });
  const { density, setDensity, rowClass } = useTableDensity("money");
  const { containerProps, rowProps } = useRowNavigation({ rows: sorted });

  return (
    <AppShell
      title="Payments"
      subtitle="Charges, payments and allocation"
      actions={canRecord ? <RecordPaymentDialog /> : null}
    >
      {statsLoading ? (
        <StatSkeleton tiles={3} />
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <StatTile label="Outstanding" footnote="Everything not yet settled">
            <CurrencyStack
              totals={(dashboard?.owed ?? []).map((o) => ({
                currency: o.currency,
                amount: Number(o.amount),
              }))}
              emptyLabel="Clear"
            />
          </StatTile>
          <StatTile label="Overdue" footnote="Past due with money still owed">
            <CurrencyStack
              totals={(dashboard?.overdue ?? []).map((o) => ({
                currency: o.currency,
                amount: Number(o.amount),
              }))}
              tone="overdue"
              emptyLabel="Clear"
            />
          </StatTile>
          <StatTile label="Collected this month" footnote="Payment received">
            <CollectedThisMonth rows={dashboard?.collectedThisMonth ?? []} />
          </StatTile>
        </div>
      )}

      <section className="mt-6 rounded-xl border border-border bg-card p-5 shadow-plate">
        <SectionHeading
          title="Charges"
          description="Totals are kept per currency and never added across them"
          action={
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="w-[11rem]" aria-label="Filter charges by status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUSES.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />

        <QueryState
          isLoading={isLoading}
          error={error}
          onRetry={() => void refetch()}
          skeleton={<TableSkeleton rows={6} />}
          isEmpty={charges.length === 0}
          empty={
            <EmptyState
              icon={<Receipt className="h-7 w-7" />}
              title="Nothing to show"
              body={
                status === "overdue"
                  ? "Nothing in your scope is overdue."
                  : "No charges match this filter."
              }
            />
          }
        >
          <div className="mb-2 flex justify-end">
            <DensityToggle density={density} onChange={setDensity} />
          </div>

          <div className="overflow-x-auto" {...containerProps}>
            <Table className={rowClass}>
              <TableHeader>
                <TableRow>
                  <SortableHead sortKey="tenant" sort={sort} onToggle={toggle}>
                    Tenant
                  </SortableHead>
                  <SortableHead sortKey="covers" sort={sort} onToggle={toggle}>
                    What it covers
                  </SortableHead>
                  <SortableHead sortKey="due" sort={sort} onToggle={toggle}>
                    Due
                  </SortableHead>
                  <SortableHead sortKey="amount" sort={sort} onToggle={toggle} align="right">
                    Amount
                  </SortableHead>
                  <SortableHead sortKey="outstanding" sort={sort} onToggle={toggle} align="right">
                    Balance due
                  </SortableHead>
                  <SortableHead sortKey="status" sort={sort} onToggle={toggle}>
                    Status
                  </SortableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((charge, rowIndex) => (
                  <TableRow key={charge.id} {...rowProps(rowIndex)}>
                    <TableCell className="font-medium">
                      {charge.tenantName}
                      <span className="block text-xs font-normal text-muted-foreground">
                        {charge.propertyName}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm">
                      {charge.label}
                      {charge.refundable ? (
                        <span className="ml-2 text-xs text-muted-foreground">refundable</span>
                      ) : null}
                    </TableCell>
                    <TableCell className="tabular text-sm">
                      {formatDate(charge.dueDate)}
                      {charge.daysLate > 0 ? (
                        <span className="block text-xs text-overdue">
                          {charge.daysLate} days late
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="tabular text-right text-sm">
                      {formatDecimal(charge.amount.amount, charge.amount.currency)}
                    </TableCell>
                    <TableCell className="tabular text-right text-sm font-medium">
                      {formatDecimal(charge.outstanding.amount, charge.outstanding.currency)}
                    </TableCell>
                    <TableCell>
                      <Pill tone={statusTone(charge.status)}>
                        {charge.status.replace(/_/g, " ")}
                      </Pill>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </QueryState>
      </section>
    </AppShell>
  );
}

/**
 * RECORDING A PAYMENT MUST BE AS FAST AS TAKING A CARD.
 *
 * Most Nigerian rent arrives by bank transfer or cash, so this is the primary
 * path, not a fallback. It is one dialog and one request: the server records
 * the payment and allocates it across outstanding charges in a single
 * transaction, so money can never be recorded but left unapplied.
 */
function RecordPaymentDialog() {
  const [open, setOpen] = useState(false);
  const [tenancyId, setTenancyId] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("transfer");
  const [reference, setReference] = useState("");
  const [receivedOn, setReceivedOn] = useState(() => new Date().toISOString().slice(0, 10));
  /** Empty means "let the server fill oldest first". */
  const [split, setSplit] = useState<Record<string, string>>({});

  const { data: tenancyData } = useTenancies();
  const recordPayment = useRecordPayment();

  const tenancies = tenancyData?.tenancies ?? [];
  const selected = tenancies.find((t) => t.id === tenancyId);

  // The ledger for the chosen tenancy, so the split can be made against real
  // charges rather than a total.
  const { data: tenancyDetail } = useTenancy(tenancyId || undefined);
  const openCharges = (tenancyDetail?.charges ?? []).filter((charge) => charge.status !== "paid");

  function reset() {
    setTenancyId("");
    setAmount("");
    setReference("");
    setMethod("transfer");
    setReceivedOn(new Date().toISOString().slice(0, 10));
    setSplit({});
    recordPayment.reset();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!selected) return;

    await recordPayment.mutateAsync({
      tenancyId,
      // The currency is taken from the TENANCY, never chosen by the user. A
      // payment in the wrong currency cannot be allocated to its charges, and
      // the database refuses it — better not to offer the mistake.
      currency: selected.rent.currency,
      amount,
      receivedOn,
      method: method as "transfer",
      reference,
      // An explicit split wins. With none, the server fills oldest first —
      // the same rule the panel's own button applies, so the two can never
      // disagree about what a payment covered.
      ...(allocationPayload(split).length > 0
        ? { allocations: allocationPayload(split) }
        : { autoAllocate: true }),
    });

    setOpen(false);
    reset();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" className="gap-1.5">
          <Banknote className="h-4 w-4" /> Record payment
        </Button>
      </DialogTrigger>

      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Record a payment</DialogTitle>
          <DialogDescription>
            Money that has already arrived. Rentroll is the ledger, never the wallet — this records
            receipt, it does not move funds.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="tenancy">Tenancy</Label>
            <Select value={tenancyId} onValueChange={setTenancyId}>
              <SelectTrigger id="tenancy">
                <SelectValue placeholder="Choose a tenancy" />
              </SelectTrigger>
              <SelectContent>
                {tenancies.map((tenancy) => (
                  <SelectItem key={tenancy.id} value={tenancy.id}>
                    {tenancy.tenantName} · {tenancy.propertyName} {tenancy.unitLabel}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="amount">Amount {selected ? `(${selected.rent.currency})` : ""}</Label>
              <Input
                id="amount"
                required
                inputMode="decimal"
                // Kept as a string all the way to Postgres. Parsing it to a
                // float here is how a ledger acquires rounding errors.
                pattern="^\d+(\.\d{1,4})?$"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
                placeholder="4500000"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="receivedOn">Received on</Label>
              <Input
                id="receivedOn"
                type="date"
                required
                value={receivedOn}
                onChange={(event) => setReceivedOn(event.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="method">Method</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger id="method">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="transfer">Bank transfer</SelectItem>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="pos">POS</SelectItem>
                  <SelectItem value="ussd">USSD</SelectItem>
                  <SelectItem value="card">Card</SelectItem>
                  <SelectItem value="ach">ACH</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="reference">Reference</Label>
              <Input
                id="reference"
                required
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                placeholder="Bank reference"
              />
            </div>
          </div>

          {/* THE SPLIT. Part payments are normal here, and where the money
              lands decides what shows as overdue tomorrow and what the receipt
              says it covered. */}
          {selected && amount ? (
            <AllocationPanel
              charges={openCharges}
              currency={selected.rent.currency}
              paymentAmount={amount}
              value={split}
              onChange={setSplit}
            />
          ) : (
            <p className="text-xs text-muted-foreground">
              Choose a tenancy and enter an amount to split it across outstanding charges. Left
              alone, it goes to the oldest first.
            </p>
          )}

          {recordPayment.error ? (
            <p role="alert" className="text-sm text-destructive">
              {recordPayment.error.message}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              type="submit"
              disabled={
                !tenancyId ||
                !amount ||
                !reference ||
                !allocationIsValid(split, amount) ||
                recordPayment.isPending
              }
            >
              {recordPayment.isPending ? "Recording…" : "Record payment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
