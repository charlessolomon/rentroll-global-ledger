import { useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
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
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SectionHeading } from "@/components/kit/Layout";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCan } from "@/lib/session-context";
import {
  useBudgets,
  useExpenseCategories,
  useProperties,
  useSaveBudget,
  type BudgetRow,
} from "@/lib/queries";
import { formatDecimal } from "@/lib/money";
import { cn } from "@/lib/utils";
import { describeApiError } from "@/lib/form-errors";

/**
 * BUDGET AGAINST ACTUAL.
 *
 * A budget on its own answers nothing — the question is always "how are we
 * doing against it", so the planned figure and the real spend arrive together
 * from one endpoint and are never shown apart.
 *
 * OVERSPEND IS MARKED, UNDERSPEND IS NOT. An agency needs to notice the roof
 * repairs running 40% over; it does not need congratulating for spending less
 * on cleaning than it guessed in January. Colouring both would make neither
 * stand out.
 *
 * THE COMPARISON IS WITHIN ONE CURRENCY. A budget carries its currency and is
 * compared only against spend in that currency — a naira budget is not
 * partially met by dollar invoices, and nothing here converts.
 */

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function BudgetsPanel({ propertyId }: { propertyId?: string | undefined }) {
  const canEdit = useCan("org.settings");
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [adding, setAdding] = useState(false);

  const { data, isLoading, error, refetch } = useBudgets({
    year,
    ...(propertyId ? { propertyId } : {}),
  });

  const budgets = data?.budgets ?? [];

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <SectionHeading
        title="Budgets"
        description="What was planned, against what was actually spent"
        action={
          <div className="flex items-center gap-2">
            <Select value={String(year)} onValueChange={(next) => setYear(Number(next))}>
              <SelectTrigger className="w-[7rem]" aria-label="Budget year">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[year - 1, year, year + 1].map((option) => (
                  <SelectItem key={option} value={String(option)}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {canEdit ? (
              <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                Set
              </Button>
            ) : null}
          </div>
        }
      />

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<TableSkeleton rows={4} />}
        isEmpty={budgets.length === 0}
        empty={
          <p className="text-sm text-muted-foreground">
            No budgets set for {year}. Set one for a category and the actual spend appears beside
            it.
          </p>
        }
      >
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Category</TableHead>
                <TableHead>Scope</TableHead>
                <TableHead>Period</TableHead>
                <TableHead className="text-right">Budget</TableHead>
                <TableHead className="text-right">Actual</TableHead>
                <TableHead className="text-right">Left</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {budgets.map((budget) => (
                <BudgetLine key={budget.id} budget={budget} />
              ))}
            </TableBody>
          </Table>
        </div>
      </QueryState>

      {adding ? (
        <BudgetDialog
          open={adding}
          onOpenChange={setAdding}
          year={year}
          {...(propertyId ? { propertyId } : {})}
        />
      ) : null}
    </section>
  );
}

function BudgetLine({ budget }: { budget: BudgetRow }) {
  const planned = Number(budget.budgeted.amount) || 0;
  const actual = Number(budget.actual.amount) || 0;
  const left = planned - actual;
  const over = left < 0;

  // Only overspend is coloured. Underspend needs no announcement.
  const share = planned > 0 ? Math.min(actual / planned, 1) : 0;

  return (
    <TableRow>
      <TableCell className="text-sm font-medium">{budget.categoryLabel}</TableCell>
      <TableCell className="text-sm text-muted-foreground">{budget.propertyName}</TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {budget.periodMonth ? MONTHS[budget.periodMonth - 1] : "Whole year"}
      </TableCell>
      <TableCell className="tabular text-right text-sm">
        {formatDecimal(budget.budgeted.amount, budget.budgeted.currency)}
      </TableCell>
      <TableCell className="tabular text-right text-sm">
        <span className={cn(over && "text-overdue font-medium")}>
          {formatDecimal(budget.actual.amount, budget.actual.currency)}
        </span>
        {/* A bar rather than a percentage: the shape is read faster than the
            number, and the number is already in the columns either side. */}
        <span className="mt-1 block h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
          <span
            className={cn("block h-full rounded-full", over ? "bg-overdue" : "bg-paid")}
            style={{ width: `${Math.round((over ? 1 : share) * 100)}%` }}
          />
        </span>
      </TableCell>
      <TableCell
        className={cn("tabular text-right text-sm", over ? "text-overdue font-medium" : "")}
      >
        {over ? "−" : ""}
        {formatDecimal(String(Math.abs(left)), budget.budgeted.currency)}
      </TableCell>
    </TableRow>
  );
}

function BudgetDialog({
  open,
  onOpenChange,
  year,
  propertyId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  year: number;
  propertyId?: string | undefined;
}) {
  const save = useSaveBudget();
  const { data: categoryData } = useExpenseCategories();
  const { data: propertyData } = useProperties();

  const categories = categoryData?.categories ?? [];
  const properties = propertyData?.properties ?? [];

  const [categoryId, setCategoryId] = useState("");
  const [scope, setScope] = useState(propertyId ?? "all");
  const [month, setMonth] = useState("year");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<"NGN" | "USD">("NGN");

  const complete = amount.trim() !== "" && Number(amount) > 0;

  const submit = () => {
    save.mutate(
      {
        periodYear: year,
        amount: amount.trim(),
        currency,
        // "All" is a real, meaningful scope — a portfolio-wide or
        // all-categories budget — so it is sent as null rather than omitted.
        propertyId: scope === "all" ? null : scope,
        categoryId: categoryId === "" ? null : categoryId,
        periodMonth: month === "year" ? null : Number(month),
      },
      {
        onSuccess: () => {
          toast.success("Budget set.");
          onOpenChange(false);
          setAmount("");
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Set a budget for {year}</DialogTitle>
          <DialogDescription>
            Actual spend is matched against this automatically. Setting the same scope again
            replaces the figure rather than adding a second one.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="budget-category">Category</Label>
            <Select
              value={categoryId || "all"}
              onValueChange={(v) => setCategoryId(v === "all" ? "" : v)}
            >
              <SelectTrigger id="budget-category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All categories</SelectItem>
                {categories.map((category) => (
                  <SelectItem key={category.id} value={category.id}>
                    {category.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="budget-scope">Property</Label>
            <Select value={scope} onValueChange={setScope} disabled={Boolean(propertyId)}>
              <SelectTrigger id="budget-scope">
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

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="budget-period">Period</Label>
              <Select value={month} onValueChange={setMonth}>
                <SelectTrigger id="budget-period">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="year">Whole year</SelectItem>
                  {MONTHS.map((name, index) => (
                    <SelectItem key={name} value={String(index + 1)}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="budget-currency">Currency</Label>
              <Select value={currency} onValueChange={(next) => setCurrency(next as "NGN" | "USD")}>
                <SelectTrigger id="budget-currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NGN">NGN</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="budget-amount">Amount</Label>
            <Input
              id="budget-amount"
              value={amount}
              onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
              inputMode="decimal"
              className="tabular"
              placeholder="0.00"
            />
            <p className="text-xs text-muted-foreground">
              Compared only against spend in this currency. Nothing is converted.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!complete || save.isPending}>
            {save.isPending ? "Saving…" : "Set budget"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
