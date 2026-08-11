import { createFileRoute } from "@tanstack/react-router";
import { ScrollText, ShieldCheck, Users } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import { useAuditLog, useMembers } from "@/lib/queries";
import { useCan } from "@/lib/session-context";

export const Route = createFileRoute("/app/admin")({
  head: () => ({
    meta: [
      { title: "Administration | Rentroll" },
      {
        name: "description",
        content: "Users, roles, property scope and the audit log.",
      },
    ],
  }),
  component: AdminPage,
});

function AdminPage() {
  const canViewAudit = useCan("audit.view");
  const members = useMembers();
  const audit = useAuditLog();

  return (
    <AppShell title="Administration" subtitle="Users, roles and the audit trail">
      <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
        <SectionHeading
          title="Users and roles"
          description="Role decides what someone may do; scope decides which properties they may do it to"
        />

        <QueryState
          isLoading={members.isLoading}
          error={members.error}
          onRetry={() => void members.refetch()}
          skeleton={<TableSkeleton rows={4} />}
          isEmpty={(members.data?.members.length ?? 0) === 0}
          empty={
            <EmptyState
              icon={<Users className="h-7 w-7" />}
              title="No members"
              body="Invite colleagues to give them access."
            />
          }
        >
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Person</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Title</TableHead>
                  <TableHead>Property scope</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(members.data?.members ?? []).map((member) => {
                  const scope = member["scopePropertyIds"] as string[] | null;
                  const name = member["name"] as string;
                  return (
                    <TableRow key={member["membershipId"] as string}>
                      <TableCell>
                        <div className="flex items-center gap-2.5">
                          <Avatar className="h-8 w-8">
                            <AvatarImage
                              src={(member["avatarUrl"] as string | null) ?? undefined}
                              alt=""
                            />
                            <AvatarFallback>{name.slice(0, 2)}</AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <div className="truncate font-medium">{name}</div>
                            <div className="truncate text-xs text-muted-foreground">
                              {member["email"] as string}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Pill tone={member["userClass"] === "INTERNAL" ? "info" : "muted"}>
                          {member["roleLabel"] as string}
                        </Pill>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {(member["title"] as string) ?? "—"}
                      </TableCell>
                      <TableCell className="text-sm">
                        {/* null means the whole organisation. An empty array is a
                            genuinely different state: scoped to nothing. */}
                        {scope === null ? (
                          <span className="text-muted-foreground">All properties</span>
                        ) : scope.length === 0 ? (
                          <span className="text-overdue">No properties</span>
                        ) : (
                          `${scope.length} propert${scope.length === 1 ? "y" : "ies"}`
                        )}
                      </TableCell>
                      <TableCell>
                        <Pill tone={member["active"] ? "paid" : "muted"}>
                          {member["active"] ? "Active" : "Inactive"}
                        </Pill>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </QueryState>
      </section>

      <section className="mt-6 rounded-xl border border-border bg-card p-5 shadow-plate">
        <SectionHeading
          title="Audit log"
          description="Written by database triggers and append-only — it cannot be edited or deleted by anyone, including an administrator"
        />

        {!canViewAudit ? (
          <EmptyState
            icon={<ShieldCheck className="h-7 w-7" />}
            title="Not available to your role"
            body="The audit log is restricted to Admin and Finance."
          />
        ) : (
          <QueryState
            isLoading={audit.isLoading}
            error={audit.error}
            onRetry={() => void audit.refetch()}
            skeleton={<TableSkeleton rows={6} />}
            isEmpty={(audit.data?.entries.length ?? 0) === 0}
            empty={
              <EmptyState
                icon={<ScrollText className="h-7 w-7" />}
                title="Nothing recorded yet"
                body="Every change to a record appears here automatically."
              />
            }
          >
            <div className="max-h-[32rem] overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Who</TableHead>
                    <TableHead>What</TableHead>
                    <TableHead>Changed</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(audit.data?.entries ?? []).map((entry) => {
                    const changed = (entry["changedColumns"] ?? []) as string[];
                    return (
                      <TableRow key={entry["id"] as string}>
                        <TableCell className="tabular whitespace-nowrap text-xs text-muted-foreground">
                          {new Date(entry["occurredAt"] as string).toLocaleString("en-GB", {
                            dateStyle: "short",
                            timeStyle: "short",
                          })}
                        </TableCell>
                        <TableCell className="text-sm">
                          {entry["actorName"] as string}
                          <span className="block text-xs text-muted-foreground">
                            {entry["actorKind"] as string}
                          </span>
                        </TableCell>
                        <TableCell className="text-sm">
                          <span className="font-medium">{entry["recordType"] as string}</span>
                          <span className="ml-1.5 text-muted-foreground">
                            {entry["action"] as string}
                          </span>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {changed.length > 0 ? changed.join(", ") : "—"}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </QueryState>
        )}
      </section>
    </AppShell>
  );
}
