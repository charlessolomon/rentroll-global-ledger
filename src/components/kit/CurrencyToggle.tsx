import { Check, Coins } from "lucide-react";
import { useDisplayCurrency, type DisplayCurrency } from "@/lib/display-currency";
import { cn } from "@/lib/utils";

const OPTIONS: { value: DisplayCurrency; label: string; hint: string }[] = [
  { value: "native", label: "As billed", hint: "Each figure in the currency it was billed in" },
  { value: "NGN", label: "₦", hint: "Show everything in naira" },
  { value: "USD", label: "$", hint: "Show everything in dollars" },
];

/**
 * Nothing converts until one of these is clicked. "As billed" is the honest default.
 */
export function CurrencyToggle({ className }: { className?: string }) {
  const { display, setDisplay, rate, rateDate, canConvert } = useDisplayCurrency();
  const index = OPTIONS.findIndex((o) => o.value === display);

  // No rate on file means nothing can be converted, so the toggle says why
  // rather than offering a choice that would silently do nothing.
  const title =
    canConvert && rate !== null
      ? `1 USD = ₦${rate.toLocaleString("en-US")} on ${rateDate}`
      : "No exchange rate on file, so figures stay in the currency they were billed in";

  return (
    <div
      className={cn(
        "group relative flex h-9 shrink-0 items-center rounded-full border border-border bg-elevated p-0.5 shadow-plate",
        !canConvert && "opacity-60",
        className,
      )}
      role="group"
      aria-label="Display currency"
      title={title}
    >
      <span
        aria-hidden
        className="absolute left-0.5 top-0.5 h-8 rounded-full bg-primary shadow-sm transition-all duration-300 ease-out"
        style={{
          width: index === 0 ? "6.5rem" : "2.5rem",
          transform:
            index === 0 ? "translateX(0)" : index === 1 ? "translateX(6.5rem)" : "translateX(9rem)",
        }}
      />
      {OPTIONS.map((option) => {
        const active = option.value === display;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => setDisplay(option.value)}
            aria-pressed={active}
            disabled={!canConvert && option.value !== "native"}
            title={canConvert || option.value === "native" ? option.hint : title}
            className={cn(
              "focus-ringed relative z-10 flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full text-xs font-semibold transition-colors duration-200",
              option.value === "native" ? "w-22 px-3" : "w-10",
              active ? "text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
            style={option.value === "native" ? { width: "6.5rem" } : { width: "2.5rem" }}
          >
            {option.value === "native" ? (
              active ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <Coins className="h-3.5 w-3.5" />
              )
            ) : null}
            <span className={option.value === "native" ? "" : "text-sm"}>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
