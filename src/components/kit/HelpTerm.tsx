import { HelpCircle } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useHelpTerms } from "@/lib/queries";
import { cn } from "@/lib/utils";

/**
 * "WHAT IS THIS?" BESIDE A FINANCIAL OR LEGAL TERM.
 *
 * Caution deposit, agency fee, allocation, service charge, stamp duty, adverse
 * action — every one of these is obvious to the person who wrote the software
 * and opaque to a tenant reading a receipt or an owner reading a statement. The
 * cost of not explaining them is a phone call to the agency; the cost of
 * explaining them badly is a longer one.
 *
 * THE TEXT IS DATA, NOT MARKUP. It comes from `help_terms`, so the wording can
 * be corrected without a deploy and says the same thing on every screen it
 * appears on. A tooltip written inline in one component and paraphrased in
 * another is how two surfaces end up disagreeing about what a caution deposit
 * is.
 *
 * A POPOVER, NOT A TOOLTIP. Two sentences do not fit comfortably in a hover
 * label, hover does not exist on the phone where tenants actually read this,
 * and a keyboard user needs to be able to open it. This is a real button.
 *
 * Renders NOTHING when the term is unknown. A help icon that opens an empty
 * card is worse than no icon: it teaches people the feature is broken.
 */
export function HelpTerm({
  termKey,
  className,
  label,
}: {
  /** A key in `help_terms` — 'caution_deposit', 'allocation', 'stamp_duty'. */
  termKey: string;
  className?: string;
  /** Renders the term's name as text with the icon after it. */
  label?: boolean;
}) {
  const { data } = useHelpTerms();
  const term = data?.helpTerms.find((entry) => entry.key === termKey);

  // Absent while loading, and absent for good if the key is wrong. Either way
  // the surrounding sentence still reads correctly without it.
  if (!term) return null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          // Named for screen readers, because a bare icon button announces
          // itself as "button" and tells nobody anything.
          aria-label={`What is ${term.term}?`}
          className={cn(
            "focus-ringed inline-flex items-center gap-1 rounded text-muted-foreground transition-colors hover:text-foreground",
            className,
          )}
        >
          {label ? <span className="text-inherit">{term.term}</span> : null}
          <HelpCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
        </button>
      </PopoverTrigger>

      <PopoverContent align="start" className="w-80">
        <p className="font-display text-sm font-semibold">{term.term}</p>
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{term.explanation}</p>
      </PopoverContent>
    </Popover>
  );
}
