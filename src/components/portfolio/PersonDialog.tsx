import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useCreateParty, type PartyStage } from "@/lib/queries";
import { describeApiError } from "@/lib/form-errors";

/**
 * ADDING A PERSON.
 *
 * ONE PERSON RECORD THROUGHOUT. The stage chosen here is a starting point, not
 * a type: the same row becomes a prospect, then a tenant, and may separately be
 * an owner. Nothing on this form creates a second record for someone who
 * already exists, and nothing here creates a login.
 *
 * The email-or-phone rule is enforced in three places — this form, the API and
 * a check constraint — because a person with neither cannot be sent a receipt,
 * a rent reminder or an adverse action notice, and discovering that at the
 * moment you need to send one is too late.
 */

const STAGES: Array<{ value: PartyStage; label: string; hint: string }> = [
  { value: "prospect", label: "Prospect", hint: "Someone you are talking to" },
  { value: "tenant", label: "Tenant", hint: "Lives in one of your units" },
  { value: "owner", label: "Owner", hint: "Owns a property you manage" },
  { value: "vendor", label: "Vendor", hint: "Does work on your properties" },
  { value: "applicant", label: "Applicant", hint: "Has applied for a unit" },
];

export function PersonDialog({
  open,
  onOpenChange,
  defaultStage = "prospect",
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultStage?: PartyStage;
  onCreated?: (id: string) => void;
}) {
  const create = useCreateParty();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [stage, setStage] = useState<PartyStage>(defaultStage);
  const [country, setCountry] = useState<"NG" | "US" | "">("");
  const [reportingCurrency, setReportingCurrency] = useState<"NGN" | "USD" | "">("");
  const [employer, setEmployer] = useState("");

  const contactable = email.trim() !== "" || phone.trim() !== "";
  const complete = name.trim() !== "" && contactable;

  const save = () => {
    create.mutate(
      {
        name: name.trim(),
        stage,
        ...(email.trim() === "" ? {} : { email: email.trim() }),
        ...(phone.trim() === "" ? {} : { phone: phone.trim() }),
        ...(country === "" ? {} : { country }),
        ...(reportingCurrency === "" ? {} : { reportingCurrency }),
        ...(employer.trim() === "" ? {} : { employer: employer.trim() }),
      },
      {
        onSuccess: (result) => {
          toast.success(`${name.trim()} added.`);
          onOpenChange(false);
          onCreated?.(result.id);
          setName("");
          setEmail("");
          setPhone("");
          setEmployer("");
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a person</DialogTitle>
          <DialogDescription>
            One record per person. If they later rent from you as well as owning, this is still the
            same record — nothing needs re-entering.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="person-name">Full name</Label>
            <Input
              id="person-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Chika Okoye"
              maxLength={200}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="person-email">Email</Label>
              <Input
                id="person-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="chika@example.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="person-phone">Phone</Label>
              <Input
                id="person-phone"
                type="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="+234 801 234 5678"
              />
            </div>
          </div>

          {!contactable ? (
            <p className="text-xs text-muted-foreground">
              An email address or a phone number is needed — without one this person cannot be sent
              a receipt, a rent reminder or a notice.
            </p>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="person-stage">They are</Label>
            <Select value={stage} onValueChange={(value) => setStage(value as PartyStage)}>
              <SelectTrigger id="person-stage">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STAGES.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label} — {option.hint}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Owners get the cross-border pair. A US-based landlord with a Lagos
              flat reads their statement in dollars, with the naira figure and
              the rate beneath it — which needs a reporting currency on file. */}
          {stage === "owner" ? (
            <div className="grid gap-4 rounded-lg border border-border bg-surface p-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="person-country">Based in</Label>
                <Select
                  value={country}
                  onValueChange={(value) => {
                    const next = value as "NG" | "US";
                    setCountry(next);
                    if (reportingCurrency === "") {
                      setReportingCurrency(next === "NG" ? "NGN" : "USD");
                    }
                  }}
                >
                  <SelectTrigger id="person-country">
                    <SelectValue placeholder="Choose" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NG">Nigeria</SelectItem>
                    <SelectItem value="US">United States</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="person-currency">Reports in</Label>
                <Select
                  value={reportingCurrency}
                  onValueChange={(value) => setReportingCurrency(value as "NGN" | "USD")}
                >
                  <SelectTrigger id="person-currency">
                    <SelectValue placeholder="Choose" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NGN">Naira</SelectItem>
                    <SelectItem value="USD">Dollars</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Their statement headline currency. The operating figure and the rate always sit
                  beneath it.
                </p>
              </div>
            </div>
          ) : null}

          {stage === "tenant" || stage === "applicant" || stage === "prospect" ? (
            <div className="space-y-1.5">
              <Label htmlFor="person-employer">Employer</Label>
              <Input
                id="person-employer"
                value={employer}
                onChange={(event) => setEmployer(event.target.value)}
                placeholder="Gulfstream Logistics"
                maxLength={200}
              />
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!complete || create.isPending}>
            {create.isPending ? "Saving…" : "Add person"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
