import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Plus, Receipt } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ExpenseDialog } from "@/components/accounting/ExpenseDialog";
import { BudgetsPanel } from "@/components/accounting/BudgetsPanel";
import { useCan } from "@/lib/session-context";
import {
  useExpenses,
  useIncomeStatement,
  useProperties,
  useRentRoll,
  type CurrencyTotal,
  type ExpenseRow,
} from "@/lib/queries";
import { formatDecimal } from "@/lib/money";
import { formatDate } from "@/lib/portfolio";

export const Route = createFileRoute("/app/accounting")({
  head: () => ({
    meta: [
      { title: "Bills & Statements | Rentroll" },
      {
        name: "description",
        content:
          "Expenses, the income statement and the rent roll — every figure grouped by the currency it was earned or spent in.",
      },
    ],
  }),
  component: AccountingPage,
});

/** The first and last day of the month, as the period most reports default to. */
function currentMonth(): { from: string; to: string } {
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0));
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/**
 * ACCOUNTING.
 *
 * THE ONE RULE THAT SHAPES EVERY FIGURE ON THIS PAGE: nothing is ever added
 * across currencies. A portfolio holding ₦13,500,000 and $4,600 has two totals,
 * shown as two lines. Collapsing them would need a rate, and a rate belongs on
 * a statement where it can be shown with its date — not in a summary tile where
 * it would silently go stale.
 *
 * Every total here was summed in Postgres in `numeric` and arrives as a decimal
 * string. None of them are recomputed in the browser.
 */
function AccountingPage() {
  const canRecord = useCan("payment.record");
  const [period, setPeriod] = useState(currentMonth);
  const [propertyId, setPropertyId] = useState<string>("");
  const [recording, setRecording] = useState(false);

  const { data: propertyData } = useProperties();
  const properties = propertyData?.properties ?? [];

  const scope = propertyId === "" ? {} : { propertyId };

  const statement = useIncomeStatement({ ...period, ...scope });
  const expenses = useExpenses({ ...period, ...scope });

  return (
    <AppShell
      title="Bills & Statements"
      subtitle="What came in, what went out, and what it is contracted to be"
      actions={
        canRecord ? (
          <Button onClick={() => setRecording(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden />
            Record expense
          </Button>
        ) : null
      }
    >
      {/* PERIOD AND SCOPE. Above the tabs because they apply to all of them —
          a control that silently changes meaning between tabs is worse than
          one repeated in each. */}
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="period-from">From</Label>
          <Input
            id="period-from"
            type="date"
            value={period.from}
            onChange={(event) => setPeriod((current) => ({ ...current, from: event.target.value }))}
            className="tabular w-[10rem]"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="period-to">To</Label>
          <Input
            id="period-to"
            type="date"
            value={period.to}
            onChange={(event) => setPeriod((current) => ({ ...current, to: event.target.value }))}
            className="tabular w-[10rem]"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="period-property">Property</Label>
          <Select
            value={propertyId || "all"}
            onValueChange={(v) => setPropertyId(v === "all" ? "" : v)}
          >
            <SelectTrigger id="period-property" className="w-[14rem]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Whole portfolio</SelectItem>
              {properties.map((property) => (
                <SelectItem key={property.id} value={property.id}>
                  {property.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Tabs defaultValue="statement">
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
          <TabsList className="w-max justify-start">
            <TabsTrigger value="statement">Income statement</TabsTrigger>
            <TabsTrigger value="expenses">Expenses</TabsTrigger>
            <TabsTrigger value="rentroll">Rent roll</TabsTrigger>
            <TabsTrigger value="budgets">Budgets</TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="statement" className="mt-4">
          <QueryState
            isLoading={statement.isLoading}
            error={statement.error}
            onRetry={() => void statement.refetch()}
            skeleton={<TableSkeleton rows={5} />}
          >
            {statement.data ? <IncomeStatementView data={statement.data} /> : null}
          </QueryState>
        </TabsContent>

        <TabsContent value="expenses" className="mt-4">
          <QueryState
            isLoading={expenses.isLoading}
            error={expenses.error}
            onRetry={() => void expenses.refetch()}
            skeleton={<TableSkeleton rows={6} />}
            isEmpty={(expenses.data?.expenses.length ?? 0) === 0}
            empty={
              <EmptyState
                icon={<Receipt className="h-7 w-7" />}
                title="Nothing recorded in this period"
                body="Repairs, insurance, service charges and licences all belong here — they are what an owner statement subtracts."
              />
            }
          >
            {expenses.data ? <ExpensesView data={expenses.data} /> : null}
          </QueryState>
        </TabsContent>

        <TabsContent value="rentroll" className="mt-4">
          <RentRollView />
        </TabsContent>

        <TabsContent value="budgets" className="mt-4">
          {/* Budgets are annual, so they ignore the period picker above and
              carry their own year — a budget filtered to a fortnight would
              compare against a figure nobody set. */}
          <BudgetsPanel {...(propertyId ? { propertyId } : {})} />
        </TabsContent>
      </Tabs>

      <ExpenseDialog
        open={recording}
        onOpenChange={setRecording}
        {...(propertyId ? { defaultPropertyId: propertyId } : {})}
      />
    </AppShell>
  );
}

/** Currency-grouped totals, stacked. Never summed into one figure. */
function CurrencyStackTile({
  label,
  totals,
  footnote,
  tone,
}: {
  label: string;
  totals: Array<{ currency: "NGN" | "USD"; amount: string }>;
  footnote?: string;
  tone?: "paid" | "overdue";
}) {
  return (
    <StatTile label={label} footnote={footnote}>
      {totals.length === 0 ? (
        <span className="tabular font-display font-semibold text-muted-foreground">—</span>
      ) : (
        <span className="block">
          {totals.map((total) => (
            <span
              key={total.currency}
              className={`tabular block font-display font-semibold ${
                tone === "paid" ? "text-paid" : tone === "overdue" ? "text-overdue" : ""
              }`}
            >
              {formatDecimal(total.amount, total.currency)}
            </span>
          ))}
        </span>
      )}
    </StatTile>
  );
}

function IncomeStatementView({
  data,
}: {
  data: NonNullable<ReturnType<typeof useIncomeStatement>["data"]>;
}) {
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        {/* "Payments that actually arrived" described CASH, but this figure is
            the ALLOCATED portion — a payment counts here for what it settled,
            not its face value. The old wording was much of why this tile and the
            dashboard's "Collected this month" read as a contradiction rather
            than as two different, correct measures. */}
        <CurrencyStackTile
          label="Received"
          totals={data.income}
          footnote="Applied against charges in this period"
          tone="paid"
        />
        <CurrencyStackTile
          label="Spent"
          totals={data.expenses}
          footnote="Incurred in this period"
          tone="overdue"
        />
        <CurrencyStackTile
          label="Recharged to owners"
          totals={data.expenses.map((row) => ({
            currency: row.currency,
            amount: row.billableAmount,
          }))}
          footnote="The share reaching statements"
        />
      </div>

      {/* The cash-in / accrued-out asymmetry, stated once, from the API rather
          than written into this screen — so every surface says the same thing. */}
      <p className="rounded-lg border border-border bg-surface px-4 py-3 text-xs text-muted-foreground">
        {data.basis}
      </p>

      <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
        <SectionHeading title="Where it went" description="Expenses by category, per currency" />

        {data.expensesByCategory.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing recorded in this period.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Category</TableHead>
                  <TableHead className="text-right">Items</TableHead>
                  <TableHead className="text-right">Amount</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.expensesByCategory.map((row) => (
                  <TableRow key={`${row.categoryKey}-${row.currency}`}>
                    <TableCell className="text-sm font-medium">{row.categoryLabel}</TableCell>
                    <TableCell className="tabular text-right text-sm text-muted-foreground">
                      {row.count}
                    </TableCell>
                    <TableCell className="tabular text-right text-sm font-medium">
                      {formatDecimal(row.amount, row.currency)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </div>
  );
}

function ExpensesView({
  data,
}: {
  data: { expenses: ExpenseRow[]; totals: CurrencyTotal[]; outstanding: CurrencyTotal[] };
}) {
  const { totals, outstanding } = data;

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <CurrencyStackTile
          label="Total"
          totals={totals}
          footnote={`${totals.reduce((n, t) => n + t.count, 0)} items`}
        />
        <CurrencyStackTile
          label="Still owed by us"
          totals={outstanding}
          footnote="Invoices not yet settled"
          tone="overdue"
        />
      </div>

      <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-plate">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>What</TableHead>
              <TableHead>Property</TableHead>
              <TableHead>Category</TableHead>
              <TableHead className="text-right">Amount</TableHead>
              <TableHead className="text-right">Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.expenses.map((expense) => (
              <TableRow key={expense.id}>
                <TableCell className="tabular whitespace-nowrap text-sm text-muted-foreground">
                  {formatDate(expense.incurredOn)}
                </TableCell>
                <TableCell className="text-sm">
                  <span className="block font-medium">{expense.description}</span>
                  {expense.vendorName || expense.workOrderReference ? (
                    <span className="block text-xs text-muted-foreground">
                      {expense.vendorName ?? ""}
                      {expense.vendorName && expense.workOrderReference ? " · " : ""}
                      {expense.workOrderReference ?? ""}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {expense.propertyName}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {expense.categoryLabel}
                </TableCell>
                <TableCell className="tabular text-right text-sm font-medium">
                  {formatDecimal(expense.amount.amount, expense.amount.currency)}
                </TableCell>
                <TableCell className="text-right">
                  <span className="inline-flex flex-col items-end gap-1">
                    {expense.outstanding ? (
                      <Pill tone="due">Unpaid</Pill>
                    ) : (
                      <Pill tone="paid">Paid</Pill>
                    )}
                    {/* Whose cost it is decides whether an owner ever sees it. */}
                    {expense.billableToOwner ? null : <Pill tone="muted">Agency</Pill>}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function RentRollView() {
  const { data, isLoading, error, refetch } = useRentRoll();

  return (
    <QueryState
      isLoading={isLoading}
      error={error}
      onRetry={() => void refetch()}
      skeleton={<TableSkeleton rows={6} />}
    >
      {data ? (
        <div className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <CurrencyStackTile
              label="Contracted, annualised"
              totals={data.totals.map((total) => ({
                currency: total.currency,
                amount: total.annualised,
              }))}
              footnote="Every cycle scaled to a year so they compare"
            />
            <StatTile label="Live tenancies" footnote="Active and expiring">
              <span className="tabular font-display font-semibold">
                {data.totals.reduce((n, t) => n + t.tenancyCount, 0)}
              </span>
            </StatTile>
          </div>

          <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-plate">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Unit</TableHead>
                  <TableHead>Tenant</TableHead>
                  <TableHead className="text-right">Rent</TableHead>
                  <TableHead className="text-right">Per year</TableHead>
                  <TableHead className="text-right">Owed</TableHead>
                  <TableHead className="text-right">Ends</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rows.map((row) => (
                  <TableRow key={row.unitId}>
                    <TableCell className="text-sm">
                      <span className="block font-medium">{row.unitLabel}</span>
                      <span className="block text-xs text-muted-foreground">
                        {row.propertyName}
                      </span>
                    </TableCell>
                    <TableCell className="text-sm">
                      {row.tenantName ?? (
                        <span className="text-muted-foreground">
                          {row.unitStatus === "vacant" ? "Vacant" : row.unitStatus}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="tabular text-right text-sm">
                      {/* Rent is an amount AND a cycle. Never one without the
                          other — annual rent paid a year ahead is normal here. */}
                      {row.rent ? (
                        <>
                          {formatDecimal(row.rent.amount, row.rent.currency)}
                          <span className="block text-xs text-muted-foreground">
                            {row.rentCycle}
                          </span>
                        </>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="tabular text-right text-sm text-muted-foreground">
                      {row.annualised
                        ? formatDecimal(row.annualised.amount, row.annualised.currency)
                        : "—"}
                    </TableCell>
                    <TableCell className="tabular text-right text-sm">
                      {row.outstanding && Number(row.outstanding.amount) > 0 ? (
                        <span className="text-overdue">
                          {formatDecimal(row.outstanding.amount, row.outstanding.currency)}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="tabular text-right text-sm text-muted-foreground">
                      {row.endDate ? formatDate(row.endDate) : "—"}
                      {row.daysRemaining !== null && row.daysRemaining <= 120 ? (
                        <span className="block text-xs text-due">{row.daysRemaining} days</span>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : null}
    </QueryState>
  );
}
