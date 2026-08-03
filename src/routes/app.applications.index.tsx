import { Link, createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { FileText, Search, ShieldCheck } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, StatTile } from "@/components/kit/Layout";
import { MoneyText } from "@/components/kit/Money";
import { Pill } from "@/components/kit/Pill";
import { Input } from "@/components/ui/input";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { getJurisdiction, listApplications, listParties, listProperties, listUnits } from "@/data";
import { formatDate } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";
import type { Application } from "@/types";

export const Route = createFileRoute("/app/applications/")({
  head: () => ({
    meta: [
      { title: "Applications | Rentroll" },
      {
        name: "description",
        content:
          "Rental applications across Nigeria and the USA with fee status, identity checks and jurisdiction aware screening.",
      },
      { property: "og:title", content: "Applications | Rentroll" },
      {
        property: "og:description",
        content: "Review applicants, fees, identity verification and screening in one queue.",
      },
    ],
  }),
  component: ApplicationsIndex,
});

export const APPLICATION_STATUS: Record<
  Application["status"],
  { label: string; tone: "neutral" | "paid" | "due" | "overdue" | "info" | "muted" }
> = {
  incomplete: { label: "Incomplete", tone: "muted" },
  submitted: { label: "Submitted", tone: "info" },
  in_review: { label: "In review", tone: "due" },
  info_requested: { label: "Info requested", tone: "due" },
  approved: { label: "Approved", tone: "paid" },
  declined: { label: "Declined", tone: "overdue" },
};

export const FEE_STATUS: Record<Application["feeStatus"], { label: string; tone: "paid" | "due" | "muted" }> = {
  not_required: { label: "No fee", tone: "muted" },
  unpaid: { label: "Fee unpaid", tone: "due" },
  paid: { label: "Fee paid", tone: "paid" },
};

const STATUS_FILTERS = [
  { value: "all", label: "All statuses" },
  { value: "incomplete", label: "Incomplete" },
  { value: "submitted", label: "Submitted" },
  { value: "in_review", label: "In review" },
  { value: "approved", label: "Approved" },
  { value: "declined", label: "Declined" },
];

function ApplicationsIndex() {
  const { session } = useSession();
  const applications = listApplications(session);
  const properties = listProperties(session);
  const units = listUnits(session);
  const parties = listParties(session);

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return applications
      .filter((a) => (status === "all" ? true : a.status === status))
      .map((application) => {
        const property = properties.find((p) => p.id === application.propertyId);
        const unit = units.find((u) => u.id === application.unitId);
        const party = parties.find((p) => p.id === application.partyId);
        const jurisdiction = property ? getJurisdiction(property.jurisdictionCode) : undefined;
        return { application, property, unit, party, jurisdiction };
      })
      .filter((row) =>
        needle
          ? [row.party?.name, row.property?.name, row.unit?.label]
              .filter(Boolean)
              .some((v) => v!.toLowerCase().includes(needle))
          : true,
      );
  }, [applications, properties, units, parties, query, status]);

  const awaiting = applications.filter((a) => a.status === "in_review" || a.status === "submitted").length;
  const unpaidFees = applications.filter((a) => a.feeStatus === "unpaid").length;

  return (
    <AppShell
      title="Applications"
      subtitle="Applicants, fees, identity checks and screening, each under its own local rules"
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Open applications">{applications.length}</StatTile>
        <StatTile label="Waiting on a decision" footnote="Submitted or in review">
          {awaiting}
        </StatTile>
        <StatTile label="Fees outstanding" footnote="Application fee not yet paid">
          {unpaidFees}
        </StatTile>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search applicant, property or unit"
            className="pl-9"
          />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_FILTERS.map((f) => (
              <SelectItem key={f.value} value={f.value}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="mt-5 overflow-hidden rounded-xl border border-border bg-card shadow-plate">
        {rows.length === 0 ? (
          <EmptyState
            icon={<FileText className="h-6 w-6" />}
            title="No applications here yet"
            body="Applications arriving from a property's public form will land in this queue."
            className="border-0"
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Applicant</TableHead>
                <TableHead>Applying for</TableHead>
                <TableHead>Submitted</TableHead>
                <TableHead>Monthly income</TableHead>
                <TableHead>Checks</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ application, property, unit, party, jurisdiction }) => (
                <TableRow key={application.id} className="cursor-pointer">
                  <TableCell>
                    <Link
                      to="/app/applications/$applicationId"
                      params={{ applicationId: application.id }}
                      className="font-medium hover:underline"
                    >
                      {party?.name ?? "Applicant"}
                    </Link>
                    <div className="text-xs text-muted-foreground">{party?.employer ?? party?.email}</div>
                  </TableCell>
                  <TableCell className="text-sm">
                    {property?.name ?? "Property"}
                    <div className="text-xs text-muted-foreground">
                      {unit?.label ?? "Any unit"} · {jurisdiction?.label ?? property?.jurisdictionCode}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm">
                    {application.submittedOn && property
                      ? formatDate(application.submittedOn, property.jurisdictionCode)
                      : "Not submitted"}
                  </TableCell>
                  <TableCell>
                    <MoneyText value={party?.monthlyIncome} />
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      <Pill tone={FEE_STATUS[application.feeStatus].tone}>
                        {FEE_STATUS[application.feeStatus].label}
                      </Pill>
                      {jurisdiction?.screeningEnabled ? (
                        <Pill tone="info">
                          <ShieldCheck className="h-3 w-3" /> Screening
                        </Pill>
                      ) : null}
                      {application.identityVerified ? <Pill tone="paid">ID verified</Pill> : null}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Pill tone={APPLICATION_STATUS[application.status].tone}>
                      {APPLICATION_STATUS[application.status].label}
                    </Pill>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
    </AppShell>
  );
}
