import { useState } from "react";
import { MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Pill } from "@/components/kit/Pill";
import { MessageComposer, MessageThread } from "./MessageThread";
import {
  useConversation,
  useConversations,
  useMarkConversationRead,
  useSendMessage,
} from "@/lib/queries";
import { describeApiError } from "@/lib/form-errors";

/**
 * MESSAGES, FOR THE TENANT.
 *
 * Mobile-first: one column, a single open thread at a time, and a 44px send
 * button. Plain language throughout — "Messages", not "Conversations"; "your
 * agent", not "the organisation".
 *
 * A tenant cannot START a thread from here, and that is deliberate rather than
 * an omission. Everything a tenant needs to raise has a proper front door: a
 * problem with the property becomes a work order with photographs attached, and
 * a question about money belongs on the tenancy thread the agent opens. An
 * unmoderated inbound channel attached to nothing is how a leaking pipe gets
 * lost in a chat log. What they can always do is reply, which is what keeps a
 * conversation two-sided.
 */
export function TenantMessages({ agentName }: { agentName: string }) {
  const { data, isLoading } = useConversations({ status: "all" });
  const [openId, setOpenId] = useState<string | null>(null);

  const conversations = data?.conversations ?? [];
  const unread = conversations.reduce((total, thread) => total + thread.unreadCount, 0);

  if (isLoading) {
    return <Skeleton className="h-32 w-full rounded-xl" />;
  }

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold">Messages</h2>
          <p className="text-xs text-muted-foreground">Anything {agentName} has sent you</p>
        </div>
        {unread > 0 ? <Pill tone="info">{unread} new</Pill> : null}
      </div>

      {conversations.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No messages yet. If {agentName} needs to reach you, it will appear here — and you can
          reply from the same place.
        </p>
      ) : openId ? (
        <OpenThread conversationId={openId} onBack={() => setOpenId(null)} />
      ) : (
        <ul className="divide-y divide-border">
          {conversations.map((thread) => (
            <li key={thread.id}>
              <button
                type="button"
                onClick={() => setOpenId(thread.id)}
                className="focus-ringed -mx-2 flex min-h-11 w-full items-start justify-between gap-3 rounded-md px-2 py-3 text-left transition-colors hover:bg-surface"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{thread.subject}</div>
                  {thread.lastMessagePreview ? (
                    <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">
                      {thread.lastMessagePreview}
                    </p>
                  ) : null}
                </div>
                {thread.unreadCount > 0 ? (
                  <span className="mt-0.5 inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[0.7rem] font-semibold text-primary-foreground">
                    {thread.unreadCount}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function OpenThread({ conversationId, onBack }: { conversationId: string; onBack: () => void }) {
  const { data, isLoading } = useConversation(conversationId);
  const send = useSendMessage();
  const markRead = useMarkConversationRead();

  // Opening it reads it. A badge that survives reading the message is a badge
  // people stop believing.
  const [marked, setMarked] = useState(false);
  if (data && !marked) {
    setMarked(true);
    markRead.mutate({ conversationId });
  }

  return (
    <div>
      <Button variant="ghost" size="sm" className="mb-2 h-11 px-2" onClick={onBack}>
        <MessageSquare className="mr-1.5 h-4 w-4" aria-hidden />
        All messages
      </Button>

      {isLoading || !data ? (
        <Skeleton className="h-40 w-full rounded-lg" />
      ) : (
        <>
          <MessageThread messages={data.messages} className="max-h-[26rem] overflow-y-auto pr-1" />

          <div className="mt-3">
            <MessageComposer
              isSending={send.isPending}
              disabled={data.conversation.status !== "open"}
              disabledReason="This conversation has been closed. Report a problem instead, or call your agent."
              // A tenant's reply stays in the thread. Choosing to also fire an
              // SMS at their agent is not a decision a tenant should be making.
              channels={["in_app"]}
              placeholder="Write a reply"
              onSend={(input) =>
                send.mutate(
                  { conversationId, ...input },
                  { onError: (error) => toast.error(describeApiError(error)) },
                )
              }
            />
          </div>
        </>
      )}
    </div>
  );
}
