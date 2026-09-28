import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Inbox, Mail, Paperclip } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { describeApiError } from "@/lib/form-errors";
import {
  useConvertInboundApplication,
  useDismissInboundApplication,
  useInboundApplications,
  useProperties,
  useProperty,
  useSignedMedia,
  type InboundApplicationEmail,
} from "@/lib/queries";

export function InboundApplications() {
  const { data } = useInboundApplications("new");
  const [converting, setConverting] = useState<InboundApplicationEmail | null>(null);
  const dismiss = useDismissInboundApplication();

  if (!data?.available || data.emails.length === 0) return null;

  return (
    <section className="mb-6 rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="flex items-center gap-2">
        <Inbox className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="font-display text-base font-semibold">From your application inbox</h2>
        <span className="rounded-full bg-due-soft px-2 py-0.5 text-xs font-medium text-due">
          {data.emails.length} new
        </span>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        Emails sent to your application address. Turn one into an application, or dismiss it.
      </p>

      <ul className="mt-4 divide-y divide-border">
        {data.emails.map((email) => (
          <li key={email.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Mail className="h-4 w-4 text-muted-foreground" aria-hidden />
                <span className="truncate">{email.fromName ?? email.fromAddress}</span>
                {email.fromName ? (
                  <span className="truncate text-xs font-normal text-muted-foreground">
                    {email.fromAddress}
                  </span>
                ) : null}
              </div>
              <div className="mt-0.5 truncate text-sm">{email.subject || "(no subject)"}</div>
              <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{email.body}</p>
              <div className="mt-1 flex items-center gap-3 text-xs text-muted-foreground">
                <span>
                  {new Date(email.receivedAt).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
                {email.attachmentPaths.length > 0 ? (
                  <span className="flex items-center gap-1">
                    <Paperclip className="h-3 w-3" aria-hidden />
                    {email.attachmentPaths.length} attachment
                    {email.attachmentPaths.length === 1 ? "" : "s"}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="flex shrink-0 gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={dismiss.isPending}
                onClick={() =>
                  dismiss.mutate(
                    { emailId: email.id },
                    {
                      onSuccess: () => toast.success("Email dismissed."),
                      onError: (cause) =>
                        toast.error("Could not dismiss", { description: describeApiError(cause) }),
                    },
                  )
                }
              >
                Dismiss
              </Button>
              <Button size="sm" onClick={() => setConverting(email)}>
                Create application
              </Button>
            </div>
          </li>
        ))}
      </ul>

      {converting ? <ConvertDialog email={converting} onClose={() => setConverting(null)} /> : null}
    </section>
  );
}

function ConvertDialog({
  email,
  onClose,
}: {
  email: InboundApplicationEmail;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { data: propertyData } = useProperties();
  const [propertyId, setPropertyId] = useState("");
  const [unitId, setUnitId] = useState("");
  const [name, setName] = useState(email.fromName ?? "");
  const [phone, setPhone] = useState("");
  const { data: propertyDetail } = useProperty(propertyId || undefined);
  const convert = useConvertInboundApplication();
  const { resolve } = useSignedMedia(email.attachmentPaths);

  const units = propertyDetail?.units ?? [];

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    try {
      const result = await convert.mutateAsync({
        emailId: email.id,
        propertyId,
        name: name.trim(),
        ...(unitId ? { unitId } : {}),
        ...(phone.trim() ? { phone: phone.trim() } : {}),
      });
      toast.success("Application created from the email.");
      onClose();
      void navigate({
        to: "/app/applications/$applicationId",
        params: { applicationId: result.applicationId },
      });
    } catch (cause) {
      toast.error("The application was not created", { description: describeApiError(cause) });
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Create an application from this email</DialogTitle>
          <DialogDescription>
            The applicant is added to Contacts as one record. They still complete the full
            application form; send them the property's link from the application.
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-40 overflow-y-auto rounded-md border border-border bg-muted/40 p-3 text-sm whitespace-pre-wrap">
          <div className="mb-1 font-medium">{email.subject || "(no subject)"}</div>
          {email.body || "(empty message)"}
        </div>
        {email.attachmentPaths.length > 0 ? (
          <ul className="flex flex-wrap gap-2 text-xs">
            {email.attachmentPaths.map((path, index) => {
              const url = resolve(path);
              return (
                <li key={path}>
                  {url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      className="focus-ringed inline-flex items-center gap-1 rounded border border-border px-2 py-1 hover:bg-muted"
                    >
                      <Paperclip className="h-3 w-3" aria-hidden /> Attachment {index + 1}
                    </a>
                  ) : (
                    <span className="text-muted-foreground">Attachment {index + 1}</span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}

        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="convert-name">Applicant name</Label>
              <Input
                id="convert-name"
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="convert-phone">Phone (optional)</Label>
              <Input
                id="convert-phone"
                inputMode="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="+234…"
              />
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="convert-property">Property</Label>
              <Select
                value={propertyId}
                onValueChange={(next) => {
                  setPropertyId(next);
                  setUnitId("");
                }}
              >
                <SelectTrigger id="convert-property">
                  <SelectValue placeholder="Choose a property" />
                </SelectTrigger>
                <SelectContent>
                  {(propertyData?.properties ?? []).map((property) => (
                    <SelectItem key={property.id} value={property.id}>
                      {property.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="convert-unit">Unit (optional)</Label>
              <Select value={unitId} onValueChange={setUnitId} disabled={units.length === 0}>
                <SelectTrigger id="convert-unit">
                  <SelectValue placeholder={propertyId ? "Any unit" : "Choose a property first"} />
                </SelectTrigger>
                <SelectContent>
                  {units.map((unit) => (
                    <SelectItem key={unit.id} value={unit.id}>
                      {unit.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!propertyId || !name.trim() || convert.isPending}>
              {convert.isPending ? "Creating…" : "Create application"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
