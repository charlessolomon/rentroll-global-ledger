import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Building2, Plus, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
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
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { describeApiError } from "@/lib/form-errors";
import { formatDate } from "@/lib/portfolio";
import {
  useCreateOrganisation,
  useJurisdictions,
  usePlatformAudit,
  usePlatformOrganisations,
  usePlatformStatus,
} from "@/lib/queries";

export const Route = createFileRoute("/app/platform")({
  head: () => ({
    meta: [
      { title: "Platform | Rentroll" },
      {
        name: "description",
        content: "Customer organisations on this deployment, and the platform audit trail.",
      },
    ],
  }),
  component: PlatformPage,
});

function PlatformPage() {
  const { data: status, isLoading: statusLoading } = usePlatformStatus();
  const isPlatformAdmin = status?.platformAdmin === true;

  const { data, isLoading, error, refetch } = usePlatformOrganisations(isPlatformAdmin);
  const { data: auditData } = usePlatformAudit(isPlatformAdmin);

  const organisations = data?.organisations ?? [];

  if (!statusLoading && !isPlatformAdmin) {
    return (
      <AppShell title="Platform">
        <EmptyState
          icon={<ShieldAlert className="h-7 w-7" />}
          title="Not a platform owner"
          body="This area administers the customer organisations on this deployment. It is granted with a script that holds direct database credentials, never from inside the app."
        />
      </AppShell>
    );
  }

  return (
    <AppShell
      title="Platform"
      subtitle={
        isLoading
          ? "Loading…"
          : `${organisations.length} organisation${organisations.length === 1 ? "" : "s"}`
      }
      actions={isPlatformAdmin ? <CreateOrganisationDialog /> : null}
    >
      <div className="mb-5 rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground shadow-plate">
        This area creates and lists organisations. It shows no property, tenancy, person, payment,
        message or document belonging to any of them — those stay governed by membership, and a
        platform owner holds none.
      </div>

      <QueryState
        isLoading={isLoading || statusLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<TableSkeleton rows={4} />}
        isEmpty={organisations.length === 0}
        empty={
          <EmptyState
            icon={<Building2 className="h-7 w-7" />}
            title="No organisations yet"
            body="Create the first one. Its administrator is invited by email and signs in from the ordinary sign-in screen."
            action={<CreateOrganisationDialog />}
          />
        }
      >
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-plate">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Organisation</TableHead>
                <TableHead>Where</TableHead>
                <TableHead className="text-right">Members</TableHead>
                <TableHead className="text-right">Properties</TableHead>
                <TableHead className="text-right">Live tenancies</TableHead>
                <TableHead>Licence</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {organisations.map((organisation) => (
                <TableRow key={organisation.id}>
                  <TableCell>
                    <div className="font-medium">{organisation.name}</div>
                    <div className="text-xs text-muted-foreground">{organisation.slug}</div>
                  </TableCell>
                  <TableCell className="text-sm">
                    {organisation.country}
                    <span className="block text-xs text-muted-foreground">
                      {organisation.jurisdictions.join(" · ")}
                    </span>
                  </TableCell>
                  <TableCell className="tabular text-right text-sm">
                    {organisation.memberCount}
                  </TableCell>
                  <TableCell className="tabular text-right text-sm">
                    {organisation.propertyCount}
                  </TableCell>
                  <TableCell className="tabular text-right text-sm">
                    {organisation.tenancyCount}
                  </TableCell>
                  <TableCell className="text-sm">
                    {organisation.licenceExpiresOn ? (
                      <>
                        <span className="tabular">{formatDate(organisation.licenceExpiresOn)}</span>
                        <span className="block text-xs text-muted-foreground">
                          {organisation.licenceNumber ?? ""}
                        </span>
                      </>
                    ) : (
                      <Pill tone="muted">None recorded</Pill>
                    )}
                  </TableCell>
                  <TableCell className="tabular text-sm">
                    {formatDate(organisation.createdAt.slice(0, 10))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </QueryState>

      {auditData && auditData.entries.length > 0 ? (
        <section className="mt-6 rounded-xl border border-border bg-card p-5 shadow-plate">
          <SectionHeading
            title="Platform audit"
            description="Every action taken from this area, append-only"
          />
          <ul className="divide-y divide-border">
            {auditData.entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap justify-between gap-2 py-2.5 text-sm">
                <span>
                  <span className="font-medium">{entry.action.replace(/[._]/g, " ")}</span>
                  {entry.organisationName ? (
                    <span className="text-muted-foreground"> · {entry.organisationName}</span>
                  ) : null}
                </span>
                <span className="text-xs text-muted-foreground">
                  {entry.actorName ? `${entry.actorName} · ` : ""}
                  {new Date(entry.occurredAt).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </AppShell>
  );
}

function CreateOrganisationDialog() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [legalName, setLegalName] = useState("");
  const [country, setCountry] = useState<"NG" | "US">("NG");
  const [currency, setCurrency] = useState<"NGN" | "USD">("NGN");
  const [codes, setCodes] = useState<string[]>([]);
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [supportEmail, setSupportEmail] = useState("");

  const { data: jurisdictionData } = useJurisdictions();
  const create = useCreateOrganisation();

  const available = (jurisdictionData?.jurisdictions ?? []).filter(
    (jurisdiction) => jurisdiction.country === country,
  );

  function reset() {
    setName("");
    setLegalName("");
    setCountry("NG");
    setCurrency("NGN");
    setCodes([]);
    setAdminName("");
    setAdminEmail("");
    setSupportEmail("");
    create.reset();
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    try {
      const result = await create.mutateAsync({
        name: name.trim(),
        ...(legalName.trim() ? { legalName: legalName.trim() } : {}),
        country,
        reportingCurrency: currency,
        jurisdictions: codes,
        ...(supportEmail.trim() ? { supportEmail: supportEmail.trim() } : {}),
        adminName: adminName.trim(),
        adminEmail: adminEmail.trim(),
      });
      toast.success(
        result.invitationSent
          ? `${name} created. ${adminEmail} has been invited by email.`
          : `${name} created and linked to the existing account ${adminEmail}.`,
      );
      setOpen(false);
      reset();
    } catch (cause) {
      toast.error("The organisation was not created", { description: describeApiError(cause) });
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
          <Plus className="h-4 w-4" aria-hidden /> New organisation
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Create an organisation</DialogTitle>
          <DialogDescription>
            It starts genuinely empty. The administrator you name is invited by email and can then
            add properties and invite colleagues.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="org-name">Name</Label>
              <Input
                id="org-name"
                required
                minLength={2}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Ashgrove Estates"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-legal">Legal name (optional)</Label>
              <Input
                id="org-legal"
                value={legalName}
                onChange={(event) => setLegalName(event.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="org-country">Country</Label>
              <Select
                value={country}
                onValueChange={(next) => {
                  const chosen = next as "NG" | "US";
                  setCountry(chosen);
                  setCurrency(chosen === "NG" ? "NGN" : "USD");
                  setCodes([]);
                }}
              >
                <SelectTrigger id="org-country">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NG">Nigeria</SelectItem>
                  <SelectItem value="US">United States</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-currency">Reporting currency</Label>
              <Select value={currency} onValueChange={(next) => setCurrency(next as "NGN" | "USD")}>
                <SelectTrigger id="org-currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NGN">Naira</SelectItem>
                  <SelectItem value="USD">Dollars</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Jurisdictions it operates in</Label>
            <div className="flex flex-wrap gap-2">
              {available.map((jurisdiction) => {
                const selected = codes.includes(jurisdiction.code);
                return (
                  <button
                    key={jurisdiction.code}
                    type="button"
                    onClick={() =>
                      setCodes((current) =>
                        selected
                          ? current.filter((code) => code !== jurisdiction.code)
                          : [...current, jurisdiction.code],
                      )
                    }
                    className={
                      selected
                        ? "focus-ringed rounded-md border border-primary bg-primary px-3 py-2 text-sm text-primary-foreground"
                        : "focus-ringed rounded-md border border-border px-3 py-2 text-sm hover:bg-muted"
                    }
                  >
                    {jurisdiction.label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              Only these are enabled for them. A Lagos agency never sees an FCRA screen.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="org-admin-name">First administrator</Label>
              <Input
                id="org-admin-name"
                required
                minLength={2}
                value={adminName}
                onChange={(event) => setAdminName(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="org-admin-email">Their email</Label>
              <Input
                id="org-admin-email"
                type="email"
                required
                value={adminEmail}
                onChange={(event) => setAdminEmail(event.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="org-support">Support email shown to their tenants (optional)</Label>
            <Input
              id="org-support"
              type="email"
              value={supportEmail}
              onChange={(event) => setSupportEmail(event.target.value)}
            />
          </div>

          <DialogFooter>
            <Button
              type="submit"
              disabled={
                !name.trim() ||
                !adminName.trim() ||
                !adminEmail.trim() ||
                codes.length === 0 ||
                create.isPending
              }
            >
              {create.isPending ? "Creating…" : "Create organisation"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
