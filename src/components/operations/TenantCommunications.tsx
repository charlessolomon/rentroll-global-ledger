import { useState } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Mail,
  MessageCircle,
  Phone,
  Smartphone,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Pill } from "@/components/kit/Pill";
import { describeApiError } from "@/lib/form-errors";
import { useLogWorkOrderContact, type WorkOrderCommunication } from "@/lib/queries";

const CHANNEL_LABEL: Record<string, string> = {
  phone: "Phone call",
  whatsapp: "WhatsApp",
  sms: "SMS",
  email: "Email",
  in_person: "In person",
  in_app: "In app",
};

const CHANNEL_ICON: Record<string, typeof Phone> = {
  phone: Phone,
  whatsapp: MessageCircle,
  sms: Smartphone,
  email: Mail,
  in_person: UserRound,
  in_app: MessageCircle,
};

const STATE_LABEL: Record<string, { label: string; tone: "paid" | "due" | "overdue" | "muted" }> = {
  sent: { label: "Sent", tone: "paid" },
  queued: { label: "Queued", tone: "due" },
  sending: { label: "Sending", tone: "due" },
  failed: { label: "Failed", tone: "overdue" },
  suppressed: { label: "Suppressed", tone: "muted" },
};

function nowLocal(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 16);
}

export function TenantCommunications({
  workOrderId,
  communications,
  canLog,
}: {
  workOrderId: string;
  communications: WorkOrderCommunication[];
  canLog: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [channel, setChannel] = useState<"phone" | "whatsapp" | "sms" | "email" | "in_person">(
    "phone",
  );
  const [direction, setDirection] = useState<"outbound" | "inbound">("outbound");
  const [contactedAt, setContactedAt] = useState(nowLocal);
  const [summary, setSummary] = useState("");
  const mutation = useLogWorkOrderContact();

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const at = new Date(contactedAt);
    if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + 60_000) {
      toast.error("The contact time must be now or earlier.");
      return;
    }
    try {
      await mutation.mutateAsync({
        workOrderId,
        channel,
        direction,
        contactedAt: at.toISOString(),
        summary: summary.trim(),
      });
      toast.success("Contact logged.");
      setAdding(false);
      setSummary("");
      setContactedAt(nowLocal());
    } catch (cause) {
      toast.error("The contact was not logged", { description: describeApiError(cause) });
    }
  }

  return (
    <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display text-sm font-semibold">Tenant communications</h3>
        {canLog && !adding ? (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            Log a contact
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">
        Automatic status updates and every call or message logged by staff, with dates.
      </p>

      {adding ? (
        <form onSubmit={submit} className="mt-4 space-y-3 rounded-lg border border-border p-3">
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor="contact-channel" className="text-xs">
                Channel
              </Label>
              <Select value={channel} onValueChange={(next) => setChannel(next as typeof channel)}>
                <SelectTrigger id="contact-channel">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="phone">Phone call</SelectItem>
                  <SelectItem value="whatsapp">WhatsApp</SelectItem>
                  <SelectItem value="sms">SMS</SelectItem>
                  <SelectItem value="email">Email</SelectItem>
                  <SelectItem value="in_person">In person</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="contact-direction" className="text-xs">
                Direction
              </Label>
              <Select
                value={direction}
                onValueChange={(next) => setDirection(next as typeof direction)}
              >
                <SelectTrigger id="contact-direction">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="outbound">We contacted them</SelectItem>
                  <SelectItem value="inbound">They contacted us</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="contact-at" className="text-xs">
              When
            </Label>
            <Input
              id="contact-at"
              type="datetime-local"
              required
              max={nowLocal()}
              value={contactedAt}
              onChange={(event) => setContactedAt(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="contact-summary" className="text-xs">
              What was said
            </Label>
            <Textarea
              id="contact-summary"
              rows={3}
              required
              maxLength={2000}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              placeholder="Told the tenant the plumber will come Thursday morning."
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!summary.trim() || mutation.isPending}>
              {mutation.isPending ? "Saving…" : "Save"}
            </Button>
          </div>
        </form>
      ) : null}

      {communications.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground">Nothing sent or logged yet.</p>
      ) : (
        <ol className="mt-4 space-y-3">
          {communications.map((entry) => {
            const Icon = CHANNEL_ICON[entry.channel] ?? MessageCircle;
            const Arrow = entry.direction === "inbound" ? ArrowDownLeft : ArrowUpRight;
            const state = entry.state ? STATE_LABEL[entry.state] : null;
            return (
              <li key={`${entry.kind}-${entry.id}`} className="flex gap-3 text-sm">
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted">
                  <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <Arrow className="h-3 w-3" aria-hidden />
                    <span className="font-medium text-foreground">
                      {CHANNEL_LABEL[entry.channel] ?? entry.channel}
                    </span>
                    <span>
                      {new Date(entry.at).toLocaleString(undefined, {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </span>
                    {entry.kind === "notification" ? <span>· automatic</span> : null}
                    {entry.byName ? <span>· {entry.byName}</span> : null}
                    {entry.destination ? <span>· {entry.destination}</span> : null}
                    {state ? <Pill tone={state.tone}>{state.label}</Pill> : null}
                  </div>
                  <p className="mt-0.5 break-words">{entry.summary}</p>
                  {entry.error ? <p className="text-xs text-overdue">{entry.error}</p> : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
