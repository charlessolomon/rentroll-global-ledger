import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Building2, Download, FileText, PieChart } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading } from "@/components/kit/Layout";
import { QueryState, StatSkeleton } from "@/components/kit/QueryState";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { useOwner } from "@/lib/queries";
import {
  StatementDocument,
  type StatementForPrint,
} from "@/components/documents/StatementDocument";
import { formatAmount, formatDecimal } from "@/lib/money";
import { formatDate } from "@/lib/portfolio";

export const Route = createFileRoute("/app/owner")({
  head: () => ({
    meta: [
      { title: "My portfolio | Rentroll" },
      {
        name: "description",
        content:
          "What your properties earned, what they cost, and what is due to you — in your own currency, with the rate that produced it.",
      },
    ],
  }),
  component: OwnerView,
});

/**
 * THE OWNER INTERFACE.
 *
 * Calm and sparse. Few figures, set large. It reads like a good bank statement,
 * because it is opened monthly rather than daily — there are no queues, no work
 * lists and nothing that asks the owner to do a job.
 *
 * THE HEADLINE FOLLOWS THE OWNER'S OWN CURRENCY, with the operating figure, the
 * rate and the rate's date beneath it. Tolu earns in dollars and owns in Lagos;
 * showing him only naira makes him do the conversion, and showing him only
 * dollars hides what the building actually did.
 *
 * A converted figure is NEVER shown without the original beside it, and never
 * at all when no rate has been captured.
 */
function OwnerView() {
  const { data, isLoading, error, refetch } = useOwner();
  const [printing, setPrinting] = useState<StatementForPrint | null>(null);

  const owner = data?.owner;
  const properties = data?.properties ?? [];
  const income = data?.income ?? [];
  const expenses = data?.expenses ?? [];
  const statements = data?.statements ?? [];
  const fx = data?.fx ?? null;

  const occupied = properties.reduce((total, p) => total + p.occupiedCount, 0);
  const units = properties.reduce((total, p) => total + p.unitCount, 0);

  return (
    <AppShell
      title="My portfolio"
      subtitle={
        owner
          ? `Reported in ${owner.reportingCurrency}${
              fx ? ` · 1 ${fx.base} = ${fx.rate} ${fx.quote} on ${formatDate(fx.asOf)}` : ""
            }`
          : undefined
      }
    >
      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<StatSkeleton tiles={3} />}
      >
        {owner ? (
          <div className="space-y-8">
            {/* The three figures that matter, set large. */}
            <div className="grid gap-5 md:grid-cols-3">
              <BigFigure
                label="Received this year"
                totals={income}
                reportingCurrency={owner.reportingCurrency}
                fx={fx}
              />
              <BigFigure
                label="Spent on repairs"
                totals={expenses}
                reportingCurrency={owner.reportingCurrency}
                fx={fx}
                emptyLabel="Nothing spent"
              />
              <div className="rounded-xl border border-border bg-card p-6 shadow-plate">
                <div className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Occupancy
                </div>
                <div className="tabular mt-3 font-display text-4xl font-semibold">
                  {units === 0 ? "—" : `${Math.round((occupied / units) * 100)}%`}
                </div>
                <p className="mt-2 text-sm text-muted-foreground">
                  {occupied} of {units} units let across {properties.length}{" "}
                  {properties.length === 1 ? "property" : "properties"}
                </p>
              </div>
            </div>

            <section>
              <SectionHeading
                title="Your properties"
                description="Your share of each, and how much of it is let"
              />
              {properties.length === 0 ? (
                <EmptyState
                  icon={<Building2 className="h-7 w-7" />}
                  title="No properties yet"
                  body="Properties you own appear here once ownership is recorded."
                />
              ) : (
                <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                  {properties.map((property) => (
                    <Link
                      key={property.id}
                      to="/app/properties/$propertyId"
                      params={{ propertyId: property.id }}
                      className="focus-ringed overflow-hidden rounded-xl border border-border bg-card shadow-plate transition-shadow hover:shadow-lift"
                    >
                      {property.coverPhotoUrl ? (
                        <img
                          src={property.coverPhotoUrl}
                          alt={`${property.name}, ${property.city}`}
                          loading="lazy"
                          className="aspect-[16/9] w-full object-cover"
                        />
                      ) : (
                        <div className="flex aspect-[16/9] w-full items-center justify-center bg-muted">
                          <Building2 className="h-7 w-7 text-muted-foreground" aria-hidden />
                        </div>
                      )}
                      <div className="space-y-2 p-4">
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-display text-base font-semibold leading-tight">
                            {property.name}
                          </h3>
                          {/* Co-ownership must read correctly: a 50% share is
                              not the same as owning the building. */}
                          <Pill tone={Number(property.sharePercent) === 100 ? "muted" : "info"}>
                            {Number(property.sharePercent)}% yours
                          </Pill>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {property.addressLine}, {property.city}
                        </p>
                        <div className="flex items-end justify-between gap-3 border-t border-border pt-3">
                          <div>
                            <div className="text-[0.66rem] uppercase tracking-[0.14em] text-muted-foreground">
                              Let
                            </div>
                            <div className="tabular mt-0.5 font-display font-semibold">
                              {property.occupiedCount}/{property.unitCount}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-[0.66rem] uppercase tracking-[0.14em] text-muted-foreground">
                              Rent / yr
                            </div>
                            <div className="tabular mt-0.5 font-display font-semibold">
                              {property.rentRoll.length === 0
                                ? "—"
                                : property.rentRoll
                                    .map((r) => formatDecimal(r.amount, r.currency))
                                    .join(" + ")}
                            </div>
                          </div>
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </section>

            <section>
              <SectionHeading
                title="Your statements"
                description="Income, costs, the management fee and what was due to you"
              />
              {statements.length === 0 ? (
                <EmptyState
                  icon={<FileText className="h-7 w-7" />}
                  title="No statements yet"
                  body="Your agent produces these for each period. They will appear here to read or download."
                />
              ) : (
                <ul className="space-y-3">
                  {statements.map((statement) => (
                    <li
                      key={statement.id}
                      className="rounded-xl border border-border bg-card p-5 shadow-plate"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div>
                          <div className="font-display text-sm font-semibold">
                            {formatDate(statement.periodStart)} – {formatDate(statement.periodEnd)}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {statement.propertyName ?? "All properties"}
                            {statement.sentAt
                              ? ` · sent ${formatDate(statement.sentAt)}`
                              : " · not yet sent"}
                          </div>
                        </div>
                        <div className="text-right">
                          {/* Headline in the owner's currency; operating figure,
                              rate and date beneath it. Never one without the
                              other. */}
                          {statement.reportingNetDue && statement.reportingCurrency ? (
                            <>
                              <div className="tabular font-display text-2xl font-semibold">
                                {formatDecimal(
                                  statement.reportingNetDue,
                                  statement.reportingCurrency,
                                )}
                              </div>
                              <div className="tabular text-xs text-muted-foreground">
                                {formatDecimal(statement.netDue.amount, statement.netDue.currency)}
                                {statement.fxRate && statement.fxDate
                                  ? ` at ${statement.fxRate} on ${formatDate(statement.fxDate)}`
                                  : ""}
                              </div>
                            </>
                          ) : (
                            <div className="tabular font-display text-2xl font-semibold">
                              {formatDecimal(statement.netDue.amount, statement.netDue.currency)}
                            </div>
                          )}
                          <div className="text-[0.7rem] uppercase tracking-[0.14em] text-muted-foreground">
                            Due to you
                          </div>
                        </div>
                      </div>

                      <dl className="mt-4 grid grid-cols-3 gap-4 border-t border-border pt-3 text-sm">
                        <Line label="Income" money={statement.income} />
                        <Line label="Costs" money={statement.expenses} />
                        <Line label="Management fee" money={statement.managementFee} />
                      </dl>

                      {statement.note ? (
                        <p className="mt-3 text-sm text-muted-foreground">{statement.note}</p>
                      ) : null}

                      {/* Was inert. Opens the branded statement — the agent's
                          logo, not ours — which the browser saves as a PDF. */}
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-4"
                        onClick={() => setPrinting(statement)}
                      >
                        <Download className="mr-1.5 h-4 w-4" /> Download PDF
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {!fx && owner.reportingCurrency ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <PieChart className="h-3.5 w-3.5" />
                No exchange rate has been captured, so figures are shown in the currency each
                property operates in rather than converted at a guessed rate.
              </p>
            ) : null}
          </div>
        ) : (
          /* The endpoint answers with a null owner when the signed-in person
             holds statement.view but has no party row — staff opening the
             owner screen. Say that plainly rather than rendering nothing. */
          <EmptyState
            icon={<Building2 className="h-7 w-7" />}
            title="This view belongs to owners"
            body="You are not linked to an owner record in this organisation, so there is no portfolio to show. Owners see their own properties, income and statements here."
          />
        )}
      </QueryState>

      {printing ? (
        <StatementDocument
          statement={printing}
          ownerName={owner?.name ?? "Owner"}
          onClose={() => setPrinting(null)}
        />
      ) : null}
    </AppShell>
  );
}

/**
 * A headline total.
 *
 * Converts only when a rate exists, and always keeps the original visible. A
 * portfolio spanning two currencies shows both rather than a single number that
 * would require a rate nobody quoted.
 */
function BigFigure({
  label,
  totals,
  reportingCurrency,
  fx,
  emptyLabel = "Nothing yet",
}: {
  label: string;
  totals: Array<{ currency: "NGN" | "USD"; amount: string }>;
  reportingCurrency: "NGN" | "USD";
  fx: { base: string; quote: string; rate: string; asOf: string } | null;
  emptyLabel?: string;
}) {
  if (totals.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-card p-6 shadow-plate">
        <div className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          {label}
        </div>
        <div className="mt-3 font-display text-4xl font-semibold text-muted-foreground">—</div>
        <p className="mt-2 text-sm text-muted-foreground">{emptyLabel}</p>
      </div>
    );
  }

  // Convert each native total into the owner's currency, but only where a rate
  // covers that pair. Anything unconvertible stays native and is listed below.
  const convertible = fx !== null && fx.quote === reportingCurrency;
  const converted = convertible
    ? totals.reduce((sum, total) => {
        if (total.currency === reportingCurrency) return sum + Number(total.amount);
        if (total.currency !== fx.base) return sum;
        return sum + Number(total.amount) * Number(fx.rate);
      }, 0)
    : null;

  const allCovered =
    convertible &&
    totals.every((total) => total.currency === reportingCurrency || total.currency === fx.base);

  return (
    <div className="rounded-xl border border-border bg-card p-6 shadow-plate">
      <div className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        {label}
      </div>

      {converted !== null && allCovered ? (
        <>
          <div className="tabular mt-3 font-display text-4xl font-semibold">
            {formatAmount(converted, reportingCurrency)}
          </div>
          <p className="tabular mt-2 text-sm text-muted-foreground">
            {totals.map((t) => formatDecimal(t.amount, t.currency)).join(" + ")}
            {fx ? (
              <span className="mt-0.5 block text-xs">
                at {fx.rate} on {formatDate(fx.asOf)}
              </span>
            ) : null}
          </p>
        </>
      ) : (
        <>
          <div className="mt-3 space-y-1">
            {totals.map((total) => (
              <div key={total.currency} className="tabular font-display text-3xl font-semibold">
                {formatDecimal(total.amount, total.currency)}
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Shown as earned. No rate is on file to convert these.
          </p>
        </>
      )}
    </div>
  );
}

function Line({
  label,
  money,
}: {
  label: string;
  money: { amount: string; currency: "NGN" | "USD" };
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular mt-0.5 font-medium">{formatDecimal(money.amount, money.currency)}</dd>
    </div>
  );
}
