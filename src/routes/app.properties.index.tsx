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
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { getJurisdiction, listProperties, listTenancies, listUnits } from "@/data";
import { can } from "@/lib/permissions";
import { propertySummary } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app/properties/")({
  head: () => ({
    meta: [
      { title: "Properties — Rentroll" },
      {
        name: "description",
        content:
          "Every building in the portfolio with occupancy, annualised rent roll and jurisdiction, across Nigeria and the United States.",
      },
      { property: "og:title", content: "Properties — Rentroll" },
      {
        property: "og:description",
        content: "Occupancy and rent roll for each building, Lagos to Houston.",
      },
    ],
  }),
  component: PropertiesPage,
});

function PropertiesPage() {
  const { session } = useSession();
  const [query, setQuery] = useState("");
  const [jurisdiction, setJurisdiction] = useState("all");

  const properties = listProperties(session);
  const units = listUnits(session);
  const tenancies = listTenancies(session);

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
      subtitle={`${properties.length} in your scope`}
      actions={
        can(session, "property.create") ? (
          <Button size="sm" className="gap-1.5">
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
                {getJurisdiction(code)?.label ?? code}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<Building2 className="h-7 w-7" />}
          title="No properties match"
          body={
            properties.length === 0
              ? "Your access is scoped to specific properties, and none are assigned to you yet."
              : "Try a different search term or clear the jurisdiction filter."
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((property) => {
            const summary = propertySummary(property, units, tenancies);
            const juris = getJurisdiction(property.jurisdictionCode);
            return (
              <Link
                key={property.id}
                to="/app/properties/$propertyId"
                params={{ propertyId: property.id }}
                className="focus-ringed group overflow-hidden rounded-xl border border-border bg-card shadow-plate transition-shadow hover:shadow-lift"
              >
                <div className="relative">
                  <img
                    src={property.coverPhotoUrl}
                    alt={`${property.name}, ${property.city}`}
                    loading="lazy"
                    className="aspect-[16/9] w-full object-cover"
                  />
                  <div className="absolute left-3 top-3">
                    <Pill tone="info">{juris?.label ?? property.jurisdictionCode}</Pill>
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
                        {summary.occupancy.occupied}/{summary.occupancy.total}
                        <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                          {Math.round(summary.occupancy.rate * 100)}%
                        </span>
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[0.66rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                        Rent roll / yr
                      </div>
                      <CurrencyStack totals={summary.rentRoll} className="mt-1 items-end text-lg" />
                    </div>
                  </div>
                </div>
              </Link>
            );
          })}
        </div>
      )}
    </AppShell>
  );
}
