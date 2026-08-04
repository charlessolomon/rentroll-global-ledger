import { createFileRoute } from "@tanstack/react-router";
import { Building2, Download, FileText, PieChart, Send, Wallet } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { CurrencyStack } from "@/components/kit/Money";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  getJurisdiction, getPartyForSession, listCharges, listOwnerships, listPayments,
  listProperties, listTenancies, listUnits,
} from "@/data";
import { balanceOf, receivedTotal } from "@/lib/ledger";
import { formatAmount } from "@/lib/money";
import { formatDate, occupancy, propertySummary, rentRoll } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app/owner")({
  head: () => ({
    meta: [
      { title: "My properties | Rentroll" },
      {
        name: "description",
        content:
          "The owner view: your share of each building, occupancy, annual rent roll, money collected and owner statements.",
      },
      { property: "og:title", content: "My properties | Rentroll" },
      {
        property: "og:description",
        content: "Your ownership shares, rent roll, collections and statements across borders.",
      },
    ],
  }),
  component: OwnerPortal,
});

function OwnerPortal() {
  const { session } = useSession();
  const party = getPartyForSession(session);
  const properties = listProperties(session);
  const ownerships = listOwnerships(session).filter((o) => o.partyId === party?.id);
  const units = listUnits(session);
  const tenancies = listTenancies(session);
  const charges = listCharges(session);
  const payments = listPayments(session);

  const owned = properties.filter((p) => ownerships.some((o) => o.propertyId === p.id));

  if (!party || owned.length === 0) {
    return (
      <AppShell title="My properties" subtitle="Nothing linked to you yet">
        <EmptyState
          icon={<Building2 className="h-6 w-6" />}
          title="No ownership is linked to this sign in"
          body="Once your manager records your share of a building, its rent roll and statements will appear here."
        />
      </AppShell>
    );
  }

  const roll = rentRoll(tenancies);
  const collected = receivedTotal(payments);
  const owing = balanceOf(charges);
  const overall = occupancy(units);

  return (
    <AppShell
      title={`Your portfolio, ${party.name.split(" ")[0]}`}
      subtitle="Shares, occupancy and money collected on the buildings you own"
      actions={
        <>
          <Button size="sm" variant="outline">
            <Download className="mr-1.5 h-4 w-4" /> Download statement
          </Button>
          <Button size="sm">
            <Send className="mr-1.5 h-4 w-4" /> Message the manager
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label="Buildings owned" footnote={`${units.length} units in total`}>
          {owned.length}
        </StatTile>
        <StatTile label="Occupancy" footnote={`${overall.occupied} occupied, ${overall.vacant} vacant`}>
          {Math.round(overall.rate * 100)}%
        </StatTile>
        <StatTile label="Annual rent roll" footnote="Contracted, annualised">
          <CurrencyStack totals={roll} />
        </StatTile>
        <StatTile label="Collected to date" footnote="Payments recorded against your buildings">
          <CurrencyStack totals={collected} tone="paid" />
        </StatTile>
      </div>

      <div className="mt-6">
        <SectionHeading
          title="Your buildings"
          description="Your share is applied to the rent roll of each building, in the currency it is billed in"
        />
        <div className="grid gap-4 md:grid-cols-2">
          {owned.map((property) => {
            const share = ownerships.find((o) => o.propertyId === property.id);
            const summary = propertySummary(property, units, tenancies);
            const jurisdiction = getJurisdiction(property.jurisdictionCode);
            const yourShare = summary.rentRoll.map((total) => ({
              currency: total.currency,
              amount: Math.round((total.amount * (share?.sharePercent ?? 0)) / 100),
            }));
            return (
              <div key={property.id} className="overflow-hidden rounded-xl border border-border bg-card shadow-plate">
                <img
                  src={property.coverPhotoUrl}
                  alt={`${property.name} exterior`}
                  loading="lazy"
                  className="h-36 w-full object-cover"
                />
                <div className="p-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-base font-semibold">{property.name}</h3>
                    <Pill tone="info">{share?.sharePercent ?? 0}% share</Pill>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {property.city}, {property.region} · {jurisdiction?.label ?? property.jurisdictionCode}
                  </p>
                  <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 text-sm">
                    <div>
                      <dt className="text-[0.68rem] uppercase tracking-[0.12em] text-muted-foreground">Units</dt>
                      <dd className="mt-1 font-medium">
                        {summary.occupancy.occupied}/{summary.occupancy.total}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[0.68rem] uppercase tracking-[0.12em] text-muted-foreground">Rent roll</dt>
                      <dd className="mt-1">
                        <CurrencyStack totals={summary.rentRoll} />
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[0.68rem] uppercase tracking-[0.12em] text-muted-foreground">Your share</dt>
                      <dd className="mt-1">
                        <CurrencyStack totals={yourShare} tone="paid" />
                      </dd>
                    </div>
                  </dl>
                  <p className="mt-3 text-xs text-muted-foreground">
                    Owned since {share ? formatDate(share.from, jurisdiction?.dateFormat) : "-"}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div>
          <SectionHeading title="Tenancies in your buildings" description="Who is in place and until when" />
          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-plate">
            {tenancies.length === 0 ? (
              <EmptyState icon={<FileText className="h-6 w-6" />} title="No tenancies yet" className="border-0" />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Unit</TableHead>
                    <TableHead>Starts</TableHead>
                    <TableHead>Ends</TableHead>
                    <TableHead>Rent</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tenancies.map((tenancy) => {
                    const unit = units.find((u) => u.id === tenancy.unitId);
                    const property = owned.find((p) => p.id === tenancy.propertyId);
                    const format = property ? getJurisdiction(property.jurisdictionCode)?.dateFormat : undefined;
                    return (
                      <TableRow key={tenancy.id}>
                        <TableCell className="font-medium">
                          {unit?.label ?? "Unit"}
                          <div className="text-xs text-muted-foreground">{property?.name}</div>
                        </TableCell>
                        <TableCell className="text-sm">{formatDate(tenancy.startDate, format)}</TableCell>
                        <TableCell className="text-sm">{formatDate(tenancy.endDate, format)}</TableCell>
                        <TableCell className="tabular text-sm">
                          {formatAmount(tenancy.rent.amount, tenancy.rent.currency)}
                        </TableCell>
                        <TableCell>
                          <Pill tone={tenancy.status === "active" ? "paid" : "due"}>
                            {tenancy.status.replace("_", " ")}
                          </Pill>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        </div>

        <aside className="space-y-4">
          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
              <Wallet className="h-4 w-4" /> Money position
            </h3>
            <dl className="mt-3 space-y-3 text-sm">
              <div>
                <dt className="text-muted-foreground">Collected</dt>
                <dd className="mt-1">
                  <CurrencyStack totals={collected} tone="paid" />
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Still owing from tenants</dt>
                <dd className="mt-1">
                  <CurrencyStack totals={owing} tone="overdue" emptyLabel="Nothing owing" />
                </dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">
              Naira and dollar figures are kept apart unless you pick a display currency in the top bar.
            </p>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
              <PieChart className="h-4 w-4" /> Statements
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Monthly owner statements list rent received, management fees and repairs charged to you.
            </p>
            <div className="mt-3 grid gap-2">
              <Button size="sm" variant="outline">
                July 2026 statement
              </Button>
              <Button size="sm" variant="outline">
                June 2026 statement
              </Button>
            </div>
          </div>
        </aside>
      </div>
    </AppShell>
  );
}
