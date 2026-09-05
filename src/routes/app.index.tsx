import { Link, createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, Building2, FileText, Hammer } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { CurrencyStack } from "@/components/kit/Money";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { QueryState, StatSkeleton, TableSkeleton } from "@/components/kit/QueryState";
import { FirstRunChecklist } from "@/components/shell/FirstRunChecklist";
import { RentTimeline } from "@/components/kit/RentTimeline";
import { useCharges, useDashboard, useJurisdictions, type Money } from "@/lib/queries";
import { useCan, useSession } from "@/lib/session-context";
import { formatDate } from "@/lib/portfolio";

export const Route = createFileRoute("/app/")({
  head: () => ({
    meta: [
      { title: "Dashboard | Rentroll" },
      {
        name: "description",
        content:
          "Money owed, occupancy, expiring tenancies, open work orders and compliance across the whole portfolio.",
      },
      { property: "og:title", content: "Dashboard | Rentroll" },
      {
        property: "og:description",
        content: "One view of arrears, occupancy and compliance across Nigeria and the US.",
      },
    ],
  }),
  component: Dashboard,
});

/**
 * CurrencyStack still takes numbers, so decimal strings are converted at the
 * very last step before rendering. Safe because these values are displayed and
 * discarded — every total here was already summed by Postgres in numeric.
 * Nothing in this file adds two amounts together.
 */
function toTotals(rows: Array<{ currency: "NGN" | "USD"; amount: string }>) {
  return rows.map((row) => ({ currency: row.currency, amount: Number(row.amount) }));
}

function Dashboard() {
  const { organisation, membership } = useSession();
  const showMoney = useCan("payment.view");

  const { data, isLoading, error, refetch } = useDashboard();
  const { data: arrearsData, isLoading: arrearsLoading } = useCharges("overdue");
  const { data: reference } = useJurisdictions();

  const counts = data?.counts;
  const expiring = data?.expiringTenancies ?? [];
  const arrears = (arrearsData?.charges ?? []).slice(0, 6);

  const occupancyRate =
    counts && counts.units > 0 ? Math.round((counts.occupied / counts.units) * 100) : 0;

  // The ORGANISATION's enabled jurisdictions, not the platform's catalogue.
  //
  // This was built from `reference.jurisdictions` and then used to filter that
  // same list, which made the filter a tautology: every organisation saw all
  // five, so a Lagos-only agency was shown Texas, Florida and California rules
  // it has never opted into — the exact thing enabling jurisdictions per
  // organisation exists to prevent. The session already carries the right
  // list; it is what the sidebar renders.
  const jurisdictionsInScope = new Set(organisation?.jurisdictions ?? []);

  return (
    <AppShell
      title="Dashboard"
      subtitle={
        organisation ? `${organisation.name} · ${membership?.roleLabel ?? ""}`.trim() : undefined
      }
    >
      {/* Above the figures, because on an empty organisation the figures are
          all zero and say nothing about what to do next. It removes itself
          once all four steps are done. */}
      {counts ? <FirstRunChecklist counts={counts} /> : null}

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<StatSkeleton tiles={4} />}
      >
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <StatTile label="Properties" footnote={`${counts?.units ?? 0} units in scope`}>
            <span className="tabular font-display font-semibold">{counts?.properties ?? 0}</span>
          </StatTile>
          <StatTile
            label="Occupancy"
            footnote={`${(counts?.units ?? 0) - (counts?.occupied ?? 0)} vacant`}
          >
            <span className="tabular font-display font-semibold">{occupancyRate}%</span>
          </StatTile>

          {showMoney ? (
            <>
              <StatTile label="Collected this month" footnote="Payments recorded, not voided">
                <CurrencyStack
                  totals={toTotals(data?.collectedThisMonth ?? [])}
                  emptyLabel="None yet"
                />
              </StatTile>
              <StatTile
                label="Overdue"
                footnote={
                  (data?.overdue.length ?? 0) > 0
                    ? "Past due date with money still owed"
                    : "Nothing overdue"
                }
              >
                <CurrencyStack
                  totals={toTotals(data?.overdue ?? [])}
                  tone="overdue"
                  emptyLabel="Clear"
                />
              </StatTile>
            </>
          ) : (
            <>
              <StatTile label="Open work orders" footnote="Assigned to your scope">
                <span className="tabular font-display font-semibold">
                  {counts?.open_work_orders ?? 0}
                </span>
              </StatTile>
              <StatTile label="Compliance overdue" footnote="Past their statutory deadline">
                <span className="tabular font-display font-semibold">
                  {counts?.compliance_overdue ?? 0}
                </span>
              </StatTile>
            </>
          )}
        </div>

        <div className="mt-6 grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
          <div className="space-y-5">
            {showMoney ? (
              <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <SectionHeading
                  title="Money needing attention"
                  description="Overdue charges, oldest first"
                  action={
                    <Button asChild variant="ghost" size="sm">
                      <Link to="/app/money">View money</Link>
                    </Button>
                  }
                />
                {arrearsLoading ? (
                  <TableSkeleton rows={3} />
                ) : arrears.length === 0 ? (
                  <EmptyState
                    title="Nothing overdue"
                    body="Every charge in your scope is settled or not yet due."
                  />
                ) : (
                  <ul className="divide-y divide-border">
                    {arrears.map((charge) => (
                      <li key={charge.id} className="flex items-center justify-between gap-4 py-3">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium">
                            {charge.tenantName}
                            <span className="ml-2 font-normal text-muted-foreground">
                              {charge.label}
                            </span>
                          </div>
                          <div className="truncate text-xs text-muted-foreground">
                            {charge.propertyName} · due {formatDate(charge.dueDate)}
                          </div>
                        </div>
                        <div className="text-right">
                          <CurrencyStack
                            totals={toTotals([charge.outstanding as Money])}
                            tone="overdue"
                            className="items-end text-base"
                          />
                          <div className="text-xs text-muted-foreground">
                            {charge.daysLate} days late
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ) : null}

            <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <SectionHeading
                title="Tenancies ending soon"
                description="Next 120 days, so notice can be served in time"
                action={
                  <Button asChild variant="ghost" size="sm">
                    <Link to="/app/tenancies">All tenancies</Link>
                  </Button>
                }
              />
              {expiring.length === 0 ? (
                <EmptyState
                  title="No terms ending soon"
                  body="Nothing expires in the next four months."
                />
              ) : (
                <ul className="divide-y divide-border">
                  {/* STACKED rent timelines — the spec's third placement. Each
                      row carries its own bar beneath the summary line, so the
                      question "how much of this term did they actually pay?"
                      is answered before deciding whether to renew. */}
                  {expiring.map((tenancy) => (
                    <li key={tenancy.id} className="py-3">
                      <Link
                        to="/app/tenancies/$tenancyId"
                        params={{ tenancyId: tenancy.id }}
                        className="focus-ringed block rounded-md"
                      >
                        <div className="flex items-center justify-between gap-4">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-medium">{tenancy.tenantName}</div>
                            <div className="truncate text-xs text-muted-foreground">
                              {tenancy.propertyName} · {tenancy.unitLabel}
                            </div>
                          </div>
                          <div className="flex items-center gap-3 text-right">
                            <div>
                              <div className="tabular text-sm">{formatDate(tenancy.endDate)}</div>
                              <div className="text-xs text-muted-foreground">
                                in {tenancy.daysRemaining} days
                              </div>
                            </div>
                            {/* Under 120 days is the point at which notice
                                periods start to bite in both markets, so it is
                                flagged rather than merely listed. */}
                            <Pill tone={tenancy.daysRemaining <= 60 ? "overdue" : "due"}>
                              {tenancy.daysRemaining <= 60 ? "Act now" : "Expiring"}
                            </Pill>
                          </div>
                        </div>
                      </Link>
                      <RentTimeline
                        startDate={tenancy.startDate}
                        endDate={tenancy.endDate}
                        segments={tenancy.timeline}
                        density="compact"
                        className="mt-2"
                        label={`Rent timeline for ${tenancy.tenantName}, ending ${tenancy.endDate}`}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="space-y-5">
            <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <SectionHeading title="Operations" description="Open items in your scope" />
              <ul className="space-y-3">
                <CountRow
                  icon={<Hammer className="h-4 w-4" />}
                  label="Open work orders"
                  value={counts?.open_work_orders ?? 0}
                  to="/app/maintenance"
                />
                <CountRow
                  icon={<FileText className="h-4 w-4" />}
                  label="Applications awaiting review"
                  value={counts?.applications_awaiting ?? 0}
                  to="/app/applications"
                />
                <CountRow
                  icon={<AlertTriangle className="h-4 w-4" />}
                  label="Compliance overdue"
                  value={counts?.compliance_overdue ?? 0}
                  tone={(counts?.compliance_overdue ?? 0) > 0 ? "overdue" : "muted"}
                />
              </ul>
            </section>

            <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <SectionHeading title="Jurisdictions" description="Rules applied automatically" />
              <div className="flex flex-wrap gap-2">
                {(reference?.jurisdictions ?? [])
                  .filter((j) => jurisdictionsInScope.has(j["code"] as string))
                  .map((j) => (
                    <Pill key={j["code"] as string} tone="info">
                      <Building2 className="h-3 w-3" />
                      {(j["label"] as string) ?? (j["code"] as string)}
                    </Pill>
                  ))}
              </div>
            </section>
          </div>
        </div>
      </QueryState>
    </AppShell>
  );
}

function CountRow({
  icon,
  label,
  value,
  to,
  tone = "muted",
}: {
  icon: React.ReactNode;
  label: string;
  value: number;
  to?: string;
  tone?: "muted" | "overdue";
}) {
  const body = (
    <>
      <span className="shrink-0 text-muted-foreground">{icon}</span>
      <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
      <Pill tone={value > 0 && tone === "overdue" ? "overdue" : "muted"}>{value}</Pill>
    </>
  );

  if (!to) return <li className="flex items-center gap-3">{body}</li>;

  return (
    <li>
      <Link
        to={to}
        className="focus-ringed flex items-center gap-3 rounded-md py-1 transition-colors hover:text-foreground"
      >
        {body}
      </Link>
    </li>
  );
}
