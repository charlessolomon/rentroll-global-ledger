import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Plus, Search, Users } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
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
import { useParties } from "@/lib/queries";
import { Button } from "@/components/ui/button";
import { PersonDialog } from "@/components/portfolio/PersonDialog";
import { useCan } from "@/lib/session-context";
import { formatDecimal } from "@/lib/money";

export const Route = createFileRoute("/app/people")({
  head: () => ({
    meta: [
      { title: "People | Rentroll" },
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
  const parties = data?.parties ?? [];

  const filtered = parties.filter((party) => {
    if (query.trim() === "") return true;
    const haystack = `${party.name} ${party.email ?? ""} ${party.phone ?? ""}`;
    return haystack.toLowerCase().includes(query.trim().toLowerCase());
  });

  return (
    <AppShell
      title="People"
      subtitle={isLoading ? "Loading…" : `${parties.length} in your organisation`}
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
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-plate">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead>Stage</TableHead>
                <TableHead>Employer</TableHead>
                <TableHead className="text-right">Income</TableHead>
                <TableHead className="text-right">Holdings</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((party) => {
                const income = party.monthlyIncome;
                const stageValue = party.stage;
                const avatar = party.avatarUrl;
                const name = party.name;

                return (
                  <TableRow key={party.id}>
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
                      <span className="block truncate">{party.email ?? "—"}</span>
                      <span className="block text-xs">{party.phone ?? ""}</span>
                    </TableCell>
                    <TableCell>
                      <Pill tone={STAGE_TONE[stageValue] ?? "muted"}>{stageValue}</Pill>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {party.employer ?? "—"}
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
