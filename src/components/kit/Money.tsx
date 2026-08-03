import { formatAmount, formatMoney } from "@/lib/money";
import type { CurrencyTotal } from "@/lib/portfolio";
import type { Money, RentCycle } from "@/types";
import { CYCLE_LABEL } from "@/lib/money";
import { cn } from "@/lib/utils";

export function MoneyText({
  value,
  className,
  tone = "default",
}: {
  value: Money | undefined | null;
  className?: string;
  tone?: "default" | "paid" | "due" | "overdue" | "muted";
}) {
  const toneClass = {
    default: "",
    paid: "text-paid",
    due: "text-due",
    overdue: "text-overdue",
    muted: "text-muted-foreground",
  }[tone];
  return <span className={cn("tabular", toneClass, className)}>{formatMoney(value)}</span>;
}

export function RentText({
  rent,
  cycle,
  className,
}: {
  rent: Money;
  cycle: RentCycle;
  className?: string;
}) {
  return (
    <span className={cn("tabular", className)}>
      {formatMoney(rent)}
      <span className="ml-1 text-xs font-normal text-muted-foreground">{CYCLE_LABEL[cycle]}</span>
    </span>
  );
}

/** Multi-currency figure: NGN and USD stacked, never added together. */
export function CurrencyStack({
  totals,
  className,
  tone = "default",
  emptyLabel = "—",
}: {
  totals: CurrencyTotal[];
  className?: string;
  tone?: "default" | "paid" | "due" | "overdue";
  emptyLabel?: string;
}) {
  const toneClass = { default: "", paid: "text-paid", due: "text-due", overdue: "text-overdue" }[tone];
  if (totals.length === 0) {
    return <span className={cn("tabular text-muted-foreground", className)}>{emptyLabel}</span>;
  }
  return (
    <div className={cn("flex flex-col", className)}>
      {totals.map((total) => (
        <span key={total.currency} className={cn("tabular font-display font-semibold", toneClass)}>
          {formatAmount(total.amount, total.currency)}
        </span>
      ))}
    </div>
  );
}
