import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Pill } from "@/components/kit/Pill";
import { Skeleton } from "@/components/ui/skeleton";
import { useCan } from "@/lib/session-context";
import {
  useConversations,
  useStartConversation,
  type ConversationFilter,
  type ConversationKind,
} from "@/lib/queries";
import { describeApiError } from "@/lib/form-errors";

/**
 * The conversations attached to one record, plus a way to open another.
 *
 * Dropped onto a tenancy, an application, a work order or a property. It exists
 * so a thread is started FROM the thing it is about — which is what makes the
 * participants right without anyone choosing them, and what makes the history
 * findable from the record two years later rather than only from an inbox.
 */
export function RecordThreads({
  kind,
  subjectId,
  defaultSubject,
  title = "Messages",
  description,
}: {
  kind: Exclude<ConversationKind, "general">;
  subjectId: string;
  /** Prefilled thread title — usually the person's name and what it is about. */
  defaultSubject: string;
  title?: string;
  description?: string;
}) {
  const canSend = useCan("message.send");
  const canView = useCan("message.view");

  const filterKey: ConversationFilter = {
    status: "all",
    ...(kind === "tenancy" ? { tenancyId: subjectId } : {}),
    ...(kind === "application" ? { applicationId: subjectId } : {}),
    ...(kind === "work_order" ? { workOrderId: subjectId } : {}),
    ...(kind === "property" || kind === "owner" ? { propertyId: subjectId } : {}),
  };

  const { data, isLoading } = useConversations(filterKey);
  const start = useStartConversation();

  const [composing, setComposing] = useState(false);
  const [subject, setSubject] = useState(defaultSubject);
  const [body, setBody] = useState("");

  if (!canView) return null;

  const conversations = data?.conversations ?? [];

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="font-display text-sm font-semibold">{title}</h3>
          {description ? (
            <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {canSend && !composing ? (
          <Button variant="outline" size="sm" onClick={() => setComposing(true)}>
            <MessageSquarePlus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            New thread
          </Button>
        ) : null}
      </div>

      {isLoading ? (
        <Skeleton className="h-16 w-full rounded-lg" />
      ) : conversations.length === 0 && !composing ? (
        <p className="text-sm text-muted-foreground">
          Nothing said yet. A thread started here reaches the right people automatically.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {conversations.map((conversation) => (
            <li key={conversation.id}>
              <Link
                to="/app/messages/$conversationId"
                params={{ conversationId: conversation.id }}
                className="focus-ringed -mx-2 block rounded-md px-2 py-2.5 transition-colors hover:bg-surface"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate text-sm font-medium">{conversation.subject}</span>
                  {conversation.unreadCount > 0 ? (
                    <Pill tone="info">{conversation.unreadCount} new</Pill>
                  ) : conversation.status === "closed" ? (
                    <Pill tone="muted">Closed</Pill>
                  ) : null}
                </div>
                {conversation.lastMessagePreview ? (
                  <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                    {conversation.lastMessagePreview}
                  </p>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}

      {composing ? (
        <div className="mt-4 space-y-3 border-t border-border pt-4">
          <div className="space-y-1.5">
            <Label htmlFor="thread-subject">What it is about</Label>
            <Input
              id="thread-subject"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              maxLength={200}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="thread-body">First message</Label>
            <Textarea
              id="thread-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={4}
              placeholder="Write the opening message."
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={subject.trim().length === 0 || start.isPending}
              onClick={() =>
                start.mutate(
                  {
                    subject: subject.trim(),
                    kind,
                    ...(kind === "tenancy" ? { tenancyId: subjectId } : {}),
                    ...(kind === "application" ? { applicationId: subjectId } : {}),
                    ...(kind === "work_order" ? { workOrderId: subjectId } : {}),
                    ...(kind === "property" || kind === "owner" ? { propertyId: subjectId } : {}),
                    ...(body.trim().length > 0 ? { body: body.trim() } : {}),
                  },
                  {
                    onSuccess: () => {
                      setComposing(false);
                      setBody("");
                      toast.success("Thread opened.");
                    },
                    onError: (error) => toast.error(describeApiError(error)),
                  },
                )
              }
            >
              {start.isPending ? "Opening…" : "Open thread"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setComposing(false)}>
              Cancel
            </Button>
          </div>

          <p className="text-xs text-muted-foreground">
            {kind === "tenancy"
              ? "The tenant on this tenancy is added automatically."
              : kind === "application"
                ? "The applicant is added automatically."
                : kind === "work_order"
                  ? "The assigned vendor and whoever reported the fault are added automatically."
                  : "The owners on this property are added automatically."}
          </p>
        </div>
      ) : null}
    </section>
  );
}
