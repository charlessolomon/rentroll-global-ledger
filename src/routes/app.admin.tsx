import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
  CheckCircle2, FileSpreadsheet, History, Percent, ShieldCheck, Upload, UserPlus, Users,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  getUser, listAuditEntries, listFeeTypes, listJurisdictionsFor, listMembershipsForOrganisation,
  listProperties,
} from "@/data";
import { ROLES } from "@/lib/permissions";
import { formatAmount } from "@/lib/money";
import { useSession } from "@/lib/session-context";
import type { FeeType } from "@/types";

export const Route = createFileRoute("/app/admin")({
  head: () => ({
    meta: [
      { title: "Administration | Rentroll" },
      {
        name: "description",
        content:
          "People and roles, fee rules per jurisdiction, spreadsheet import and the full audit log for your organisation.",
      },
      { property: "og:title", content: "Administration | Rentroll" },
      {
        property: "og:description",
        content: "Roles and scope, local fee rules, data import and an audit trail of every action.",
      },
    ],
  }),
  component: AdminPage,
});

function AdminPage() {
  const { session, organisation } = useSession();
  const memberships = listMembershipsForOrganisation(session);
  const properties = listProperties(session);
  const jurisdictions = organisation ? listJurisdictionsFor(organisation.id) : [];
  const audit = listAuditEntries(session);
  const [jurisdictionCode, setJurisdictionCode] = useState(jurisdictions[0]?.code ?? "");

  return (
    <AppShell
      title="Administration"
      subtitle="Who can do what, what each place charges, and a record of everything that happened"
      actions={
        <Button size="sm">
          <UserPlus className="mr-1.5 h-4 w-4" /> Invite a colleague
        </Button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="People in this organisation" footnote="Active memberships">
          {memberships.filter((m) => m.active).length}
        </StatTile>
        <StatTile label="Jurisdictions in use" footnote="Each carries its own rules">
          {jurisdictions.length}
        </StatTile>
        <StatTile label="Logged actions" footnote="Every write is recorded">
          {audit.length}
        </StatTile>
      </div>

      <Tabs defaultValue="people" className="mt-6">
        <div className="-mx-1 overflow-x-auto px-1 pb-1">
<TabsList className="w-max justify-start">
          <TabsTrigger value="people">
            <Users className="mr-1.5 h-4 w-4" /> People and roles
          </TabsTrigger>
          <TabsTrigger value="fees">
            <Percent className="mr-1.5 h-4 w-4" /> Fee rules
          </TabsTrigger>
          <TabsTrigger value="import">
            <Upload className="mr-1.5 h-4 w-4" /> Import
          </TabsTrigger>
          <TabsTrigger value="audit">
            <History className="mr-1.5 h-4 w-4" /> Audit log
          </TabsTrigger>
        </TabsList>
</div>

        <TabsContent value="people" className="mt-4">
          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-plate">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Person</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Class</TableHead>
                  <TableHead>Scope</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {memberships.map((membership) => {
                  const user = getUser(membership.userId);
                  const role = ROLES[membership.roleKey];
                  const scope = membership.scopePropertyIds;
                  return (
                    <TableRow key={membership.id}>
                      <TableCell>
                        <div className="font-medium">{user?.name ?? membership.userId}</div>
                        <div className="text-xs text-muted-foreground">
                          {membership.title ?? user?.email}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="text-sm font-medium">{role.label}</div>
                        <div className="text-xs text-muted-foreground">{role.description}</div>
                      </TableCell>
                      <TableCell>
                        <Pill tone={role.userClass === "INTERNAL" ? "info" : "muted"}>
                          {role.userClass === "INTERNAL" ? "Internal" : "External"}
                        </Pill>
                      </TableCell>
                      <TableCell className="text-sm">
                        {scope === null
                          ? "Whole organisation"
                          : scope
                              .map((id) => properties.find((p) => p.id === id)?.name ?? id)
                              .join(", ")}
                      </TableCell>
                      <TableCell>
                        <Pill tone={membership.active ? "paid" : "muted"}>
                          {membership.active ? "Active" : "Suspended"}
                        </Pill>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <p className="mt-3 text-xs text-muted-foreground">
            Roles are presets, not hard code. Scope decides which buildings a person can reach, and it is applied
            before any permission is checked.
          </p>
        </TabsContent>

        <TabsContent value="fees" className="mt-4">
          <div className="flex flex-wrap gap-2">
            {jurisdictions.map((j) => (
              <Button
                key={j.code}
                size="sm"
                variant={j.code === jurisdictionCode ? "default" : "outline"}
                onClick={() => setJurisdictionCode(j.code)}
              >
                {j.label}
              </Button>
            ))}
          </div>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {listFeeTypes(jurisdictionCode).map((fee) => (
              <FeeCard key={fee.id} fee={fee} />
            ))}
            {listFeeTypes(jurisdictionCode).length === 0 ? (
              <EmptyState
                icon={<Percent className="h-6 w-6" />}
                title="No fee rules recorded here"
                body="Add the fees this jurisdiction allows and Rentroll will apply the caps for you."
              />
            ) : null}
          </div>
        </TabsContent>

        <TabsContent value="import" className="mt-4">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
                <FileSpreadsheet className="h-4 w-4" /> Bring your spreadsheet
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Most managers arrive with a workbook of buildings, units and tenants. Upload it, map the columns once
                and Rentroll keeps the mapping for the next file.
              </p>
              <div className="mt-4 rounded-lg border border-dashed border-border p-6 text-center">
                <Upload className="mx-auto h-6 w-6 text-muted-foreground" />
                <p className="mt-2 text-sm">Drop a CSV or Excel file here</p>
                <p className="text-xs text-muted-foreground">Up to 5,000 rows per file</p>
                <Button size="sm" variant="outline" className="mt-3">
                  Choose a file
                </Button>
              </div>
            </div>
            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h3 className="font-display text-sm font-semibold">What gets checked</h3>
              <ul className="mt-3 space-y-2 text-sm">
                {[
                  "Currency on every rent figure, naira and dollars are never mixed",
                  "Rent cycle, so annual Lagos rent is not read as monthly",
                  "Jurisdiction on each building, which decides the local rules",
                  "Duplicate units inside the same building",
                  "Tenants without an email or phone number",
                ].map((line) => (
                  <li key={line} className="flex items-start gap-2">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-paid" />
                    <span className="text-muted-foreground">{line}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-xs text-muted-foreground">
                Nothing is written until you approve the preview, and every imported row lands in the audit log.
              </p>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="audit" className="mt-4">
          <div className="overflow-hidden rounded-xl border border-border bg-card shadow-plate">
            {audit.length === 0 ? (
              <EmptyState
                icon={<History className="h-6 w-6" />}
                title="Nothing logged yet"
                body="Payments, statements, approvals and settings changes are written here as they happen."
                className="border-0"
              />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Who</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>Record</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...audit]
                    .sort((a, b) => b.at.localeCompare(a.at))
                    .map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell className="text-sm">
                          {new Date(entry.at).toLocaleString("en-GB", {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </TableCell>
                        <TableCell className="text-sm font-medium">
                          {getUser(entry.userId)?.name ?? entry.userId}
                        </TableCell>
                        <TableCell>
                          <Pill tone="info">{entry.action}</Pill>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {entry.recordType} {entry.recordId}
                        </TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            )}
          </div>
        </TabsContent>
      </Tabs>

      {organisation?.licence ? (
        <div className="mt-6 rounded-xl border border-border bg-card p-5 shadow-plate">
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
            <ShieldCheck className="h-4 w-4" /> Licence on file
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {organisation.licence.body} number {organisation.licence.registrationNumber}, valid to{" "}
            {organisation.licence.expiresOn}.
          </p>
        </div>
      ) : null}
    </AppShell>
  );
}

function FeeCard({ fee }: { fee: FeeType }) {
  const basis =
    fee.basis === "percent_of_rent"
      ? `${fee.value}% of rent`
      : fee.basis === "months_of_rent"
        ? `${fee.value} month${fee.value === 1 ? "" : "s"} of rent`
        : formatAmount(fee.value, fee.jurisdictionCode.startsWith("NG") ? "NGN" : "USD");

  return (
    <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-display text-sm font-semibold">{fee.label}</h3>
        <Pill tone={fee.refundable ? "paid" : "muted"}>{fee.refundable ? "Refundable" : "Not refundable"}</Pill>
        <Pill tone="info">Paid by the {fee.payableBy}</Pill>
      </div>
      <dl className="mt-3 space-y-2 text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Amount</dt>
          <dd className="font-medium">{basis}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Local cap</dt>
          <dd className="font-medium">
            {fee.capValue
              ? fee.capBasis === "percent_of_rent"
                ? `${fee.capValue}% of rent`
                : fee.capBasis === "months_of_rent"
                  ? `${fee.capValue} months of rent`
                  : formatAmount(fee.capValue, fee.jurisdictionCode.startsWith("NG") ? "NGN" : "USD")
              : "No cap set"}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">In force from</dt>
          <dd className="font-medium">{fee.effectiveFrom}</dd>
        </div>
      </dl>
      <div className="mt-3 flex items-center gap-2">
        <Input defaultValue={String(fee.value)} className="h-8 w-24" />
        <Button size="sm" variant="outline">
          Update rule
        </Button>
      </div>
    </div>
  );
}
