import { CurrencyStack } from "@/components/kit/Money";
import type { DashboardPayload } from "@/lib/queries";

/**
 * THE "COLLECTED THIS MONTH" FIGURE, SHOWING ITS OWN WORKING.
 *
 * Two screens in this product answer "how much came in this month" and they
 * answer it differently, on purpose:
 *
 *   THIS CARD reports CASH RECEIVED — every non-voided payment banked this
 *   month, at face value. It is what a manager means by the question, and it is
 *   the number that reconciles to a bank statement.
 *
 *   ACCOUNTING → INCOME STATEMENT reports INCOME RECOGNISED — only the portion
 *   of those payments allocated against an actual charge. It is what an
 *   accountant means, and it is the number that reconciles to the ledger.
 *
 * Both are correct. What was not correct was showing them on two screens with
 * no acknowledgement of each other: a payment recorded well in excess of the
 * tenant's outstanding charge put ~$100M on this card and $1,850 on the income
 * statement for the same period, and nothing anywhere explained the gap. A
 * property manager comparing the two would reasonably conclude one of them was
 * broken.
 *
 * So the difference is shown rather than hidden. When some of the month's cash
 * is unapplied, the card breaks the total into the part that settled charges
 * and the part sitting as credit — and the first of those is, by construction,
 * exactly the income statement's figure. The two screens now explain each other.
 *
 * When everything received has been applied the split is suppressed, because
 * then there is nothing to reconcile and the extra lines are noise.
 */
export function CollectedThisMonth({ rows }: { rows: DashboardPayload["collectedThisMonth"] }) {
  const totals = rows.map((row) => ({
    currency: row.currency,
    amount: Number(row.amount),
  }));

  const applied = rows
    .filter((row) => Number(row.unappliedAmount) > 0)
    .map((row) => ({ currency: row.currency, amount: Number(row.appliedAmount) }));

  const unapplied = rows
    .filter((row) => Number(row.unappliedAmount) > 0)
    .map((row) => ({ currency: row.currency, amount: Number(row.unappliedAmount) }));

  return (
    <div className="space-y-2">
      <CurrencyStack totals={totals} emptyLabel="None yet" />

      {unapplied.length > 0 ? (
        <dl className="space-y-1 border-t border-border pt-2 text-xs">
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-muted-foreground">Applied to charges</dt>
            <dd className="tabular">
              <CurrencyStack totals={applied} className="text-xs" tone="paid" />
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-muted-foreground">Unapplied credit</dt>
            <dd className="tabular">
              <CurrencyStack totals={unapplied} className="text-xs" tone="due" />
            </dd>
          </div>
          <p className="pt-0.5 text-[0.7rem] leading-snug text-muted-foreground">
            Accounting reports the applied figure as income for this period. The rest is money
            received that has not yet settled a charge.
          </p>
        </dl>
      ) : null}
    </div>
  );
}
