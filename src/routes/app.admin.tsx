import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ScrollText, ShieldCheck, UserPlus, Users } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { InviteMemberDialog } from "@/components/admin/InviteMemberDialog";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import { useAiDrafts, useAuditLog, useMembers } from "@/lib/queries";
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
  const canInvite = useCan("user.invite");
  const members = useMembers();
  const audit = useAuditLog();
  const [inviting, setInviting] = useState(false);

  return (
    <AppShell
      title="Administration"
      subtitle="Users, roles and the audit trail"
      actions={
        canInvite ? (
          <Button onClick={() => setInviting(true)}>
            <UserPlus className="mr-1.5 h-4 w-4" /> Invite someone
          </Button>
        ) : undefined
      }
    >
      <InviteMemberDialog open={inviting} onOpenChange={setInviting} />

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
              action={
                canInvite ? (
                  <Button onClick={() => setInviting(true)}>
                    <UserPlus className="mr-1.5 h-4 w-4" /> Invite someone
                  </Button>
                ) : undefined
              }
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

      {canViewAudit ? <AiDraftLog /> : null}
    </AppShell>
  );
}

/**
 * EVERY AI DRAFT, WITH WHO SENT IT AND WHETHER THEY EDITED IT.
 *
 * This is the accountability half of the AI features, and it sits beside the
 * audit trail rather than under Settings because the person who needs it is the
 * one checking on the people using it, not the one configuring it.
 *
 * "Edited before sending" is the column that matters. A row that says a person
 * changed the draft is evidence a human was in the loop; a long run of unedited
 * sends is worth a conversation, which is exactly what a log is for.
 */
function AiDraftLog() {
  const drafts = useAiDrafts();
  const rows = drafts.data?.drafts ?? [];

  return (
    <section className="mt-6 rounded-xl border border-border bg-card p-5 shadow-plate">
      <SectionHeading
        title="AI drafts"
        description="Everything generated, who sent it, and whether they changed it first"
      />

      <QueryState
        isLoading={drafts.isLoading}
        error={drafts.error}
        onRetry={() => void drafts.refetch()}
        skeleton={<TableSkeleton rows={4} />}
        isEmpty={rows.length === 0}
        empty={
          <EmptyState
            title="Nothing generated yet"
            body="Drafts appear here the moment anyone uses an AI feature, whether or not they send the result."
          />
        }
      >
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Feature</TableHead>
                <TableHead>Drafted by</TableHead>
                <TableHead>Sent</TableHead>
                <TableHead>Edited first</TableHead>
                <TableHead>Output</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((draft) => (
                <TableRow key={draft.id}>
                  <TableCell className="text-sm font-medium">
                    {draft.feature.replace(/_/g, " ")}
                    <span className="block text-xs font-normal text-muted-foreground">
                      {draft.model}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm">
                    {draft.createdByName ?? "—"}
                    <span className="block text-xs text-muted-foreground">
                      {new Date(draft.createdAt).toLocaleString("en-GB")}
                    </span>
                  </TableCell>
                  <TableCell className="text-sm">
                    {draft.sentAt ? (
                      <>
                        <Pill tone="paid">Sent</Pill>
                        <span className="mt-0.5 block text-xs text-muted-foreground">
                          {draft.sentByName ?? "—"}
                        </span>
                      </>
                    ) : (
                      <Pill tone="muted">Not sent</Pill>
                    )}
                  </TableCell>
                  <TableCell>
                    {draft.sentAt ? (
                      draft.editedBeforeSend ? (
                        <Pill tone="paid">Edited</Pill>
                      ) : (
                        <Pill tone="due">Unedited</Pill>
                      )
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="max-w-md text-xs text-muted-foreground">
                    <span className="line-clamp-2">{draft.output}</span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </QueryState>
    </section>
  );
}
