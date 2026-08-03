import { Link, createFileRoute } from "@tanstack/react-router";
import { AlertTriangle, Building2, CalendarClock, Hammer, ShieldCheck } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { CurrencyStack } from "@/components/kit/Money";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill, TenancyStatusPill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import {
  getJurisdiction, listCharges, listComplianceTasks, listParties, listProperties,
  listTenancies, listUnits, listWorkOrders,
} from "@/data";
import { ROLES, can } from "@/lib/permissions";
import {
  daysUntil, expiringSoon, formatDate, occupancy, outstanding, overdue, rentRoll,
} from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app/")({
  head: () => ({
    meta: [
      { title: "Dashboard — Rentroll" },
      {
        name: "description",
        content:
          "Money owed, occupancy, expiring tenancies, open work orders and compliance across the whole portfolio.",
      },
      { property: "og:title", content: "Dashboard — Rentroll" },
      {
        property: "og:description",
        content: "One view of arrears, occupancy and compliance across Nigeria and the US.",
      },
    ],
  }),
  component: Dashboard,
});

function Dashboard() {
  const { session, organisation } = useSession();
  const role = session ? ROLES[session.membership.roleKey] : null;

  const properties = listProperties(session);
  const units = listUnits(session);
  const tenancies = listTenancies(session);
  const charges = listCharges(session);
  const workOrders = listWorkOrders(session).filter((w) => w.status !== "closed");
  const compliance = listComplianceTasks(session).filter((c) => c.status !== "done");
  const parties = listParties(session);

  const occ = occupancy(units);
  const expiring = expiringSoon(tenancies).slice(0, 6);
  const arrears = charges
    .filter((c) => c.status === "overdue" || c.status === "part_paid")
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .slice(0, 6);

  const partyOf = (tenancyId: string) => {
    const tenancy = tenancies.find((t) => t.id === tenancyId);
    return parties.find((p) => p.id === tenancy?.partyId)?.name ?? "—";
  };
  const propertyOf = (tenancyId: string) => {
    const tenancy = tenancies.find((t) => t.id === tenancyId);
    return properties.find((p) => p.id === tenancy?.propertyId);
  };
  const showMoney = can(session, "payment.view");

  return (
    <AppShell
      title="Dashboard"
      subtitle={organisation ? `${organisation.name} · ${role?.label}` : undefined}
    >
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <StatTile label="Properties" footnote={`${occ.total} units in scope`}>
          <span className="tabular font-display font-semibold">{properties.length}</span>
        </StatTile>
        <StatTile
          label="Occupancy"
          footnote={`${occ.vacant} vacant · ${occ.notice} on notice`}
        >
          <span className="tabular font-display font-semibold">
            {Math.round(occ.rate * 100)}%
          </span>
        </StatTile>
        {showMoney ? (
          <>
            <StatTile label="Rent roll / yr" footnote="Annualised, contracted">
              <CurrencyStack totals={rentRoll(tenancies)} />
            </StatTile>
            <StatTile
              label="Overdue"
              footnote={`${outstanding(charges).length > 0 ? "Outstanding incl. not-yet-late charges" : "Nothing outstanding"}`}
            >
              <CurrencyStack totals={overdue(charges)} tone="overdue" emptyLabel="Clear" />
            </StatTile>
          </>
        ) : (
          <>
            <StatTile label="Open work orders" footnote="Assigned to your scope">
              <span className="tabular font-display font-semibold">{workOrders.length}</span>
            </StatTile>
            <StatTile label="Compliance" footnote="Items still open">
              <span className="tabular font-display font-semibold">{compliance.length}</span>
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
                description="Overdue and part-paid charges, oldest first"
                action={
                  <Button asChild variant="ghost" size="sm">
                    <Link to="/app/properties">View portfolio</Link>
                  </Button>
                }
              />
              {arrears.length === 0 ? (
                <EmptyState title="Nothing overdue" body="Every charge in your scope is settled or not yet due." />
              ) : (
                <ul className="divide-y divide-border">
                  {arrears.map((charge) => {
                    const property = propertyOf(charge.tenancyId);
                    const juris = property ? getJurisdiction(property.jurisdictionCode) : undefined;
                    return (
                      <li key={charge.id} className="flex items-center justify-between gap-4 py-3">
                        <div className="min-w-0">
                          <div className="truncate text-sm font-medium">
                            {partyOf(charge.tenancyId)}
                            <span className="ml-2 font-normal text-muted-foreground">
                              {charge.label}
                            </span>
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {property?.name ?? "—"} · due {formatDate(charge.dueDate, juris?.dateFormat)}
                          </div>
                        </div>
                        <div className="text-right">
                          <CurrencyStack
                            totals={[
                              {
                                currency: charge.amount.currency,
                                amount: charge.amount.amount - charge.paidAmount,
                              },
                            ]}
                            tone={charge.status === "overdue" ? "overdue" : "due"}
                            className="items-end text-base"
                          />
                          <div className="text-xs text-muted-foreground">
                            {charge.status === "overdue"
                              ? `${Math.abs(daysUntil(charge.dueDate))} days late`
                              : "Part paid"}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ) : null}

          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading
              title="Tenancies ending soon"
              description="Next 120 days, so notice can be served in time"
            />
            {expiring.length === 0 ? (
              <EmptyState title="No terms ending soon" body="Nothing expires in the next four months." />
            ) : (
              <ul className="divide-y divide-border">
                {expiring.map((tenancy) => {
                  const property = properties.find((p) => p.id === tenancy.propertyId);
                  const juris = property ? getJurisdiction(property.jurisdictionCode) : undefined;
                  const days = daysUntil(tenancy.endDate);
                  return (
                    <li key={tenancy.id} className="flex items-center justify-between gap-4 py-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">
                          {parties.find((p) => p.id === tenancy.partyId)?.name ?? "—"}
                        </div>
                        <div className="truncate text-xs text-muted-foreground">
                          {property?.name} · {units.find((u) => u.id === tenancy.unitId)?.label}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 text-right">
                        <div>
                          <div className="tabular text-sm">
                            {formatDate(tenancy.endDate, juris?.dateFormat)}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            in {days} days
                            {juris ? ` · ${juris.noticePeriodDays}-day notice` : ""}
                          </div>
                        </div>
                        <TenancyStatusPill status={tenancy.status} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <div className="space-y-5">
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading title="Open work orders" />
            {workOrders.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing open in your scope.</p>
            ) : (
              <ul className="space-y-3">
                {workOrders.slice(0, 5).map((order) => (
                  <li key={order.id} className="flex items-start gap-3">
                    <Hammer className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{order.title}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {properties.find((p) => p.id === order.propertyId)?.name}
                      </div>
                    </div>
                    <Pill tone={order.urgency === "emergency" || order.urgency === "high" ? "overdue" : "muted"}>
                      {order.urgency}
                    </Pill>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading title="Compliance" description="Statutory items still open" />
            {compliance.length === 0 ? (
              <p className="text-sm text-muted-foreground">All clear.</p>
            ) : (
              <ul className="space-y-3">
                {compliance.slice(0, 5).map((task) => (
                  <li key={task.id} className="flex items-start gap-3">
                    {task.status === "overdue" ? (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-overdue" />
                    ) : (
                      <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{task.label}</div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <span>{task.jurisdictionCode}</span>
                        {task.dueDate ? (
                          <span className="flex items-center gap-1">
                            <CalendarClock className="h-3 w-3" />
                            {formatDate(task.dueDate)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <Pill tone={task.status === "overdue" ? "overdue" : "due"}>
                      {task.status.replace("_", " ")}
                    </Pill>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading title="Jurisdictions" description="Rules applied automatically" />
            <div className="flex flex-wrap gap-2">
              {[...new Set(properties.map((p) => p.jurisdictionCode))].map((code) => (
                <Pill key={code} tone="info">
                  <Building2 className="h-3 w-3" />
                  {getJurisdiction(code)?.label ?? code}
                </Pill>
              ))}
            </div>
          </section>
        </div>
      </div>
    </AppShell>
  );
}
