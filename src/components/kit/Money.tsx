import { formatAmount, formatMoney } from "@/lib/money";
import type { CurrencyTotal } from "@/lib/portfolio";
import type { Money, RentCycle } from "@/types";
import { CYCLE_LABEL } from "@/lib/money";
import { useDisplayCurrency } from "@/lib/display-currency";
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
  const { view, converted } = useDisplayCurrency();
  const toneClass = {
    default: "",
    paid: "text-paid",
    due: "text-due",
    overdue: "text-overdue",
    muted: "text-muted-foreground",
  }[tone];
  const shown = view(value);
  return (
    <span
      className={cn(
        "tabular",
        toneClass,
        converted(value) &&
          "underline decoration-dotted decoration-muted-foreground underline-offset-4",
        className,
      )}
      title={converted(value) ? `Billed as ${formatMoney(value)}` : undefined}
    >
      {formatMoney(shown)}
    </span>
  );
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
      <MoneyText value={rent} />
      <span className="ml-1 text-xs font-normal text-muted-foreground">{CYCLE_LABEL[cycle]}</span>
    </span>
  );
}

/** Multi-currency figure: NGN and USD stacked, never added together, unless a display currency is chosen. */
export function CurrencyStack({
  totals,
  className,
  tone = "default",
  emptyLabel = "-",
}: {
  totals: CurrencyTotal[];
  className?: string;
  tone?: "default" | "paid" | "due" | "overdue";
  emptyLabel?: string;
}) {
  const { display, view } = useDisplayCurrency();
  const toneClass = { default: "", paid: "text-paid", due: "text-due", overdue: "text-overdue" }[
    tone
  ];
  if (totals.length === 0) {
    return <span className={cn("tabular text-muted-foreground", className)}>{emptyLabel}</span>;
  }

  if (display !== "native") {
    const combined = totals.reduce(
      (sum, total) => sum + (view({ amount: total.amount, currency: total.currency })?.amount ?? 0),
      0,
    );
    return (
      <div className={cn("flex flex-col", className)}>
        <span className={cn("tabular font-display font-semibold", toneClass)}>
          {formatAmount(combined, display)}
        </span>
        {totals.length > 1 ? (
          <span className="text-[0.7rem] font-normal text-muted-foreground">
            {totals.map((t) => formatAmount(t.amount, t.currency)).join(" + ")}
          </span>
        ) : null}
      </div>
    );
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
