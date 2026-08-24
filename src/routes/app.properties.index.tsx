import { Link, createFileRoute } from "@tanstack/react-router";
import { Building2, MapPin, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { CurrencyStack } from "@/components/kit/Money";
import { EmptyState } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CardGridSkeleton, QueryState } from "@/components/kit/QueryState";
import { useJurisdictions, useProperties } from "@/lib/queries";
import { useCan } from "@/lib/session-context";
import { PropertyDialog } from "@/components/portfolio/PropertyDialog";

export const Route = createFileRoute("/app/properties/")({
  head: () => ({
    meta: [
      { title: "Properties | Rentroll" },
      {
        name: "description",
        content:
          "Every building in the portfolio with occupancy, annualised rent roll and jurisdiction, across Nigeria and the United States.",
      },
      { property: "og:title", content: "Properties | Rentroll" },
      {
        property: "og:description",
        content: "Occupancy and rent roll for each building, Lagos to Houston.",
      },
    ],
  }),
  component: PropertiesPage,
});

function PropertiesPage() {
  const [query, setQuery] = useState("");
  const [jurisdiction, setJurisdiction] = useState("all");
  const [adding, setAdding] = useState(false);

  const canCreate = useCan("property.create");
  const { data, isLoading, error, refetch } = useProperties();
  const { data: reference } = useJurisdictions();

  // No client-side organisation or scope filtering. RLS already returned only
  // the rows this person may see, so what arrives IS their scope — the search
  // and jurisdiction controls below are presentation, not access control.
  const properties = data?.properties ?? [];

  const jurisdictionLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const j of reference?.jurisdictions ?? []) {
      map.set(j["code"] as string, j["label"] as string);
    }
    return map;
  }, [reference]);

  const jurisdictionCodes = useMemo(
    () => [...new Set(properties.map((p) => p.jurisdictionCode))],
    [properties],
  );

  const filtered = properties.filter((property) => {
    const matchesQuery =
      query.trim() === "" ||
      `${property.name} ${property.city} ${property.addressLine}`
        .toLowerCase()
        .includes(query.trim().toLowerCase());
    const matchesJurisdiction =
      jurisdiction === "all" || property.jurisdictionCode === jurisdiction;
    return matchesQuery && matchesJurisdiction;
  });

  return (
    <AppShell
      title="Properties"
      subtitle={isLoading ? "Loading…" : `${properties.length} in your scope`}
      actions={
        canCreate ? (
          // Was inert. This is the front door to the whole product — without it
          // a new customer cannot enter their first building.
          <Button size="sm" className="gap-1.5" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> Add property
          </Button>
        ) : null
      }
    >
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[16rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name, city or street"
            className="pl-9"
            aria-label="Search properties"
          />
        </div>
        <Select value={jurisdiction} onValueChange={setJurisdiction}>
          <SelectTrigger className="w-[13rem]" aria-label="Filter by jurisdiction">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All jurisdictions</SelectItem>
            {jurisdictionCodes.map((code) => (
              <SelectItem key={code} value={code}>
                {jurisdictionLabels.get(code) ?? code}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<CardGridSkeleton cards={6} />}
        isEmpty={filtered.length === 0}
        empty={
          <EmptyState
            icon={<Building2 className="h-7 w-7" />}
            title={properties.length === 0 ? "No properties yet" : "No properties match"}
            // An empty list means two different things, and telling an admin
            // setting up their agency that their "access is scoped" sends them
            // to an administrator who is themselves.
            body={
              properties.length > 0
                ? "Try a different search term or clear the jurisdiction filter."
                : canCreate
                  ? "Add your first building to start letting. You can add its units straight afterwards."
                  : "Your access is scoped to specific properties, and none are assigned to you yet."
            }
            action={
              properties.length === 0 && canCreate ? (
                <Button onClick={() => setAdding(true)}>
                  <Plus className="mr-1.5 h-4 w-4" /> Add a property
                </Button>
              ) : null
            }
          />
        }
      >
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((property) => {
            const occupancyRate =
              property.unitCount === 0 ? 0 : property.occupiedCount / property.unitCount;
            return (
              <Link
                key={property.id}
                to="/app/properties/$propertyId"
                params={{ propertyId: property.id }}
                className="focus-ringed group overflow-hidden rounded-xl border border-border bg-card shadow-plate transition-shadow hover:shadow-lift"
              >
                <div className="relative">
                  {/* A property without a cover photo is a normal early state,
                      not a broken image. Photography is the content here, so
                      the placeholder still occupies the same frame. */}
                  {property.coverPhotoUrl ? (
                    <img
                      src={property.coverPhotoUrl}
                      alt={`${property.name}, ${property.city}`}
                      loading="lazy"
                      className="aspect-[16/9] w-full object-cover"
                    />
                  ) : (
                    <div className="flex aspect-[16/9] w-full items-center justify-center bg-muted">
                      <Building2 className="h-8 w-8 text-muted-foreground" aria-hidden />
                    </div>
                  )}
                  <div className="absolute left-3 top-3">
                    <Pill tone="info">
                      {jurisdictionLabels.get(property.jurisdictionCode) ??
                        property.jurisdictionCode}
                    </Pill>
                  </div>
                </div>
                <div className="space-y-3 p-4">
                  <div>
                    <h2 className="font-display text-base font-semibold leading-tight">
                      {property.name}
                    </h2>
                    <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                      <MapPin className="h-3 w-3" />
                      {property.addressLine}, {property.city}
                    </p>
                  </div>

                  <div className="flex items-end justify-between gap-3 border-t border-border pt-3">
                    <div>
                      <div className="text-[0.66rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                        Occupancy
                      </div>
                      <div className="tabular mt-1 font-display text-lg font-semibold">
                        {property.occupiedCount}/{property.unitCount}
                        <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                          {Math.round(occupancyRate * 100)}%
                        </span>
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[0.66rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                        Rent roll / yr
                      </div>
                      <CurrencyStack
                        totals={property.rentRoll.map((r) => ({
                          currency: r.currency,
                          amount: Number(r.amount),
                        }))}
                        className="mt-1 items-end text-lg"
                      />
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      </QueryState>

      {adding ? <PropertyDialog open={adding} onOpenChange={setAdding} /> : null}
    </AppShell>
  );
}
