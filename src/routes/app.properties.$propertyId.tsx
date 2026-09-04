import { Link, createFileRoute, useParams } from "@tanstack/react-router";
import { useState } from "react";
import {
  ArrowLeft,
  Building2,
  FileWarning,
  MapPin,
  Megaphone,
  Pencil,
  Plus,
  Users,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { CurrencyStack, MoneyText, RentText } from "@/components/kit/Money";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill, TenancyStatusPill, UnitStatusPill } from "@/components/kit/Pill";
import { PhotoGallery } from "@/components/kit/PhotoGallery";
import { QueryState } from "@/components/kit/QueryState";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useJurisdiction, useListingDescription, useProperty, useTenancies } from "@/lib/queries";
import { AiDraft } from "@/components/ai/AiDraft";
import { RecordThreads } from "@/components/messages/RecordThreads";
import { PropertyDialog, type PropertyDraft } from "@/components/portfolio/PropertyDialog";
import { UnitDialog, type UnitDraft } from "@/components/portfolio/UnitDialog";
import { OwnersPanel } from "@/components/portfolio/OwnersPanel";
import { ApplicationLink } from "@/components/portfolio/ApplicationLink";
import { ScreeningCriteriaPanel } from "@/components/compliance/ScreeningCriteriaPanel";
import type { PropertyType, UnitStatus } from "@/lib/queries";
import type { RentCycle } from "@/types";
import { useCan } from "@/lib/session-context";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDate } from "@/lib/portfolio";
import { toMoney } from "@/lib/money";
import type { Tenancy, Unit } from "@/types";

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

const DOCUMENT_TYPE_LABEL: Record<string, string> = {
  certificate_of_occupancy: "Certificate of Occupancy",
  governors_consent: "Governor's Consent",
  broker_licence: "Broker licence",
  deed: "Deed",
  survey_plan: "Survey plan",
};

function PropertyDetail() {
  const { propertyId } = useParams({ from: "/app/properties/$propertyId" });
  const canUseAi = useCan("ai.use");
  const canEditUnits = useCan("unit.edit");
  const canEditProperty = useCan("property.edit");

  const [listingUnit, setListingUnit] = useState<{ id: string; label: string } | null>(null);
  const [addingUnit, setAddingUnit] = useState(false);
  const [editingUnit, setEditingUnit] = useState<UnitDraft | null>(null);
  const [editingProperty, setEditingProperty] = useState(false);

  const { data, isLoading, error, refetch } = useProperty(propertyId);
  // Tenancies live behind their own endpoint rather than being nested in the
  // property payload, so that a scoped agent's tenancy list is filtered by the
  // same RLS pass everywhere instead of a second, hand-written rule here.
  const { data: tenancyData, isLoading: tenanciesLoading } = useTenancies(propertyId);
  const { jurisdiction } = useJurisdiction(data?.property.jurisdictionCode);

  const property = data?.property;
  const units = data?.units ?? [];
  const owners = data?.owners ?? [];
  const documents = data?.documents ?? [];
  const gallery = data?.gallery ?? [];
  const tenancies = tenancyData?.tenancies ?? [];

  const occupied = units.filter((u) => u.status === "occupied").length;
  const vacant = units.filter((u) => u.status === "vacant").length;
  const notice = units.filter((u) => u.status === "notice").length;
  const occupancyRate = units.length === 0 ? 0 : occupied / units.length;

  return (
    <AppShell
      title={property?.name ?? "Property"}
      subtitle={
        property
          ? `${property.addressLine}, ${property.city} · ${jurisdiction?.label ?? property.jurisdictionCode}`
          : undefined
      }
      actions={
        <>
          <Button asChild variant="ghost" size="sm" className="gap-1.5">
            <Link to="/app/properties">
              <ArrowLeft className="h-4 w-4" /> All properties
            </Link>
          </Button>
          {property && canEditProperty ? (
            <Button variant="outline" size="sm" onClick={() => setEditingProperty(true)}>
              <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Edit
            </Button>
          ) : null}
        </>
      }
    >
      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<DetailSkeleton />}
      >
        {property ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <div className="space-y-6">
              {/* The cover leads the gallery. A property with neither is a
                  normal early state, so the frame is still held rather than
                  collapsing the layout. */}
              {property.coverPhotoUrl || gallery.length > 0 ? (
                <PhotoGallery
                  photos={[
                    ...(property.coverPhotoUrl ? [property.coverPhotoUrl] : []),
                    ...gallery.map((image) => image.url),
                  ]}
                  alt={`${property.name}, ${property.city}`}
                />
              ) : (
                <div className="flex aspect-[16/9] w-full items-center justify-center rounded-xl border border-border bg-muted">
                  <Building2 className="h-8 w-8 text-muted-foreground" aria-hidden />
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <StatTile label="Occupancy" footnote={`${vacant} vacant · ${notice} on notice`}>
                  <span className="tabular font-display font-semibold">
                    {Math.round(occupancyRate * 100)}%
                  </span>
                </StatTile>
                <StatTile
                  label="Units"
                  footnote={PROPERTY_TYPE_LABEL[property.propertyType] ?? property.propertyType}
                >
                  <span className="tabular font-display font-semibold">{units.length}</span>
                </StatTile>
                <StatTile label="Rent roll / yr" footnote="Annualised, contracted">
                  <CurrencyStack
                    totals={property.rentRoll.map((r) => ({
                      currency: r.currency,
                      amount: Number(r.amount),
                    }))}
                    className="text-2xl"
                  />
                </StatTile>
              </div>

              <Tabs defaultValue="units">
                <div className="-mx-1 overflow-x-auto px-1 pb-1">
                  <TabsList className="w-max justify-start">
                    <TabsTrigger value="units">Units</TabsTrigger>
                    <TabsTrigger value="tenancies">Tenancies</TabsTrigger>
                    <TabsTrigger value="documents">Documents</TabsTrigger>
                    <TabsTrigger value="about">About</TabsTrigger>
                  </TabsList>
                </div>

                <TabsContent value="units" className="mt-4">
                  {canEditUnits ? (
                    <div className="mb-4 flex justify-end">
                      <Button size="sm" variant="outline" onClick={() => setAddingUnit(true)}>
                        <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Add a unit
                      </Button>
                    </div>
                  ) : null}

                  {units.length === 0 ? (
                    <EmptyState
                      title="No units recorded"
                      body="Add units to start letting this property. A property with no units cannot take an application or a tenancy."
                      action={
                        canEditUnits ? (
                          <Button onClick={() => setAddingUnit(true)}>
                            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Add a unit
                          </Button>
                        ) : null
                      }
                    />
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
                              <UnitStatusPill status={unit.status as Unit["status"]} />
                            </div>
                            <p className="text-xs text-muted-foreground">
                              {unit.bedrooms} bed · {unit.bathrooms} bath
                              {unit.sizeSqm ? ` · ${Number(unit.sizeSqm)} m²` : ""}
                            </p>
                            {toMoney(unit.marketRent) ? (
                              <RentText
                                rent={toMoney(unit.marketRent)!}
                                cycle={unit.rentCycle}
                                className="block text-sm font-semibold"
                              />
                            ) : null}
                            {unit.tenantName ? (
                              <p className="text-xs text-muted-foreground">
                                Let to{" "}
                                <span className="font-medium text-foreground">
                                  {unit.tenantName}
                                </span>
                              </p>
                            ) : null}
                            {unit.amenities.length > 0 ? (
                              <div className="flex flex-wrap gap-1.5 pt-1">
                                {unit.amenities.map((amenity) => (
                                  <Pill key={amenity} tone="muted">
                                    {amenity}
                                  </Pill>
                                ))}
                              </div>
                            ) : null}

                            {/* A listing description written only from this
                                unit's recorded facts. A listing that oversells
                                is how an agency ends up with an applicant who
                                withdraws at the viewing. */}
                            <div className="mt-1 flex gap-2">
                              {canEditUnits ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="flex-1"
                                  onClick={() =>
                                    setEditingUnit({
                                      id: unit.id,
                                      label: unit.label,
                                      bedrooms: String(unit.bedrooms),
                                      bathrooms: String(unit.bathrooms),
                                      sizeSqm: unit.sizeSqm ? String(unit.sizeSqm) : "",
                                      marketRentAmount: unit.marketRent?.amount ?? "",
                                      marketRentCurrency: (unit.marketRent?.currency ?? "NGN") as
                                        "NGN" | "USD",
                                      rentCycle: unit.rentCycle as RentCycle,
                                      amenities: unit.amenities,
                                      status: unit.status as UnitStatus,
                                    })
                                  }
                                >
                                  <Pencil className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                                  Edit
                                </Button>
                              ) : null}

                              {canUseAi ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="flex-1"
                                  onClick={() => setListingUnit({ id: unit.id, label: unit.label })}
                                >
                                  <Megaphone className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                                  Listing
                                </Button>
                              ) : null}
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="tenancies" className="mt-4">
                  {tenanciesLoading ? (
                    <Skeleton className="h-40 w-full rounded-xl" />
                  ) : tenancies.length === 0 ? (
                    <EmptyState
                      title="No tenancies yet"
                      body="Tenancies created for this property appear here."
                    />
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
                              <TableCell className="font-medium">
                                <Link
                                  to="/app/tenancies/$tenancyId"
                                  params={{ tenancyId: tenancy.id }}
                                  className="focus-ringed hover:underline"
                                >
                                  {tenancy.unitLabel}
                                </Link>
                              </TableCell>
                              <TableCell>{tenancy.tenantName}</TableCell>
                              <TableCell>
                                {toMoney(tenancy.rent) ? (
                                  <RentText
                                    rent={toMoney(tenancy.rent)!}
                                    cycle={tenancy.rentCycle}
                                  />
                                ) : (
                                  "-"
                                )}
                              </TableCell>
                              <TableCell className="tabular">
                                {formatDate(tenancy.endDate, jurisdiction?.dateFormat)}
                              </TableCell>
                              <TableCell className="text-right">
                                <TenancyStatusPill status={tenancy.status as Tenancy["status"]} />
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="documents" className="mt-4">
                  {documents.length === 0 ? (
                    <EmptyState
                      title="No documents on file"
                      body="Certificates of Occupancy, Governor's Consent and licences appear here with their expiry."
                    />
                  ) : (
                    <div className="overflow-hidden rounded-xl border border-border bg-card">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Document</TableHead>
                            <TableHead>Reference</TableHead>
                            <TableHead>Expires</TableHead>
                            <TableHead className="text-right">Status</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {documents.map((document) => (
                            <TableRow key={document.id}>
                              <TableCell className="font-medium">
                                {document.title}
                                <span className="block text-xs text-muted-foreground">
                                  {DOCUMENT_TYPE_LABEL[document.documentType] ??
                                    document.documentType}
                                </span>
                              </TableCell>
                              <TableCell className="font-mono text-xs">
                                {document.reference ?? "-"}
                              </TableCell>
                              <TableCell className="tabular">
                                {document.expiresOn
                                  ? formatDate(document.expiresOn, jurisdiction?.dateFormat)
                                  : "-"}
                              </TableCell>
                              <TableCell className="text-right">
                                <ExpiryPill days={document.daysUntilExpiry} />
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
                    <p className="text-sm leading-relaxed text-foreground/90">
                      {property.description}
                    </p>
                    <dl className="mt-4 grid grid-cols-2 gap-4 text-sm">
                      <div>
                        <dt className="text-xs text-muted-foreground">Type</dt>
                        <dd>
                          {PROPERTY_TYPE_LABEL[property.propertyType] ?? property.propertyType}
                        </dd>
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
                            <MoneyText value={toMoney(property.applicationFee)} />
                          )}
                        </dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="mb-1.5 text-xs text-muted-foreground">
                          Public application link
                        </dt>
                        <dd>
                          <ApplicationLink
                            slug={property.applicationSlug}
                            open={property.applicationsOpen !== false}
                          />
                        </dd>
                      </div>
                    </dl>
                  </div>
                </TabsContent>
              </Tabs>
            </div>

            <aside className="space-y-5">
              <OwnersPanel propertyId={propertyId} owners={owners} />

              {/* US jurisdictions only — returns null elsewhere, so a Lagos
                  property never shows a screening standard it has no regime for. */}
              <ScreeningCriteriaPanel
                propertyId={propertyId}
                propertyName={property.name}
                jurisdictionCode={property.jurisdictionCode}
              />

              {jurisdiction ? (
                <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                  <SectionHeading title="Local rules" description={jurisdiction.label} />
                  <dl className="space-y-2.5 text-sm">
                    <Row label="Currency" value={jurisdiction.currency} />
                    <Row label="Default rent cycle" value={jurisdiction.defaultRentCycle} />
                    {jurisdiction.rule ? (
                      <>
                        <Row
                          label="Notice period"
                          value={`${jurisdiction.rule.noticePeriodDays} days`}
                        />
                        {jurisdiction.rule.depositCapMonths ? (
                          <Row
                            label="Deposit cap"
                            value={`${Number(jurisdiction.rule.depositCapMonths)} months' rent`}
                          />
                        ) : null}
                        {jurisdiction.rule.advanceRentCapMonths ? (
                          <Row
                            label="Advance rent cap"
                            value={`${Number(jurisdiction.rule.advanceRentCapMonths)} months`}
                          />
                        ) : null}
                        <Row
                          label="Tenancy registration"
                          value={
                            jurisdiction.rule.tenancyRegistrationEnabled
                              ? "Required"
                              : "Not applicable"
                          }
                        />
                        <Row
                          label="Tenant screening"
                          value={
                            jurisdiction.rule.screeningEnabled ? "Available" : "Not applicable"
                          }
                        />
                      </>
                    ) : (
                      // Rules are rows with an effective_from date. If none is
                      // in force, say so rather than showing a default that no
                      // one wrote down.
                      <p className="text-xs text-muted-foreground">
                        No rule set is in force for this jurisdiction on today's date.
                      </p>
                    )}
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
              {/* OWNER UPDATES. The co-owners on this property are added to
                  the thread automatically, which is what makes a monthly note
                  to an absent landlord a two-minute job rather than four
                  separate emails. */}
              <RecordThreads
                kind="owner"
                subjectId={propertyId}
                defaultSubject={`${property.name} — owner update`}
                title="Owner updates"
                description="Everyone with a current share is added for you."
              />
            </aside>
          </div>
        ) : null}
      </QueryState>

      {listingUnit ? (
        <ListingDialog unit={listingUnit} onClose={() => setListingUnit(null)} />
      ) : null}

      {addingUnit && property ? (
        <UnitDialog
          open
          onOpenChange={setAddingUnit}
          propertyId={propertyId}
          // A Lagos property's units default to naira and annual rent; a US one
          // to dollars and monthly. Both remain changeable on the form.
          defaultCurrency={property.jurisdictionCode.startsWith("NG") ? "NGN" : "USD"}
        />
      ) : null}

      {editingUnit && property ? (
        <UnitDialog
          open
          onOpenChange={(next) => (next ? undefined : setEditingUnit(null))}
          propertyId={propertyId}
          defaultCurrency={property.jurisdictionCode.startsWith("NG") ? "NGN" : "USD"}
          existing={editingUnit}
        />
      ) : null}

      {editingProperty && property ? (
        <PropertyDialog
          open
          onOpenChange={setEditingProperty}
          existing={
            {
              id: property.id,
              name: property.name,
              addressLine: property.addressLine,
              city: property.city,
              region: property.region,
              jurisdictionCode: property.jurisdictionCode,
              propertyType: property.propertyType as PropertyType,
              description: property.description,
              yearBuilt: property.yearBuilt ? String(property.yearBuilt) : "",
              applicationFeeMode: property.applicationFeeMode,
              applicationFeeAmount: property.applicationFee?.amount ?? "",
              applicationFeeCurrency: (property.applicationFee?.currency ?? "NGN") as "NGN" | "USD",
              applicationsOpen: true,
            } satisfies PropertyDraft
          }
        />
      ) : null}
    </AppShell>
  );
}

/**
 * The listing description.
 *
 * Composed only from what the unit record actually says — bedrooms, size,
 * amenities, rent with its cycle, how many photographs are on file. Where a
 * fact is absent the sentence that would have used it is omitted rather than
 * guessed at, and a unit with no photographs is told so, because a listing
 * without photographs is largely ignored.
 */
function ListingDialog({
  unit,
  onClose,
}: {
  unit: { id: string; label: string };
  onClose: () => void;
}) {
  const listing = useListingDescription();

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Listing for {unit.label}</DialogTitle>
          <DialogDescription>
            Written from this unit's own facts. Check it against the property before publishing.
          </DialogDescription>
        </DialogHeader>

        <AiDraft
          title="Listing description"
          generateLabel="Write a listing"
          output={listing.data?.output}
          isPending={listing.isPending}
          error={listing.error}
          onGenerate={() => listing.mutate({ unitId: unit.id })}
          rows={8}
          className="border-0 p-0 shadow-none"
        />
      </DialogContent>
    </Dialog>
  );
}

/** Documents expire, and an expired Certificate of Occupancy is a real problem
 *  rather than a row in a list. The thresholds match the 60/30-day warnings the
 *  spec asks for on licences. */
function ExpiryPill({ days }: { days: number | null }) {
  if (days === null) return <Pill tone="muted">No expiry</Pill>;
  if (days < 0) {
    return (
      <Pill tone="overdue">
        <FileWarning className="h-3 w-3" /> Expired
      </Pill>
    );
  }
  if (days <= 30) return <Pill tone="overdue">{days} days left</Pill>;
  if (days <= 60) return <Pill tone="due">{days} days left</Pill>;
  return <Pill tone="paid">Valid</Pill>;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium capitalize">{value}</dd>
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div
      className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">Loading property…</span>
      <div className="space-y-6">
        <Skeleton className="aspect-[16/9] w-full rounded-xl" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
      <div className="space-y-5">
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    </div>
  );
}
