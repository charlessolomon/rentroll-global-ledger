import { Link, createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Mail, Phone, Search, Users } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, StatTile } from "@/components/kit/Layout";
import { MoneyText } from "@/components/kit/Money";
import { Pill } from "@/components/kit/Pill";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { listOwnerships, listParties, listProperties, listTenancies, listUnits } from "@/data";
import { useSession } from "@/lib/session-context";
import type { Party } from "@/types";

export const Route = createFileRoute("/app/people")({
  head: () => ({
    meta: [
      { title: "People | Rentroll" },
      {
        name: "description",
        content:
          "Everyone attached to the portfolio: tenants, owners, applicants and prospects, with what they rent or own across Nigeria and the USA.",
      },
      { property: "og:title", content: "People | Rentroll" },
      {
        property: "og:description",
        content: "Tenants, owners and applicants with their tenancies, holdings and contact details.",
      },
    ],
  }),
  component: PeopleIndex,
});

const STAGE: Record<Party["stage"], { label: string; tone: "neutral" | "paid" | "due" | "overdue" | "info" | "muted" }> = {
  applicant: { label: "Applicant", tone: "info" },
  prospect: { label: "Prospect", tone: "muted" },
  approved: { label: "Approved", tone: "due" },
  tenant: { label: "Tenant", tone: "paid" },
  owner: { label: "Owner", tone: "neutral" },
  vendor: { label: "Vendor", tone: "muted" },
};

const STAGE_FILTERS = [
  { value: "all", label: "Everyone" },
  { value: "tenant", label: "Tenants" },
  { value: "owner", label: "Owners" },
  { value: "applicant", label: "Applicants" },
];

function PeopleIndex() {
  const { session } = useSession();
  const parties = listParties(session);
  const tenancies = listTenancies(session);
  const ownerships = listOwnerships(session);
  const properties = listProperties(session);
  const units = listUnits(session);

  const [query, setQuery] = useState("");
  const [stage, setStage] = useState("all");

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return parties
      .filter((p) => (stage === "all" ? true : p.stage === stage))
      .map((party) => ({
        party,
        tenancies: tenancies.filter((t) => t.partyId === party.id),
        holdings: ownerships.filter((o) => o.partyId === party.id),
      }))
      .filter(({ party }) =>
        needle
          ? [party.name, party.email, party.employer].filter(Boolean).some((v) => v!.toLowerCase().includes(needle))
          : true,
      );
  }, [parties, tenancies, ownerships, query, stage]);

  const tenantCount = parties.filter((p) => p.stage === "tenant").length;
  const ownerCount = parties.filter((p) => p.stage === "owner").length;

  return (
    <AppShell
      title="People"
      subtitle="Tenants, owners and applicants, and what each of them rents or owns"
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="People on file">{parties.length}</StatTile>
        <StatTile label="Tenants" footnote="Holding an active or past tenancy">
          {tenantCount}
        </StatTile>
        <StatTile label="Owners" footnote="Holding a share in a building">
          {ownerCount}
        </StatTile>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search a name, email or employer"
            className="pl-9"
          />
        </div>
        <Select value={stage} onValueChange={setStage}>
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STAGE_FILTERS.map((f) => (
              <SelectItem key={f.value} value={f.value}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {rows.length === 0 ? (
        <div className="mt-5">
          <EmptyState
            icon={<Users className="h-6 w-6" />}
            title="Nobody matches that"
            body="Try a different name, or clear the filter to see everyone on file."
          />
        </div>
      ) : (
        <div className="mt-5 grid gap-3 md:grid-cols-2">
          {rows.map(({ party, tenancies: theirTenancies, holdings }) => (
            <div key={party.id} className="rounded-xl border border-border bg-card p-4 shadow-plate">
              <div className="flex items-start gap-3">
                <Avatar className="h-11 w-11">
                  <AvatarImage src={party.avatarUrl} alt={party.name} />
                  <AvatarFallback>{party.name.slice(0, 2)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-display text-sm font-semibold">{party.name}</h3>
                    <Pill tone={STAGE[party.stage].tone}>{STAGE[party.stage].label}</Pill>
                    <Pill tone="muted">{party.country === "NG" ? "Nigeria" : "United States"}</Pill>
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{party.employer ?? "Employer not given"}</p>
                  <div className="mt-2 grid gap-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <Mail className="h-3.5 w-3.5" /> {party.email}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Phone className="h-3.5 w-3.5" /> {party.phone}
                    </span>
                  </div>
                </div>
                {party.monthlyIncome ? (
                  <div className="text-right">
                    <div className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                      Monthly income
                    </div>
                    <MoneyText value={party.monthlyIncome} className="text-sm" />
                  </div>
                ) : null}
              </div>

              {theirTenancies.length > 0 ? (
                <ul className="mt-3 space-y-1 border-t border-border pt-3 text-sm">
                  {theirTenancies.map((tenancy) => {
                    const property = properties.find((p) => p.id === tenancy.propertyId);
                    const unit = units.find((u) => u.id === tenancy.unitId);
                    return (
                      <li key={tenancy.id} className="flex items-center justify-between gap-3">
                        <Link
                          to="/app/tenancies/$tenancyId"
                          params={{ tenancyId: tenancy.id }}
                          className="truncate hover:underline"
                        >
                          {property?.name ?? "Property"} · {unit?.label ?? "Unit"}
                        </Link>
                        <MoneyText value={tenancy.rent} className="shrink-0 text-sm" />
                      </li>
                    );
                  })}
                </ul>
              ) : null}

              {holdings.length > 0 ? (
                <ul className="mt-3 space-y-1 border-t border-border pt-3 text-sm">
                  {holdings.map((holding) => {
                    const property = properties.find((p) => p.id === holding.propertyId);
                    return (
                      <li key={holding.id} className="flex items-center justify-between gap-3">
                        <Link
                          to="/app/properties/$propertyId"
                          params={{ propertyId: holding.propertyId }}
                          className="truncate hover:underline"
                        >
                          {property?.name ?? "Property"}
                        </Link>
                        <span className="tabular shrink-0 text-sm text-muted-foreground">
                          {holding.sharePercent}% share
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </AppShell>
  );
}
