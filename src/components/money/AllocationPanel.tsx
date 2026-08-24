import { useMemo, useState } from "react";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Pill } from "@/components/kit/Pill";
import { HelpTerm } from "@/components/kit/HelpTerm";
import { cn } from "@/lib/utils";
import { formatDecimal } from "@/lib/money";
import { formatDate } from "@/lib/portfolio";
import type { TenancyCharge } from "@/lib/queries";

/**
 * APPLYING A PAYMENT ACROSS CHARGES.
 *
 * Part payments are normal here, not an edge case. A tenant sends ₦2,000,000
 * against a ₦4,500,000 annual rent plus an agency fee plus a caution deposit,
 * and where that money lands decides what shows as overdue tomorrow, what the
 * receipt says it covered, and what the owner statement reports. Getting it
 * wrong is not a display bug.
 *
 * THE RUNNING REMAINDER IS THE WHOLE INTERFACE. It is stated at every moment,
 * and over-allocating is refused rather than silently truncated — an agent who
 * has typed ₦100,000 too much needs to see that, not have the product quietly
 * decide for them.
 *
 * OLDEST FIRST IS OFFERED, NOT IMPOSED. It is the right answer most of the
 * time and one click away, but a tenant who says "this is for the service
 * charge" has told you where it goes, and the product must let the agent honour
 * that.
 *
 * ARITHMETIC HERE IS PRESENTATION ONLY. These are pennies-level sums for a
 * handful of rows, computed to drive the remainder display; the authoritative
 * split is done by Postgres in `numeric` when the payment is posted.
 */

/** Rounds to the currency's real precision so a float tail never shows. */
function round(value: number, currency: "NGN" | "USD"): number {
  return currency === "NGN" ? Math.round(value) : Math.round(value * 100) / 100;
}

export function AllocationPanel({
  charges,
  currency,
  paymentAmount,
  value,
  onChange,
}: {
  /** Everything still open on the tenancy, in the payment's currency. */
  charges: TenancyCharge[];
  currency: "NGN" | "USD";
  /** The payment being split, as a decimal string. */
  paymentAmount: string;
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) {
  const [touched, setTouched] = useState(false);

  // A payment can only be applied to charges in its own currency. A naira
  // payment against a dollar charge is not a partial allocation, it is a
  // category error, and it is excluded rather than shown greyed out.
  const applicable = useMemo(
    () => charges.filter((charge) => charge.outstanding.currency === currency),
    [charges, currency],
  );

  const total = Number(paymentAmount) || 0;
  const allocated = applicable.reduce((sum, charge) => sum + (Number(value[charge.id]) || 0), 0);
  const remaining = round(total - allocated, currency);
  const over = remaining < 0;

  const setLine = (chargeId: string, amount: string) => {
    setTouched(true);
    onChange({ ...value, [chargeId]: amount });
  };

  /**
   * Fills oldest first, exactly as the server's auto-allocate does.
   *
   * Deliberately mirrors it rather than approximating: an agent who clicks this
   * and then posts must get the same split they were shown.
   */
  const fillOldestFirst = () => {
    setTouched(true);
    let left = total;
    const next: Record<string, string> = {};

    for (const charge of [...applicable].sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
      if (left <= 0) break;
      const owed = Number(charge.outstanding.amount) || 0;
      const take = round(Math.min(owed, left), currency);
      if (take <= 0) continue;
      next[charge.id] = String(take);
      left = round(left - take, currency);
    }

    onChange(next);
  };

  if (applicable.length === 0) {
    return (
      <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm text-muted-foreground">
        Nothing is outstanding on this tenancy in {currency}. The payment will be recorded as
        unapplied credit.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5">
          <Label>Apply to</Label>
          <HelpTerm termKey="allocation" />
        </span>
        <Button type="button" variant="outline" size="sm" onClick={fillOldestFirst}>
          <Wand2 className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          Oldest first
        </Button>
      </div>

      <ul className="divide-y divide-border rounded-lg border border-border">
        {applicable.map((charge) => {
          const owed = Number(charge.outstanding.amount) || 0;
          const entered = Number(value[charge.id]) || 0;
          const exceedsCharge = entered > owed;

          return (
            <li key={charge.id} className="flex items-center gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">{charge.label}</span>
                  {charge.status === "overdue" ? (
                    <Pill tone="overdue">{charge.daysLate}d late</Pill>
                  ) : charge.status === "part_paid" ? (
                    <Pill tone="due">Part paid</Pill>
                  ) : null}
                </div>
                <div className="text-xs text-muted-foreground">
                  Due {formatDate(charge.dueDate)} ·{" "}
                  <span className="tabular">
                    {formatDecimal(charge.outstanding.amount, charge.outstanding.currency)}
                  </span>{" "}
                  outstanding
                </div>
              </div>

              <div className="w-32 shrink-0">
                <Input
                  value={value[charge.id] ?? ""}
                  onChange={(event) =>
                    setLine(charge.id, event.target.value.replace(/[^\d.]/g, ""))
                  }
                  inputMode="decimal"
                  placeholder="0"
                  aria-label={`Amount to apply to ${charge.label}`}
                  aria-invalid={exceedsCharge}
                  className={cn("tabular text-right", exceedsCharge && "border-overdue")}
                />
              </div>
            </li>
          );
        })}
      </ul>

      {/* THE RUNNING REMAINDER. Stated at all times, in the payment's own
          currency, so an agent never has to work out what is left. */}
      <div
        className={cn(
          "flex items-center justify-between rounded-lg border px-4 py-3",
          over ? "border-overdue/40 bg-overdue-soft" : "border-border bg-surface",
        )}
      >
        <span className="text-sm">
          {over
            ? "Over-allocated by"
            : remaining === 0 && touched
              ? "Fully applied"
              : "Left to apply"}
        </span>
        <span
          className={cn(
            "tabular font-display text-lg font-semibold",
            over ? "text-overdue" : remaining === 0 && touched ? "text-paid" : "",
          )}
        >
          {formatDecimal(String(Math.abs(remaining)), currency)}
        </span>
      </div>

      {over ? (
        <p className="text-xs text-overdue">
          You have applied more than the payment. Reduce a line before recording.
        </p>
      ) : remaining > 0 && touched ? (
        <p className="text-xs text-muted-foreground">
          The remainder is held as unapplied credit against this tenancy, and can be applied to a
          future charge.
        </p>
      ) : null}
    </div>
  );
}

/** Whether the split can be posted: nothing over-applied, nothing negative. */
export function allocationIsValid(value: Record<string, string>, paymentAmount: string): boolean {
  const total = Number(paymentAmount) || 0;
  const lines = Object.values(value).map((amount) => Number(amount) || 0);
  if (lines.some((amount) => amount < 0)) return false;
  return lines.reduce((sum, amount) => sum + amount, 0) <= total + 0.0001;
}

/** The split in the shape the API takes, dropping empty and zero lines. */
export function allocationPayload(
  value: Record<string, string>,
): Array<{ chargeId: string; amount: string }> {
  return Object.entries(value)
    .filter(([, amount]) => (Number(amount) || 0) > 0)
    .map(([chargeId, amount]) => ({ chargeId, amount }));
}
