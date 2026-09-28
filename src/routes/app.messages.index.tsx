import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { MessageSquare, Search } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { NewMessageDialog } from "@/components/messages/NewMessageDialog";
import { useCan, useSession } from "@/lib/session-context";
import { EmptyState } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import { useConversations, type ConversationKind, type ConversationSummary } from "@/lib/queries";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/app/messages/")({
  head: () => ({
    meta: [
      { title: "Messages | Rentroll" },
      {
        name: "description",
        content:
          "Every conversation with tenants, owners, applicants and vendors, kept against the record it concerns.",
      },
    ],
  }),
  component: MessagesPage,
});

const KIND_LABEL: Record<ConversationKind, string> = {
  tenancy: "Tenancy",
  application: "Application",
  work_order: "Work order",
  owner: "Owner",
  property: "Property",
  general: "General",
};

/**
 * THE INBOX.
 *
 * Sorted by last activity, never by subject or by who it is with. An inbox
 * ordered any other way is one where the message somebody is waiting on falls
 * below the fold.
 *
 * Unread is per person: an agent reading a thread does not clear the tenant's
 * badge and vice versa, because the two are answering each other.
 */
function MessagesPage() {
  const canSendMessages = useCan("message.send");
  const canViewTenancies = useCan("tenancy.view");
  const { membership } = useSession();
  const canStart = canSendMessages && canViewTenancies && membership?.userClass === "INTERNAL";
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"open" | "closed" | "all">("open");
  const [kind, setKind] = useState<string>("all");

  const { data, isLoading, error, refetch } = useConversations({
    status,
    ...(kind === "all" ? {} : { kind: kind as ConversationKind }),
  });

  const conversations = data?.conversations ?? [];

  const filtered = conversations.filter((conversation) => {
    if (query.trim() === "") return true;
    const haystack = [
      conversation.subject,
      conversation.propertyName,
      conversation.unitLabel,
      conversation.lastMessagePreview,
      ...conversation.participants.map((participant) => participant.name),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(query.trim().toLowerCase());
  });

  const unreadTotal = conversations.reduce(
    (total, conversation) => total + conversation.unreadCount,
    0,
  );

  return (
    <AppShell
      title="Messages"
      subtitle={
        isLoading
          ? "Loading…"
          : unreadTotal > 0
            ? `${conversations.length} threads · ${unreadTotal} unread`
            : `${conversations.length} threads`
      }
      actions={canStart ? <NewMessageDialog /> : null}
    >
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div className="relative min-w-[16rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by person, property or subject"
            className="pl-9"
            aria-label="Search messages"
          />
        </div>

        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="w-[12rem]" aria-label="Filter by kind">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Every kind</SelectItem>
            <SelectItem value="tenancy">Tenancy</SelectItem>
            <SelectItem value="application">Application</SelectItem>
            <SelectItem value="work_order">Work order</SelectItem>
            <SelectItem value="owner">Owner</SelectItem>
            <SelectItem value="property">Property</SelectItem>
            <SelectItem value="general">General</SelectItem>
          </SelectContent>
        </Select>

        <Select value={status} onValueChange={(value) => setStatus(value as typeof status)}>
          <SelectTrigger className="w-[11rem]" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="closed">Closed</SelectItem>
            <SelectItem value="all">All</SelectItem>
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
            icon={<MessageSquare className="h-6 w-6" />}
            title={conversations.length === 0 ? "No conversations yet" : "Nothing matches"}
            body={
              conversations.length === 0
                ? "Threads start from a tenancy, an application or a work order, so the conversation stays attached to the thing it is about."
                : "Try a different search or widen the filters."
            }
          />
        }
      >
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card shadow-plate">
          {filtered.map((conversation) => (
            <ConversationRow key={conversation.id} conversation={conversation} />
          ))}
        </ul>
      </QueryState>
    </AppShell>
  );
}

function ConversationRow({ conversation }: { conversation: ConversationSummary }) {
  const unread = conversation.unreadCount > 0;
  const others = conversation.participants.filter((participant) => !participant.isStaff);
  const withWhom =
    others.length > 0
      ? others
          .map((participant) => participant.name)
          .filter(Boolean)
          .join(", ")
      : "Internal only";

  const where = [conversation.unitLabel, conversation.propertyName].filter(Boolean).join(", ");

  return (
    <li>
      <Link
        to="/app/messages/$conversationId"
        params={{ conversationId: conversation.id }}
        className="focus-ringed block px-4 py-3.5 transition-colors hover:bg-surface"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn("truncate text-sm", unread ? "font-semibold" : "font-medium")}>
                {conversation.subject}
              </span>
              <Pill tone="muted">{KIND_LABEL[conversation.kind]}</Pill>
              {conversation.status === "closed" ? <Pill tone="muted">Closed</Pill> : null}
            </div>

            <div className="mt-0.5 truncate text-xs text-muted-foreground">
              {withWhom}
              {where ? ` · ${where}` : ""}
            </div>

            {conversation.lastMessagePreview ? (
              <p
                className={cn(
                  "mt-1.5 line-clamp-1 text-sm",
                  unread ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {conversation.lastMessagePreview}
              </p>
            ) : (
              <p className="mt-1.5 text-sm italic text-muted-foreground">No messages yet</p>
            )}
          </div>

          <div className="shrink-0 text-right">
            <div className="text-xs text-muted-foreground">
              {conversation.lastMessageAt ? relative(conversation.lastMessageAt) : "—"}
            </div>
            {unread ? (
              <span className="mt-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[0.7rem] font-semibold text-primary-foreground">
                {conversation.unreadCount}
              </span>
            ) : null}
          </div>
        </div>
      </Link>
    </li>
  );
}

/**
 * Relative time, coarse on purpose.
 *
 * "3 days ago" is what an agent reads an inbox for. A precise timestamp belongs
 * on the message itself, where it can be compared against what was promised.
 */
function relative(iso: string): string {
  const then = new Date(iso).getTime();
  const minutes = Math.round((Date.now() - then) / 60_000);

  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;

  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;

  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}
