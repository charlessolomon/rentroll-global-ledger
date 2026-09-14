import { useState } from "react";
import { Pencil, Receipt } from "lucide-react";
import { toast } from "sonner";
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
import { MoneyText } from "@/components/kit/Money";
import { useCan } from "@/lib/session-context";
import { useRecordWorkOrderCost, type Money } from "@/lib/queries";
import { toMoney } from "@/lib/money";
import { describeApiError } from "@/lib/form-errors";

/**
 * WHAT THE JOB COST.
 *
 * Editable AFTER close-out, and that is the point. The close-out form takes a
 * figure if the agent has one, but the invoice usually arrives days later — so
 * without this panel the choice was to guess at close-out or leave the job open
 * for a fortnight waiting on paperwork. Neither produces a true owner statement.
 *
 * THE CURRENCY IS THE ONE THE VENDOR WAS PAID IN, and it is never converted
 * here. It defaults to the property's jurisdiction currency because that is
 * almost always right, and it stays changeable because "almost always" is not
 * always — a Lagos agency does occasionally pay a supplier in dollars.
 *
 * Clearing is a first-class action. An invoice can be wrong, and the fix is to
 * remove the figure rather than leave one nobody stands behind on a statement
 * that goes to an owner.
 */
export function CostPanel({
  workOrderId,
  cost,
  fallbackCurrency,
  expenseCount,
  onAddExpense,
}: {
  workOrderId: string;
  cost: Money | null;
  fallbackCurrency: "NGN" | "USD";
  /** Non-zero means the figure is derived from filed expenses. */
  expenseCount: number;
  onAddExpense?: (() => void) | undefined;
}) {
  // Once an expense is filed against the job, the accounts own this figure.
  // Leaving the manual editor available would let the maintenance screen and
  // the ledger drift apart, and an owner querying a repair charge would get two
  // different answers from the same product.
  const derived = expenseCount > 0;
  const canEdit = useCan("workorder.close") && !derived;
  const record = useRecordWorkOrderCost();

  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState(cost?.amount ?? "");
  const [currency, setCurrency] = useState<"NGN" | "USD">(cost?.currency ?? fallbackCurrency);

  const save = () => {
    const trimmed = amount.trim();
    record.mutate(
      trimmed === ""
        ? { workOrderId, amount: null, currency: null }
        : { workOrderId, amount: trimmed, currency },
      {
        onSuccess: () => {
          toast.success(trimmed === "" ? "Cost cleared." : "Cost recorded.");
          setEditing(false);
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-display text-sm font-semibold">Cost</h3>
        {canEdit && !editing ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => {
              setAmount(cost?.amount ?? "");
              setCurrency(cost?.currency ?? fallbackCurrency);
              setEditing(true);
            }}
          >
            <Pencil className="mr-1 h-3 w-3" aria-hidden />
            {cost ? "Change" : "Record"}
          </Button>
        ) : !derived && onAddExpense ? (
          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={onAddExpense}>
            <Receipt className="mr-1 h-3 w-3" aria-hidden />
            Add expense
          </Button>
        ) : null}
      </div>

      {/* Where the figure came from. An unexplained read-only field reads as a
          bug; naming its source turns it into an answer. */}
      {derived ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Totalled from {expenseCount} expense{expenseCount === 1 ? "" : "s"} filed against this
          job. Edit those in Accounting and this follows.
        </p>
      ) : null}

      {editing ? (
        <div className="mt-3 space-y-3">
          <div className="flex gap-2">
            <div className="flex-1 space-y-1.5">
              <Label htmlFor="cost-amount">Amount</Label>
              <Input
                id="cost-amount"
                value={amount}
                onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
                inputMode="decimal"
                className="tabular"
                placeholder="0.00"
              />
            </div>
            <div className="w-28 space-y-1.5">
              <Label htmlFor="cost-currency">Currency</Label>
              <Select
                value={currency}
                onValueChange={(value) => setCurrency(value as "NGN" | "USD")}
              >
                <SelectTrigger id="cost-currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NGN">NGN</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            {amount.trim() === ""
              ? "Saving with the amount empty clears the recorded cost."
              : "The currency the vendor was actually paid in. Nothing here is converted."}
          </p>

          <div className="flex gap-2">
            <Button size="sm" onClick={save} disabled={record.isPending}>
              {record.isPending ? "Saving…" : "Save"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-2 text-2xl">
            {cost ? (
              <MoneyText value={toMoney(cost)} />
            ) : (
              <span className="text-muted-foreground">Not costed</span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Recorded in the currency the vendor was paid in, then billed to the owner statement.
          </p>
        </>
      )}
    </div>
  );
}
