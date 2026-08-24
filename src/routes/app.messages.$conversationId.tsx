import { Link, createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ArrowLeft, CheckCheck, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { MessageComposer, MessageThread, initials } from "@/components/messages/MessageThread";
import { AiDraft } from "@/components/ai/AiDraft";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import { useSession } from "@/lib/session-context";
import { can } from "@/lib/permissions";
import {
  useConversation,
  useDraftMessage,
  useMarkConversationRead,
  useSendMessage,
  useSetConversationStatus,
  type AiLanguage,
  type AiTone,
} from "@/lib/queries";

export const Route = createFileRoute("/app/messages/$conversationId")({
  head: () => ({ meta: [{ title: "Conversation | Rentroll" }] }),
  component: ConversationPage,
});

/**
 * ONE THREAD.
 *
 * The AI draft panel appears only on a thread attached to a TENANCY, because
 * that is the only kind whose facts the draft-message feature is grounded in —
 * the rent, its cycle, and exactly what is outstanding. Offering it on a
 * general thread would produce a message about nothing, which is worse than
 * not offering it.
 */
function ConversationPage() {
  const { conversationId } = Route.useParams();
  const { session } = useSession();

  const { data, isLoading, error, refetch } = useConversation(conversationId);
  const sendMessage = useSendMessage();
  const setStatus = useSetConversationStatus();
  const markRead = useMarkConversationRead();

  const conversation = data?.conversation;
  const canSend = can(session, "message.send");

  // Opening a thread reads it. Fired once per thread rather than on every
  // refetch, so a background poll does not keep re-marking something already
  // read and churning the inbox query.
  useEffect(() => {
    if (!conversation) return;
    markRead.mutate({ conversationId });
    // markRead is stable enough for this purpose and adding it would re-fire
    // the effect on every mutation state change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, Boolean(conversation)]);

  // --------------------------------------------------------------- AI draft

  const [tone, setTone] = useState<AiTone>("friendly");
  const [language, setLanguage] = useState<AiLanguage>("english");
  const draftMessage = useDraftMessage();
  const [pendingDraft, setPendingDraft] = useState<{ id: string; text: string } | null>(null);

  const tenancyId = conversation?.tenancyId ?? null;

  return (
    <AppShell
      title={conversation?.subject ?? "Conversation"}
      subtitle={
        conversation
          ? [conversation.unitLabel, conversation.propertyName].filter(Boolean).join(", ") ||
            undefined
          : undefined
      }
    >
      <div className="mb-4">
        <Link
          to="/app/messages"
          className="focus-ringed inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          All messages
        </Link>
      </div>

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<TableSkeleton rows={5} />}
      >
        {conversation && data ? (
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_18rem]">
            <div className="space-y-4">
              <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <MessageThread messages={data.messages} />
              </section>

              <MessageComposer
                isSending={sendMessage.isPending}
                disabled={conversation.status !== "open" || !canSend}
                disabledReason={
                  !canSend
                    ? "Your role can read this thread but not reply to it."
                    : "This thread is closed. Reopen it to reply."
                }
                draft={pendingDraft}
                onSend={(input) => {
                  sendMessage.mutate(
                    { conversationId, ...input },
                    {
                      onSuccess: () => setPendingDraft(null),
                      onError: (sendError) => toast.error(sendError.message),
                    },
                  );
                }}
              />

              {/* The arrears draft, only where there is a tenancy to ground it in. */}
              {tenancyId && can(session, "ai.use") ? (
                <AiDraft
                  title="Draft a message"
                  description="Grounded in this tenancy's real balance. Edit it before it goes anywhere."
                  output={draftMessage.data?.output}
                  isPending={draftMessage.isPending}
                  error={draftMessage.error}
                  generateLabel="Draft a reminder"
                  onGenerate={() =>
                    draftMessage.mutate({
                      tenancyId,
                      tone,
                      language,
                      // The composer decides how it actually leaves; this only
                      // shapes the register, and a short channel writes shorter.
                      channel: "whatsapp",
                    })
                  }
                  onSend={(text) => {
                    if (!draftMessage.data) return;
                    setPendingDraft({ id: draftMessage.data.draftId, text });
                    toast.success("Moved into the composer. Send it when you are happy with it.");
                  }}
                  sendLabel="Put in the composer"
                  controls={
                    <div className="flex flex-wrap gap-2">
                      <Select value={tone} onValueChange={(value) => setTone(value as AiTone)}>
                        <SelectTrigger className="h-9 w-[11rem]" aria-label="Tone">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="friendly">Friendly reminder</SelectItem>
                          <SelectItem value="firm">Firm</SelectItem>
                          <SelectItem value="final">Final notice</SelectItem>
                        </SelectContent>
                      </Select>

                      <Select
                        value={language}
                        onValueChange={(value) => setLanguage(value as AiLanguage)}
                      >
                        <SelectTrigger className="h-9 w-[10rem]" aria-label="Language">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="english">English</SelectItem>
                          <SelectItem value="pidgin">Pidgin</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  }
                />
              ) : null}
            </div>

            <aside className="space-y-4">
              <section className="rounded-xl border border-border bg-card p-4 shadow-plate">
                <h2 className="mb-3 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  In this thread
                </h2>
                <ul className="space-y-3">
                  {data.participants.map((participant) => (
                    <li key={participant.id} className="flex items-start gap-2.5">
                      <Avatar className="h-8 w-8 shrink-0">
                        {participant.avatarUrl ? (
                          <AvatarImage src={participant.avatarUrl} alt="" />
                        ) : null}
                        <AvatarFallback className="text-[0.7rem]">
                          {initials(participant.name ?? "?")}
                        </AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <div className="truncate text-sm">{participant.name ?? "Unknown"}</div>
                        <div className="truncate text-xs capitalize text-muted-foreground">
                          {participant.role}
                          {participant.email ? ` · ${participant.email}` : ""}
                        </div>
                        {participant.lastReadAt ? (
                          <div className="mt-0.5 inline-flex items-center gap-1 text-[0.7rem] text-muted-foreground">
                            <CheckCheck className="h-3 w-3" aria-hidden />
                            Read {new Date(participant.lastReadAt).toLocaleDateString("en-GB")}
                          </div>
                        ) : (
                          <div className="mt-0.5 text-[0.7rem] text-muted-foreground">
                            Not opened yet
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>

              <section className="rounded-xl border border-border bg-card p-4 shadow-plate">
                <h2 className="mb-3 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  About
                </h2>
                <div className="space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Status</span>
                    <Pill tone={conversation.status === "open" ? "paid" : "muted"}>
                      {conversation.status}
                    </Pill>
                  </div>

                  {conversation.tenancyId ? (
                    <Link
                      to="/app/tenancies/$tenancyId"
                      params={{ tenancyId: conversation.tenancyId }}
                      className="focus-ringed block text-sm text-primary hover:underline"
                    >
                      Open the tenancy
                    </Link>
                  ) : null}

                  {conversation.workOrderId ? (
                    <Link
                      to="/app/maintenance/$workOrderId"
                      params={{ workOrderId: conversation.workOrderId }}
                      className="focus-ringed block text-sm text-primary hover:underline"
                    >
                      Open the work order
                      {conversation.workOrderReference
                        ? ` (${conversation.workOrderReference})`
                        : ""}
                    </Link>
                  ) : null}

                  {conversation.applicationId ? (
                    <Link
                      to="/app/applications/$applicationId"
                      params={{ applicationId: conversation.applicationId }}
                      className="focus-ringed block text-sm text-primary hover:underline"
                    >
                      Open the application
                    </Link>
                  ) : null}

                  {conversation.propertyId ? (
                    <Link
                      to="/app/properties/$propertyId"
                      params={{ propertyId: conversation.propertyId }}
                      className="focus-ringed block text-sm text-primary hover:underline"
                    >
                      Open the property
                    </Link>
                  ) : null}
                </div>

                {canSend ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="mt-4 w-full"
                    disabled={setStatus.isPending}
                    onClick={() =>
                      setStatus.mutate({
                        conversationId,
                        status: conversation.status === "open" ? "closed" : "open",
                      })
                    }
                  >
                    <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                    {conversation.status === "open" ? "Close thread" : "Reopen thread"}
                  </Button>
                ) : null}
              </section>
            </aside>
          </div>
        ) : null}
      </QueryState>
    </AppShell>
  );
}
