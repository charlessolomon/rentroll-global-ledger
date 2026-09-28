import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Plus, Search, Users } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { DensityToggle, SortableHead } from "@/components/kit/TableTools";
import { useRowNavigation, useTableDensity, useTableSort } from "@/lib/table-tools";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import { useParties, useVendors, type PartySummary } from "@/lib/queries";

type ContactRow = PartySummary & { trade: string | null; source: "person" | "vendor" };
import { Button } from "@/components/ui/button";
import { PersonDialog } from "@/components/portfolio/PersonDialog";
import { useCan } from "@/lib/session-context";
import { formatDecimal } from "@/lib/money";

export const Route = createFileRoute("/app/people")({
  head: () => ({
    meta: [
      { title: "Contacts | Rentroll" },
      {
        name: "description",
        content:
          "Everyone connected to the portfolio: applicants, tenants, owners and vendors, as one record each.",
      },
    ],
  }),
  component: PeoplePage,
});

/**
 * ONE PERSON RECORD THROUGHOUT.
 *
 * applicant → prospect → approved → tenant is a change of STAGE on a single
 * row, not four different records. This screen shows that directly: the stage
 * is a column, not a separate tab, so a person keeps their history when they
 * are approved rather than being re-keyed into a new record.
 */
const STAGE_TONE: Record<string, "paid" | "due" | "info" | "muted"> = {
  tenant: "paid",
  owner: "info",
  approved: "due",
  prospect: "due",
  applicant: "muted",
  vendor: "muted",
};

function PeoplePage() {
  const [query, setQuery] = useState("");
  const [stage, setStage] = useState("all");
  const [adding, setAdding] = useState(false);
  const canAdd = useCan("property.edit");

  const { data, isLoading, error, refetch } = useParties(stage === "all" ? undefined : stage);
  const canSeeVendors = useCan("workorder.view");
  const { data: vendorData } = useVendors(canSeeVendors);

  const parties = useMemo(() => {
    const people: ContactRow[] = (data?.parties ?? []).map((party) => ({
      ...party,
      trade: null,
      source: "person" as const,
    }));
    if (stage !== "all" && stage !== "vendor") return people;
    const known = new Set(
      people
        .flatMap((person) => [person.email?.toLowerCase(), person.phone?.replace(/\D/g, "")])
        .filter((value): value is string => Boolean(value)),
    );
    const vendors: ContactRow[] = (vendorData?.vendors ?? [])
      .filter((vendor) => vendor.active)
      .filter(
        (vendor) =>
          !(vendor.email && known.has(vendor.email.toLowerCase())) &&
          !(vendor.phone && known.has(vendor.phone.replace(/\D/g, ""))),
      )
      .map((vendor) => ({
        id: `vendor-${vendor.id}`,
        name: vendor.name,
        email: vendor.email,
        phone: vendor.phone,
        avatarUrl: vendor.avatarUrl,
        stage: "vendor" as const,
        country: null,
        reportingCurrency: null,
        employer: null,
        monthlyIncome: null,
        tenancyCount: 0,
        ownershipCount: 0,
        trade: vendor.trade,
        source: "vendor" as const,
      }));
    return [...people, ...vendors];
  }, [data, vendorData, stage]);

  const filtered = parties.filter((party) => {
    if (query.trim() === "") return true;
    const haystack = `${party.name} ${party.email ?? ""} ${party.phone ?? ""}`;
    return haystack.toLowerCase().includes(query.trim().toLowerCase());
  });

  const sortAccessors = useMemo(
    () => ({
      name: (p: (typeof parties)[number]) => p.name,
      contact: (p: (typeof parties)[number]) => p.email ?? p.phone ?? "",
      stage: (p: (typeof parties)[number]) => p.stage,
      employer: (p: (typeof parties)[number]) => p.employer ?? p.trade ?? "",
      income: (p: (typeof parties)[number]) =>
        p.monthlyIncome ? Number(p.monthlyIncome.amount) : null,
      holdings: (p: (typeof parties)[number]) => p.tenancyCount + p.ownershipCount,
    }),
    [],
  );

  const { sorted, sort, toggle } = useTableSort(filtered, sortAccessors, {
    key: "name",
    direction: "asc",
  });
  const { density, setDensity, rowClass } = useTableDensity("people");
  const { containerProps, rowProps } = useRowNavigation({ rows: sorted });

  return (
    <AppShell
      title="Contacts"
      subtitle={isLoading ? "Loading…" : `${parties.length} contacts in your organisation`}
      actions={
        canAdd ? (
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Add a person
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
            placeholder="Search by name, email or phone"
            className="pl-9"
            aria-label="Search people"
          />
        </div>
        <Select value={stage} onValueChange={setStage}>
          <SelectTrigger className="w-[12rem]" aria-label="Filter by stage">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Everyone</SelectItem>
            <SelectItem value="tenant">Tenants</SelectItem>
            <SelectItem value="owner">Owners</SelectItem>
            <SelectItem value="applicant">Applicants</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="vendor">Vendors</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<TableSkeleton rows={6} />}
        isEmpty={filtered.length === 0}
        empty={
          <EmptyState
            icon={<Users className="h-7 w-7" />}
            title={parties.length === 0 ? "Nobody yet" : "No one matches"}
            body={
              parties.length === 0
                ? "Applicants, tenants, owners and vendors all appear here as one record each."
                : "Try a different search term or clear the stage filter."
            }
            action={
              parties.length === 0 && canAdd ? (
                <Button onClick={() => setAdding(true)}>
                  <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Add a person
                </Button>
              ) : null
            }
          />
        }
      >
        <div className="mb-2 flex justify-end">
          <DensityToggle density={density} onChange={setDensity} />
        </div>

        <div
          className="overflow-x-auto rounded-xl border border-border bg-card shadow-plate"
          {...containerProps}
        >
          <Table className={rowClass}>
            <TableHeader>
              <TableRow>
                <SortableHead sortKey="name" sort={sort} onToggle={toggle}>
                  Name
                </SortableHead>
                <SortableHead sortKey="contact" sort={sort} onToggle={toggle}>
                  Contact
                </SortableHead>
                <SortableHead sortKey="stage" sort={sort} onToggle={toggle}>
                  Stage
                </SortableHead>
                <SortableHead sortKey="employer" sort={sort} onToggle={toggle}>
                  Employer / trade
                </SortableHead>
                <SortableHead sortKey="income" sort={sort} onToggle={toggle} align="right">
                  Income
                </SortableHead>
                <SortableHead sortKey="holdings" sort={sort} onToggle={toggle} align="right">
                  Holdings
                </SortableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((party, rowIndex) => {
                const income = party.monthlyIncome;
                const stageValue = party.stage;
                const avatar = party.avatarUrl;
                const name = party.name;

                return (
                  <TableRow key={party.id} {...rowProps(rowIndex)}>
                    <TableCell>
                      <div className="flex items-center gap-2.5">
                        <Avatar className="h-8 w-8">
                          <AvatarImage src={avatar ?? undefined} alt="" />
                          <AvatarFallback>{name.slice(0, 2)}</AvatarFallback>
                        </Avatar>
                        <span className="font-medium">{name}</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {party.email ? (
                        <a
                          href={`mailto:${party.email}`}
                          className="focus-ringed block truncate hover:text-foreground hover:underline"
                        >
                          {party.email}
                        </a>
                      ) : (
                        <span className="block">—</span>
                      )}
                      {party.phone ? (
                        <a
                          href={`tel:${party.phone.replace(/\s/g, "")}`}
                          className="focus-ringed block text-xs hover:text-foreground hover:underline"
                        >
                          {party.phone}
                        </a>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Pill tone={STAGE_TONE[stageValue] ?? "muted"}>{stageValue}</Pill>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {party.employer ?? party.trade ?? "—"}
                    </TableCell>
                    <TableCell className="tabular text-right text-sm">
                      {income ? (
                        <>
                          {formatDecimal(income.amount, income.currency)}
                          <span className="block text-xs text-muted-foreground">per month</span>
                        </>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-right text-sm text-muted-foreground">
                      {party.tenancyCount > 0 ? `${party.tenancyCount} tenancy` : null}
                      {party.ownershipCount > 0 ? (
                        <span className="block text-xs">{party.ownershipCount} owned</span>
                      ) : null}
                      {party.tenancyCount === 0 && party.ownershipCount === 0 ? "—" : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </QueryState>

      {adding ? (
        <PersonDialog
          open={adding}
          onOpenChange={setAdding}
          // The filter in view is a good guess at what they are adding.
          defaultStage={
            stage === "all" || stage === "approved" ? "prospect" : (stage as "tenant" | "owner")
          }
        />
      ) : null}
    </AppShell>
  );
}
