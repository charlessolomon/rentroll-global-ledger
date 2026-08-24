import { Download, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { OrgBrand } from "@/components/brand/Brand";
import { useSession } from "@/lib/session-context";
import { formatDecimal } from "@/lib/money";
import { formatDate } from "@/lib/portfolio";
import type { Money } from "@/lib/queries";

/**
 * THE OWNER STATEMENT, as a document.
 *
 * CUSTOMER BRANDING, NOT OURS. An owner reading their statement sees their
 * agent's name and logo at the top of it. Rentroll is the software the agency
 * pays for; it is not a party to their relationship, and putting our wordmark
 * on their remittance advice would be claiming otherwise.
 *
 * "Download PDF" is the browser's own print-to-PDF, and it is deliberate rather
 * than a shortcut. Generating a PDF in the browser means shipping a rendering
 * library and maintaining a second layout that drifts from this one; printing
 * this exact markup means what the owner saves is what they were shown. The
 * print stylesheet below hides everything but the document.
 *
 * A CONVERTED FIGURE NEVER APPEARS WITHOUT ITS RATE AND DATE. That rule holds
 * in the database (owner_statements_fx_shape), in the AI notes, and here — a
 * cross-border owner reading "$3,120" with no rate cannot tell what the
 * building actually earned.
 */

export interface StatementForPrint {
  id: string;
  periodStart: string;
  periodEnd: string;
  propertyName: string | null;
  income: Money;
  expenses: Money;
  managementFee: Money;
  netDue: Money;
  reportingCurrency: "NGN" | "USD" | null;
  reportingNetDue: string | null;
  fxRate: string | null;
  fxDate: string | null;
  note: string | null;
  sentAt: string | null;
}

export function StatementDocument({
  statement,
  ownerName,
  onClose,
}: {
  statement: StatementForPrint;
  ownerName: string;
  onClose: () => void;
}) {
  const { organisation } = useSession();

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl print:max-h-none print:overflow-visible print:border-0 print:shadow-none">
        <DialogHeader className="print:hidden">
          <DialogTitle>Owner statement</DialogTitle>
          <DialogDescription>
            {formatDate(statement.periodStart)} to {formatDate(statement.periodEnd)}
          </DialogDescription>
        </DialogHeader>

        {/* Everything below prints. Everything outside it does not — see the
            print rules at the foot of this file. */}
        <article id="statement-print-area" className="space-y-6 text-sm">
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
            <div>
              {organisation ? (
                <OrgBrand
                  name={organisation.name}
                  logoUrl={organisation.logoUrl ?? ""}
                  subtitle="Owner statement"
                  size="lg"
                />
              ) : (
                <span className="font-display text-lg font-semibold">Owner statement</span>
              )}
              <p className="mt-1 text-xs text-muted-foreground">
                {statement.propertyName ?? "All properties"}
              </p>
            </div>

            <div className="text-right">
              <p className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Statement period
              </p>
              <p className="tabular mt-0.5 text-sm">
                {formatDate(statement.periodStart)} – {formatDate(statement.periodEnd)}
              </p>
              <p className="mt-2 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Prepared for
              </p>
              <p className="text-sm">{ownerName}</p>
            </div>
          </header>

          <table className="w-full">
            <tbody className="divide-y divide-border">
              <Row label="Rent and other income collected" money={statement.income} />
              <Row label="Expenses paid on your behalf" money={statement.expenses} negative />
              <Row label="Management fee" money={statement.managementFee} negative />
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-foreground/20">
                <th scope="row" className="py-3 text-left font-display text-base font-semibold">
                  Net due to you
                </th>
                <td className="tabular py-3 text-right font-display text-xl font-semibold">
                  {formatDecimal(statement.netDue.amount, statement.netDue.currency)}
                </td>
              </tr>

              {/* The converted figure, WITH the rate and the date that produced
                  it. There is no branch here that prints one without the other. */}
              {statement.reportingNetDue &&
              statement.reportingCurrency &&
              statement.fxRate &&
              statement.fxDate ? (
                <tr>
                  <th
                    scope="row"
                    className="pb-3 text-left text-xs font-normal text-muted-foreground"
                  >
                    In your reporting currency, at{" "}
                    {Number(statement.fxRate).toLocaleString("en-US")} on{" "}
                    {formatDate(statement.fxDate)}
                  </th>
                  <td className="tabular pb-3 text-right text-sm">
                    {formatDecimal(statement.reportingNetDue, statement.reportingCurrency)}
                  </td>
                </tr>
              ) : null}
            </tfoot>
          </table>

          {statement.note ? (
            <section className="rounded-lg border border-border bg-surface p-4">
              <h3 className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                About this period
              </h3>
              <p className="mt-1.5 whitespace-pre-wrap leading-relaxed">{statement.note}</p>
            </section>
          ) : null}

          <footer className="border-t border-border pt-3 text-xs text-muted-foreground">
            <p>
              {statement.sentAt
                ? `Issued ${formatDate(statement.sentAt.slice(0, 10))}.`
                : "Draft — not yet issued."}{" "}
              Figures are stated in the currency each property operates in.
            </p>
            <p className="mt-1">
              Funds settle directly from {organisation?.name ?? "your agent"}'s own payment
              processor. This statement is a record of what was collected and what is due, not a
              transfer.
            </p>
          </footer>
        </article>

        <div className="flex flex-wrap gap-2 print:hidden">
          <Button onClick={() => window.print()}>
            <Download className="mr-1.5 h-4 w-4" aria-hidden />
            Download PDF
          </Button>
          <Button variant="outline" onClick={() => window.print()}>
            <Printer className="mr-1.5 h-4 w-4" aria-hidden />
            Print
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>

        {/* Scoped to this document. Without it the browser prints the sidebar,
            the topbar and a dimmed overlay across the page. */}
        <style>{`
          @media print {
            body * { visibility: hidden !important; }
            #statement-print-area, #statement-print-area * { visibility: visible !important; }
            #statement-print-area {
              position: absolute;
              inset: 0;
              margin: 0;
              padding: 24px;
              width: 100%;
              background: white;
              color: black;
            }
            @page { margin: 16mm; }
          }
        `}</style>
      </DialogContent>
    </Dialog>
  );
}

function Row({
  label,
  money,
  negative = false,
}: {
  label: string;
  money: Money;
  negative?: boolean;
}) {
  return (
    <tr>
      <th scope="row" className="py-2.5 text-left font-normal">
        {label}
      </th>
      <td className="tabular py-2.5 text-right">
        {negative && Number(money.amount) > 0 ? "−" : ""}
        {formatDecimal(money.amount, money.currency)}
      </td>
    </tr>
  );
}
