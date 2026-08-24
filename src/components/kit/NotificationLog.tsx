import { useState } from "react";
import { AlertTriangle, Clock, Mail, MessageSquare, Send, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/kit/Pill";
import { Skeleton } from "@/components/ui/skeleton";
import { useCan } from "@/lib/session-context";
import { useNotifications, useRetryNotification, type NotificationRow } from "@/lib/queries";

/**
 * WHAT WE SENT ABOUT THIS RECORD.
 *
 * Dropped onto a tenancy, a work order or an application. It answers the one
 * question that actually gets asked in a dispute — "did you tell me?" — with a
 * date, a channel and an address rather than an assurance.
 *
 * QUEUED ROWS ARE SHOWN. Annual rent schedules its 90/60/30/7-day reminders
 * months in advance, and seeing "queued for 12 October" is how an agent knows
 * the ladder is set up correctly while there is still time to fix it. A log
 * that only showed what had already gone out would hide the useful half.
 *
 * FAILURES ARE SHOWN LOUDEST. A reminder ladder that has quietly stopped
 * working is worse than one that never existed, because the agency believes the
 * tenant was warned.
 */

const CHANNEL_ICON: Record<NotificationRow["channel"], typeof Mail> = {
  email: Mail,
  sms: Smartphone,
  whatsapp: Smartphone,
  in_app: MessageSquare,
};

const STATE_TONE: Record<NotificationRow["state"], "paid" | "due" | "overdue" | "muted"> = {
  sent: "paid",
  queued: "due",
  sending: "due",
  failed: "overdue",
  suppressed: "muted",
};

/** 'rent_due_90' reads as "Rent due — 90 days before". */
function alertLabel(key: string): string {
  const ladder = /^(.*)_(\d+)$/.exec(key);
  const base = (ladder?.[1] ?? key).replace(/_/g, " ");
  const readable = base.charAt(0).toUpperCase() + base.slice(1);
  return ladder?.[2] ? `${readable} — ${ladder[2]} days before` : readable;
}

export function NotificationLog({
  subjectType,
  subjectId,
  title = "Notifications",
  limit = 8,
}: {
  subjectType: string;
  subjectId: string;
  title?: string;
  limit?: number;
}) {
  const canRead = useCan("tenancy.view");
  const canRetry = useCan("org.settings");
  const [expanded, setExpanded] = useState(false);

  const { data, isLoading, error } = useNotifications({ subjectType, subjectId });
  const retry = useRetryNotification();

  // A role that cannot read the record cannot read what was sent about it. The
  // API says the same thing; this only avoids rendering a card that will fail.
  if (!canRead) return null;

  const notifications = data?.notifications ?? [];
  const shown = expanded ? notifications : notifications.slice(0, limit);
  const failedCount = notifications.filter((row) => row.state === "failed").length;

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="mb-3 flex items-start justify-between gap-3">
        <h3 className="font-display text-sm font-semibold">{title}</h3>
        {failedCount > 0 ? (
          <Pill tone="overdue">
            <AlertTriangle className="h-3 w-3" aria-hidden />
            {failedCount} failed
          </Pill>
        ) : null}
      </div>

      {isLoading ? (
        <Skeleton className="h-16 w-full rounded-lg" />
      ) : error ? (
        <p className="text-sm text-muted-foreground">The log could not be loaded.</p>
      ) : notifications.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing has been sent about this yet. Reminders appear here as soon as they are scheduled,
          not only once they go out.
        </p>
      ) : (
        <>
          <ul className="divide-y divide-border">
            {shown.map((notification) => {
              const Icon = CHANNEL_ICON[notification.channel] ?? Mail;
              const when = notification.sentAt ?? notification.scheduledFor;

              return (
                <li key={notification.id} className="py-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-medium">
                          {alertLabel(notification.alertKey)}
                        </span>
                        <Pill tone={STATE_TONE[notification.state]}>{notification.state}</Pill>
                      </div>

                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <Icon className="h-3 w-3" aria-hidden />
                          {notification.destination}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          {notification.sentAt ? (
                            <Send className="h-3 w-3" aria-hidden />
                          ) : (
                            <Clock className="h-3 w-3" aria-hidden />
                          )}
                          {notification.sentAt ? "Sent" : "Queued for"}{" "}
                          {new Date(when).toLocaleDateString("en-GB", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </span>
                        {notification.partyName ? <span>· {notification.partyName}</span> : null}
                      </div>

                      {notification.lastError ? (
                        <p className="mt-1 text-xs text-overdue">
                          {notification.lastError}
                          {notification.attempts > 0 ? ` (${notification.attempts} attempts)` : ""}
                        </p>
                      ) : null}
                    </div>

                    {notification.state === "failed" && canRetry ? (
                      <Button
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        disabled={retry.isPending}
                        onClick={() =>
                          retry.mutate(
                            { notificationId: notification.id },
                            {
                              onSuccess: () => toast.success("Back in the queue."),
                              onError: (retryError) => toast.error(retryError.message),
                            },
                          )
                        }
                      >
                        Retry
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>

          {notifications.length > limit ? (
            <Button
              variant="ghost"
              size="sm"
              className="mt-2 w-full"
              onClick={() => setExpanded((current) => !current)}
            >
              {expanded ? "Show fewer" : `Show all ${notifications.length}`}
            </Button>
          ) : null}
        </>
      )}
    </section>
  );
}
