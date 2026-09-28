import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Mail, PenSquare, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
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
import { describeApiError } from "@/lib/form-errors";
import { useStartConversation, useTenancies } from "@/lib/queries";

export function NewMessageDialog() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [tenancyId, setTenancyId] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sms, setSms] = useState(false);
  const { data } = useTenancies();
  const start = useStartConversation();

  const tenancies = (data?.tenancies ?? []).filter((row) => row.status !== "cancelled");
  const chosen = tenancies.find((row) => row.id === tenancyId);

  function reset() {
    setTenancyId("");
    setSubject("");
    setBody("");
    setSms(false);
    start.reset();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!chosen) return;
    try {
      const result = await start.mutateAsync({
        kind: "tenancy",
        tenancyId: chosen.id,
        subject: subject.trim(),
        body: body.trim(),
        channel: sms ? "sms" : "in_app",
        sms,
      });
      toast.success(`Message sent to ${chosen.tenantName}.`);
      setOpen(false);
      reset();
      void navigate({
        to: "/app/messages/$conversationId",
        params: { conversationId: result.id },
      });
    } catch (cause) {
      toast.error("The message was not sent", { description: describeApiError(cause) });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" className="gap-1.5">
          <PenSquare className="h-4 w-4" aria-hidden /> New message
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Message a tenant</DialogTitle>
          <DialogDescription>
            Starts a conversation the tenant sees in their portal. They are also emailed a copy.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="new-message-tenant">To</Label>
            <Select value={tenancyId} onValueChange={setTenancyId}>
              <SelectTrigger id="new-message-tenant">
                <SelectValue placeholder="Choose a tenant" />
              </SelectTrigger>
              <SelectContent>
                {tenancies.map((row) => (
                  <SelectItem key={row.id} value={row.id}>
                    {row.tenantName} · {row.propertyName} {row.unitLabel}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-message-subject">Subject</Label>
            <Input
              id="new-message-subject"
              required
              maxLength={200}
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="Water supply this weekend"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-message-body">Message</Label>
            <Textarea
              id="new-message-body"
              required
              rows={5}
              maxLength={8000}
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={sms}
              onChange={(event) => setSms(event.target.checked)}
              className="h-4 w-4 accent-primary"
            />
            <Smartphone className="h-4 w-4 text-muted-foreground" aria-hidden />
            Also send as an SMS text to the tenant&apos;s phone
          </label>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Mail className="h-3.5 w-3.5" aria-hidden />
            Emailed automatically when the tenant has an email address on file.
          </p>
          <DialogFooter>
            <Button
              type="submit"
              disabled={!chosen || !subject.trim() || !body.trim() || start.isPending}
            >
              {start.isPending ? "Sending…" : "Send"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
