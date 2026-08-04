import { Link, createFileRoute, useParams } from "@tanstack/react-router";
import { ArrowLeft, Building2, MapPin, Users } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { CurrencyStack, MoneyText, RentText } from "@/components/kit/Money";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill, TenancyStatusPill, UnitStatusPill } from "@/components/kit/Pill";
import { PhotoGallery } from "@/components/kit/PhotoGallery";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  getJurisdiction, getProperty, listOwnerships, listParties, listTenancies, listUnits,
} from "@/data";
import { formatDate, propertySummary } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app/properties/$propertyId")({
  head: () => ({
    meta: [
      { title: "Property | Rentroll" },
      {
        name: "description",
        content:
          "Units, tenancies, owners and jurisdiction rules for a single building in the portfolio.",
      },
      { property: "og:title", content: "Property | Rentroll" },
      {
        property: "og:description",
        content: "Units, tenancies, ownership splits and local rules for one building.",
      },
    ],
  }),
  component: PropertyDetail,
});

const PROPERTY_TYPE_LABEL: Record<string, string> = {
  apartment_block: "Apartment block",
  detached: "Detached house",
  terrace: "Terrace",
  duplex: "Duplex",
  condo: "Condominium",
  land: "Land",
};

function PropertyDetail() {
  const { propertyId } = useParams({ from: "/app/properties/$propertyId" });
  const { session } = useSession();
  const property = getProperty(session, propertyId);

  if (!property) {
    return (
      <AppShell title="Property">
        <EmptyState
          icon={<Building2 className="h-7 w-7" />}
          title="Not available"
          body="This property is outside your organisation or your property scope."
          action={
            <Button asChild variant="outline" size="sm">
              <Link to="/app/properties">Back to properties</Link>
            </Button>
          }
        />
      </AppShell>
    );
  }

  const units = listUnits(session, property.id);
  const tenancies = listTenancies(session, property.id);
  const parties = listParties(session);
  const ownerships = listOwnerships(session, property.id);
  const summary = propertySummary(property, units, tenancies);
  const juris = getJurisdiction(property.jurisdictionCode);
  const partyName = (partyId: string) => parties.find((p) => p.id === partyId)?.name ?? "-";
  const unitLabel = (unitId: string) => units.find((u) => u.id === unitId)?.label ?? "-";

  return (
    <AppShell
      title={property.name}
      subtitle={`${property.addressLine}, ${property.city} · ${juris?.label ?? property.jurisdictionCode}`}
      actions={
        <Button asChild variant="ghost" size="sm" className="gap-1.5">
          <Link to="/app/properties">
            <ArrowLeft className="h-4 w-4" /> All properties
          </Link>
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <PhotoGallery
            photos={[property.coverPhotoUrl, ...property.gallery]}
            alt={`${property.name}, ${property.city}`}
          />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatTile label="Occupancy" footnote={`${summary.occupancy.vacant} vacant · ${summary.occupancy.notice} on notice`}>
              <span className="tabular font-display font-semibold">
                {Math.round(summary.occupancy.rate * 100)}%
              </span>
            </StatTile>
            <StatTile label="Units" footnote={PROPERTY_TYPE_LABEL[property.propertyType] ?? property.propertyType}>
              <span className="tabular font-display font-semibold">{summary.occupancy.total}</span>
            </StatTile>
            <StatTile label="Rent roll / yr" footnote="Annualised, contracted">
              <CurrencyStack totals={summary.rentRoll} className="text-2xl" />
            </StatTile>
          </div>

          <Tabs defaultValue="units">
            <div className="-mx-1 overflow-x-auto px-1 pb-1">
<TabsList className="w-max justify-start">
              <TabsTrigger value="units">Units</TabsTrigger>
              <TabsTrigger value="tenancies">Tenancies</TabsTrigger>
              <TabsTrigger value="about">About</TabsTrigger>
            </TabsList>
</div>

            <TabsContent value="units" className="mt-4">
              {units.length === 0 ? (
                <EmptyState title="No units recorded" body="Add units to start letting this property." />
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {units.map((unit) => (
                    <article
                      key={unit.id}
                      className="overflow-hidden rounded-xl border border-border bg-card shadow-plate"
                    >
                      {unit.photos[0] ? (
                        <img
                          src={unit.photos[0]}
                          alt={`${unit.label} at ${property.name}`}
                          loading="lazy"
                          className="aspect-[16/9] w-full object-cover"
                        />
                      ) : null}
                      <div className="space-y-2 p-4">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="font-display text-sm font-semibold">{unit.label}</h3>
                          <UnitStatusPill status={unit.status} />
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {unit.bedrooms} bed · {unit.bathrooms} bath
                          {unit.sizeSqm ? ` · ${unit.sizeSqm} m²` : ""}
                        </p>
                        <RentText rent={unit.marketRent} cycle={unit.rentCycle} className="block text-sm font-semibold" />
                        {unit.amenities.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {unit.amenities.map((amenity) => (
                              <Pill key={amenity} tone="muted">
                                {amenity}
                              </Pill>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </TabsContent>

            <TabsContent value="tenancies" className="mt-4">
              {tenancies.length === 0 ? (
                <EmptyState title="No tenancies yet" body="Tenancies created for this property appear here." />
              ) : (
                <div className="overflow-hidden rounded-xl border border-border bg-card">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Unit</TableHead>
                        <TableHead>Tenant</TableHead>
                        <TableHead>Rent</TableHead>
                        <TableHead>Term ends</TableHead>
                        <TableHead className="text-right">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {tenancies.map((tenancy) => (
                        <TableRow key={tenancy.id}>
                          <TableCell className="font-medium">{unitLabel(tenancy.unitId)}</TableCell>
                          <TableCell>{partyName(tenancy.partyId)}</TableCell>
                          <TableCell>
                            <RentText rent={tenancy.rent} cycle={tenancy.rentCycle} />
                          </TableCell>
                          <TableCell className="tabular">
                            {formatDate(tenancy.endDate, juris?.dateFormat)}
                          </TableCell>
                          <TableCell className="text-right">
                            <TenancyStatusPill status={tenancy.status} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </TabsContent>

            <TabsContent value="about" className="mt-4 space-y-4">
              <div className="rounded-xl border border-border bg-card p-5">
                <p className="text-sm leading-relaxed text-foreground/90">{property.description}</p>
                <dl className="mt-4 grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">Type</dt>
                    <dd>{PROPERTY_TYPE_LABEL[property.propertyType] ?? property.propertyType}</dd>
                  </div>
                  {property.yearBuilt ? (
                    <div>
                      <dt className="text-xs text-muted-foreground">Year built</dt>
                      <dd className="tabular">{property.yearBuilt}</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt className="text-xs text-muted-foreground">Application fee</dt>
                    <dd>
                      {property.applicationFeeMode === "none" ? (
                        "None"
                      ) : (
                        <MoneyText value={property.applicationFee} />
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Public application link</dt>
                    <dd className="truncate font-mono text-xs">/apply/{property.applicationSlug}</dd>
                  </div>
                </dl>
              </div>
            </TabsContent>
          </Tabs>
        </div>

        <aside className="space-y-5">
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading title="Owners" description="Ownership shares on record" />
            {ownerships.length === 0 ? (
              <p className="text-sm text-muted-foreground">No ownership recorded.</p>
            ) : (
              <ul className="space-y-3">
                {ownerships.map((ownership) => (
                  <li key={ownership.id} className="flex items-center justify-between gap-3 text-sm">
                    <span className="flex items-center gap-2">
                      <Users className="h-3.5 w-3.5 text-muted-foreground" />
                      {partyName(ownership.partyId)}
                    </span>
                    <span className="tabular font-medium">{ownership.sharePercent}%</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {juris ? (
            <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <SectionHeading title="Local rules" description={juris.label} />
              <dl className="space-y-2.5 text-sm">
                <Row label="Currency" value={juris.currency} />
                <Row label="Default rent cycle" value={juris.defaultRentCycle} />
                <Row label="Notice period" value={`${juris.noticePeriodDays} days`} />
                {juris.depositCapMonths !== undefined ? (
                  <Row label="Deposit cap" value={`${juris.depositCapMonths} months' rent`} />
                ) : null}
                {juris.advanceRentCapMonths !== undefined ? (
                  <Row label="Advance rent cap" value={`${juris.advanceRentCapMonths} months`} />
                ) : null}
                <Row
                  label="Tenancy registration"
                  value={juris.tenancyRegistrationEnabled ? "Required" : "Not applicable"}
                />
                <Row
                  label="Tenant screening"
                  value={juris.screeningEnabled ? "Available" : "Not applicable"}
                />
              </dl>
            </section>
          ) : null}

          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading title="Location" />
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {property.addressLine}
                <br />
                {property.city}, {property.region}
              </span>
            </p>
          </section>
        </aside>
      </div>
    </AppShell>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium capitalize">{value}</dd>
    </div>
  );
}
