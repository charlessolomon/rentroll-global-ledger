import { Link, createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { ClipboardList, Search } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, StatTile } from "@/components/kit/Layout";
import { CurrencyStack, RentText } from "@/components/kit/Money";
import { Pill, TenancyStatusPill } from "@/components/kit/Pill";
import { Input } from "@/components/ui/input";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  getJurisdiction, listCharges, listParties, listProperties, listTenancies, listUnits,
} from "@/data";
import { balanceOf } from "@/lib/ledger";
import { rentRoll } from "@/lib/portfolio";
import { daysUntil, formatDate } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";
import type { Tenancy } from "@/types";

export const Route = createFileRoute("/app/tenancies/")({
  head: () => ({
    meta: [
      { title: "Tenancies — Rentroll" },
      {
        name: "description",
        content:
          "Every tenancy across Nigeria and the USA with its rent cycle, term dates, balance owing and statutory registration status.",
      },
      { property: "og:title", content: "Tenancies — Rentroll" },
      {
        property: "og:description",
        content: "Rent cycles, term dates, balances and registration status for every tenancy.",
      },
    ],
  }),
  component: TenanciesIndex,
});

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "expiring", label: "Expiring" },
  { value: "pending_signature", label: "Awaiting signature" },
  { value: "draft", label: "Draft" },
  { value: "ended", label: "Ended" },
];

function TenanciesIndex() {
  const { session } = useSession();
  const tenancies = listTenancies(session);
  const properties = listProperties(session);
  const units = listUnits(session);
  const parties = listParties(session);
  const charges = listCharges(session);

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");

  const propertyOf = (t: Tenancy) => properties.find((p) => p.id === t.propertyId);
  const unitLabel = (unitId: string) => units.find((u) => u.id === unitId)?.label ?? "Unit";
  const partyName = (partyId: string) => parties.find((p) => p.id === partyId)?.name ?? "Unassigned";

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return tenancies
      .filter((t) => (status === "all" ? true : t.status === status))
      .filter((t) => {
        if (!needle) return true;
        const haystack = [
          partyName(t.partyId),
          propertyOf(t)?.name ?? "",
          unitLabel(t.unitId),
        ]
          .join(" ")
          .toLowerCase();
        return haystack.includes(needle);
      })
      .sort((a, b) => a.endDate.localeCompare(b.endDate));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenancies, query, status]);

  const openBalance = balanceOf(charges);
  const expiringCount = tenancies.filter((t) => {
    const days = daysUntil(t.endDate);
    return days >= 0 && days <= 120 && t.status !== "ended";
  }).length;

  return (
    <AppShell
      title="Tenancies"
      subtitle="Contracted rent, term dates and balances across both countries"
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatTile label="Live tenancies" footnote={`${tenancies.length} on record`}>
          <span className="tabular font-display font-semibold">
            {tenancies.filter((t) => t.status === "active" || t.status === "expiring").length}
          </span>
        </StatTile>
        <StatTile label="Rent roll / yr" footnote="Annualised, contracted">
          <CurrencyStack totals={rentRoll(tenancies)} className="text-2xl" />
        </StatTile>
        <StatTile label="Balance owing" footnote={`${expiringCount} ending within 120 days`}>
          <CurrencyStack totals={openBalance} tone="due" className="text-2xl" />
        </StatTile>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[240px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search tenant, property or unit"
            className="pl-9"
            aria-label="Search tenancies"
          />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[190px]" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_FILTERS.map((filter) => (
              <SelectItem key={filter.value} value={filter.value}>
                {filter.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="mt-4">
        {rows.length === 0 ? (
          <EmptyState
            icon={<ClipboardList className="h-7 w-7" />}
            title="No tenancies match"
            body="Adjust the search or status filter to see tenancies in your scope."
          />
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tenant</TableHead>
                  <TableHead>Property and unit</TableHead>
                  <TableHead>Rent</TableHead>
                  <TableHead>Term</TableHead>
                  <TableHead>Balance</TableHead>
                  <TableHead className="text-right">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((tenancy) => {
                  const property = propertyOf(tenancy);
                  const juris = getJurisdiction(property?.jurisdictionCode ?? "");
                  const balance = balanceOf(charges.filter((c) => c.tenancyId === tenancy.id));
                  const days = daysUntil(tenancy.endDate);
                  return (
                    <TableRow key={tenancy.id} className="cursor-pointer">
                      <TableCell className="font-medium">
                        <Link
                          to="/app/tenancies/$tenancyId"
                          params={{ tenancyId: tenancy.id }}
                          className="focus-ringed rounded-sm hover:underline"
                        >
                          {partyName(tenancy.partyId)}
                        </Link>
                      </TableCell>
                      <TableCell className="text-sm">
                        <div>{property?.name ?? "Property"}</div>
                        <div className="text-xs text-muted-foreground">
                          {unitLabel(tenancy.unitId)} · {juris?.label ?? property?.jurisdictionCode}
                        </div>
                      </TableCell>
                      <TableCell>
                        <RentText rent={tenancy.rent} cycle={tenancy.rentCycle} className="text-sm" />
                      </TableCell>
                      <TableCell className="text-sm">
                        <div className="tabular">{formatDate(tenancy.endDate, juris?.dateFormat)}</div>
                        <div className="text-xs text-muted-foreground">
                          {days >= 0 ? `${days} days left` : `ended ${Math.abs(days)} days ago`}
                        </div>
                      </TableCell>
                      <TableCell>
                        {balance.length === 0 ? (
                          <Pill tone="paid">Clear</Pill>
                        ) : (
                          <CurrencyStack totals={balance} tone="due" className="text-sm" />
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <TenancyStatusPill status={tenancy.status} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </AppShell>
  );
}
