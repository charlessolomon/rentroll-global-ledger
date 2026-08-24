import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { DashboardPayload } from "@/lib/queries";

/**
 * THE FIRST-RUN CHECKLIST.
 *
 * Four steps, in the order the product actually requires them: a property, a
 * unit inside it, a tenancy on that unit, and a payment against that tenancy.
 * Each depends on the one before, which is why they are numbered rather than
 * offered as a menu — an agency that starts at "record a payment" has nothing
 * to record it against.
 *
 * PROGRESS IS DERIVED, NEVER STORED. Every tick is a live count from the
 * dashboard, so it cannot claim a property exists after somebody archived the
 * only one. A stored "onboarding_step" column would drift the first time
 * anybody deleted anything, and a checklist that lies about what you have done
 * is worse than none.
 *
 * DISMISSAL IS PER BROWSER, and deliberately so. It is a nudge, not a record:
 * it needs no server round trip, no schema, and no migration to remove later.
 * The one thing it must do is stay dismissed, which localStorage does.
 *
 * It disappears on its own once all four are done — the reward for finishing
 * is that it stops asking.
 */

const DISMISS_KEY = "rentroll.first-run.dismissed";

interface Step {
  label: string;
  done: boolean;
  to: string;
  cta: string;
  /** Why this step exists, in one line. */
  hint: string;
}

export function FirstRunChecklist({ counts }: { counts: DashboardPayload["counts"] }) {
  const [dismissed, setDismissed] = useState(true);

  // Read after mount rather than during render: this component server-renders,
  // and touching localStorage in the initial pass would throw there.
  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(DISMISS_KEY) === "1");
    } catch {
      // Private browsing, or storage disabled. Showing it is the safe default.
      setDismissed(false);
    }
  }, []);

  const steps: Step[] = [
    {
      label: "Add a property",
      done: counts.properties > 0,
      to: "/app/properties",
      cta: "Go to Properties",
      hint: "Its jurisdiction decides the fee stack, the compliance rows and the notices.",
    },
    {
      label: "Add a unit",
      done: counts.units > 0,
      to: "/app/properties",
      cta: "Open a property",
      hint: "A unit carries the rent, its cycle and the photographs.",
    },
    {
      label: "Create a tenancy",
      done: counts.tenancies > 0,
      to: "/app/tenancies/new",
      cta: "Start the wizard",
      hint: "The fee stack is calculated for you, and the payment schedule follows.",
    },
    {
      label: "Record a payment",
      done: counts.payments > 0,
      to: "/app/money",
      cta: "Go to Money",
      hint: "Transfer and cash are as quick to record as a card payment.",
    },
  ];

  const complete = steps.filter((step) => step.done).length;

  // Finished, or waved away. Either way it stops asking.
  if (dismissed || complete === steps.length) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // The state above already hides it for this session; persisting is a
      // convenience, not a requirement.
    }
  };

  // The first unfinished step is the one that gets the button. Four buttons
  // competing for attention is not guidance.
  const next = steps.find((step) => !step.done);

  return (
    <section className="mb-6 rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold">Getting set up</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {complete} of {steps.length} done. Each step needs the one before it.
          </p>
        </div>

        <Button
          variant="ghost"
          size="sm"
          onClick={dismiss}
          aria-label="Dismiss the setup checklist"
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>

      <ol className="mt-4 space-y-2">
        {steps.map((step, index) => {
          const isNext = step === next;

          return (
            <li
              key={step.label}
              className={cn(
                "flex flex-wrap items-center gap-3 rounded-lg border p-3 transition-colors",
                step.done
                  ? "border-paid/40 bg-paid-soft"
                  : isNext
                    ? "border-border bg-surface"
                    : "border-border opacity-60",
              )}
            >
              <span
                className={cn(
                  "tabular flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                  step.done ? "bg-paid text-white" : "bg-muted text-muted-foreground",
                )}
                aria-hidden
              >
                {step.done ? <Check className="h-3.5 w-3.5" /> : index + 1}
              </span>

              <div className="min-w-0 flex-1">
                <span className={cn("block text-sm font-medium", step.done && "text-paid")}>
                  {step.label}
                </span>
                {!step.done ? (
                  <span className="block text-xs text-muted-foreground">{step.hint}</span>
                ) : null}
              </div>

              {isNext ? (
                <Button asChild size="sm">
                  <Link to={step.to}>{step.cta}</Link>
                </Button>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
