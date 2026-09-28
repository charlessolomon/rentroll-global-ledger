import { useEffect, useRef, useState } from "react";
import { Mail, MessageSquare, Paperclip, Send, Smartphone, Sparkles } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Pill } from "@/components/kit/Pill";
import { EmptyState } from "@/components/kit/Layout";
import type { ChatMessage, MessageChannel } from "@/lib/queries";
import { cn } from "@/lib/utils";

/**
 * THE THREAD.
 *
 * Used unchanged by staff on a 1440px back office and by a tenant on a phone.
 * That is deliberate: a tenant's reply and an agent's reply are the same kind
 * of thing, and two implementations would drift until one of them lost the
 * AI-drafted mark or the channel label.
 *
 * Three things are visible on every message and none of them is decorative:
 *
 *   WHO — an agency has several staff, and "we told you" is not an answer to
 *   "who told me".
 *
 *   HOW — an in-app message the tenant never opened is not the same as an
 *   SMS to a number that answered. The channel is stated on the bubble.
 *
 *   WHETHER A MODEL WROTE IT — a message that started as an AI draft says so,
 *   and says whether a person changed it. Nobody has to go and read the log to
 *   learn that the reminder they received was generated.
 */

const CHANNEL_META: Record<MessageChannel, { label: string; icon: typeof Mail }> = {
  in_app: { label: "In app", icon: MessageSquare },
  email: { label: "Email", icon: Mail },
  sms: { label: "SMS", icon: Smartphone },
  whatsapp: { label: "WhatsApp", icon: Smartphone },
};

export function MessageThread({
  messages,
  className,
}: {
  messages: ChatMessage[];
  className?: string;
}) {
  const endRef = useRef<HTMLDivElement>(null);
  const count = messages.length;

  // Jump to the newest message when the thread grows. Behaviour is instant on
  // first paint and smooth afterwards, so opening a long thread does not scroll
  // through six months of history in front of the reader.
  const firstPaint = useRef(true);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: firstPaint.current ? "auto" : "smooth" });
    firstPaint.current = false;
  }, [count]);

  if (messages.length === 0) {
    return (
      <EmptyState
        icon={<MessageSquare className="h-6 w-6" />}
        title="Nothing said yet"
        body="Write the first message below. It is kept against this record, so anyone picking it up later can see exactly what was said."
        className={className}
      />
    );
  }

  return (
    <div className={cn("space-y-4", className)}>
      {messages.map((message, index) => {
        const previous = messages[index - 1];
        const showDay = !previous || dayKey(previous.createdAt) !== dayKey(message.createdAt);

        return (
          <div key={message.id}>
            {showDay ? (
              <div className="my-4 flex items-center gap-3">
                <div className="h-px flex-1 bg-border" />
                <span className="text-[0.7rem] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                  {formatDay(message.createdAt)}
                </span>
                <div className="h-px flex-1 bg-border" />
              </div>
            ) : null}

            {message.systemNote ? (
              <p className="text-center text-xs italic text-muted-foreground">{message.body}</p>
            ) : (
              <Bubble message={message} />
            )}
          </div>
        );
      })}
      <div ref={endRef} />
    </div>
  );
}

function Bubble({ message }: { message: ChatMessage }) {
  const channel = CHANNEL_META[message.channel] ?? CHANNEL_META.in_app;
  const ChannelIcon = channel.icon;

  return (
    <div className={cn("flex gap-2.5", message.mine ? "flex-row-reverse" : "flex-row")}>
      <Avatar className="mt-0.5 h-8 w-8 shrink-0">
        {message.authorAvatarUrl ? <AvatarImage src={message.authorAvatarUrl} alt="" /> : null}
        <AvatarFallback className="text-[0.7rem]">
          {initials(message.authorName ?? "?")}
        </AvatarFallback>
      </Avatar>

      <div className={cn("min-w-0 max-w-[min(42rem,80%)]", message.mine && "items-end text-right")}>
        <div
          className={cn(
            "flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-muted-foreground",
            message.mine && "justify-end",
          )}
        >
          <span className="font-medium text-foreground">{message.authorName ?? "Unknown"}</span>
          {!message.authorIsStaff ? <Pill tone="muted">Not staff</Pill> : null}
          <span>{formatTime(message.createdAt)}</span>
        </div>

        <div
          className={cn(
            "mt-1 whitespace-pre-wrap rounded-xl px-3.5 py-2.5 text-left text-sm leading-relaxed",
            message.mine
              ? "bg-primary text-primary-foreground"
              : "border border-border bg-surface text-foreground",
          )}
        >
          {message.body}
        </div>

        <div
          className={cn(
            "mt-1 flex flex-wrap items-center gap-2 text-[0.7rem] text-muted-foreground",
            message.mine && "justify-end",
          )}
        >
          <span className="inline-flex items-center gap-1">
            <ChannelIcon className="h-3 w-3" aria-hidden />
            {channel.label}
          </span>

          {/* Provenance, stated on the message itself. A tenant reading a
              reminder is entitled to know a model drafted it. */}
          {message.fromAiDraft ? (
            <span className="inline-flex items-center gap-1">
              <Sparkles className="h-3 w-3" aria-hidden />
              AI-drafted
              {message.aiDraftEdited === true
                ? ", edited before sending"
                : message.aiDraftEdited === false
                  ? ", sent unedited"
                  : ""}
            </span>
          ) : null}

          {message.attachmentPaths.length > 0 ? (
            <span className="inline-flex items-center gap-1">
              <Paperclip className="h-3 w-3" aria-hidden />
              {message.attachmentPaths.length} attachment
              {message.attachmentPaths.length === 1 ? "" : "s"}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/**
 * The composer.
 *
 * The channel selector is not a preference — it decides whether a copy leaves
 * the building. In-app stays in the thread; email, SMS and WhatsApp queue a
 * copy through the outbox. It is labelled that way rather than as a style
 * choice, because sending a tenant an SMS at 23:00 is a different act from
 * leaving them a note.
 */
export function MessageComposer({
  onSend,
  isSending,
  disabled,
  disabledReason,
  channels = ["in_app", "email", "sms", "whatsapp"],
  defaultChannel = "in_app",
  /** Prefilled by "Draft with AI", carrying the draft id through to the send. */
  draft,
  placeholder = "Write a message",
}: {
  onSend: (input: {
    body: string;
    channel: MessageChannel;
    sms?: boolean;
    aiDraftId?: string;
    aiDraftEdited?: boolean;
  }) => void;
  isSending: boolean;
  disabled?: boolean;
  disabledReason?: string;
  channels?: MessageChannel[];
  defaultChannel?: MessageChannel;
  draft?: { id: string; text: string } | null;
  placeholder?: string;
}) {
  const [body, setBody] = useState("");
  const [channel] = useState<MessageChannel>(defaultChannel);
  const [alsoSms, setAlsoSms] = useState(false);
  const staffMode = channels.length > 1;

  // Held so the send can report honestly whether the agent changed the draft.
  const draftOrigin = useRef<{ id: string; text: string } | null>(null);

  useEffect(() => {
    if (!draft) return;
    setBody(draft.text);
    draftOrigin.current = draft;
  }, [draft]);

  const send = () => {
    const trimmed = body.trim();
    if (trimmed.length === 0) return;

    const origin = draftOrigin.current;
    const fromDraft = origin !== null && trimmed.length > 0;

    onSend({
      body: trimmed,
      channel: staffMode && alsoSms ? "sms" : channel,
      ...(staffMode ? { sms: alsoSms } : {}),
      ...(fromDraft ? { aiDraftId: origin.id, aiDraftEdited: trimmed !== origin.text.trim() } : {}),
    });

    setBody("");
    draftOrigin.current = null;
  };

  if (disabled) {
    return (
      <div className="rounded-xl border border-dashed border-border bg-surface px-4 py-5 text-center text-sm text-muted-foreground">
        {disabledReason ?? "This thread is closed."}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-card p-3 shadow-plate">
      <Textarea
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          // Enter sends, Shift+Enter breaks the line. Standard for a chat
          // surface, and the hint below says so rather than leaving it to be
          // discovered by accident.
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send();
          }
        }}
        rows={3}
        placeholder={placeholder}
        className="resize-y border-0 px-1 py-1 text-sm shadow-none focus-visible:ring-0"
        aria-label="Message"
      />

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        {staffMode ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9">
              <input
                type="checkbox"
                checked={alsoSms}
                onChange={(event) => setAlsoSms(event.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              <Smartphone className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
              Also send as SMS text
            </label>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <Mail className="h-3 w-3" aria-hidden />
              The tenant is emailed a copy automatically
            </span>
          </div>
        ) : (
          <span className="text-xs text-muted-foreground">Your agent sees this in the app</span>
        )}

        <div className="flex items-center gap-2">
          <span className="hidden text-xs text-muted-foreground sm:inline">
            Enter to send, Shift+Enter for a new line
          </span>
          <Button
            size="sm"
            onClick={send}
            disabled={isSending || body.trim().length === 0}
            className="h-11 sm:h-9"
          >
            <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            {isSending ? "Sending…" : "Send"}
          </Button>
        </div>
      </div>
    </div>
  );
}

// --------------------------------------------------------------- formatting

function dayKey(iso: string): string {
  return new Date(iso).toDateString();
}

function formatDay(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);

  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";

  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}
