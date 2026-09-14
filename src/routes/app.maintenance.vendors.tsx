import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, HardHat, Mail, Phone, Plus } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import { useCan } from "@/lib/session-context";
import { useSaveVendor, useVendorDirectory } from "@/lib/queries";
import { VendorSheet } from "@/components/operations/VendorSheet";
import { formatDecimal } from "@/lib/money";
import { describeApiError } from "@/lib/form-errors";

export const Route = createFileRoute("/app/maintenance/vendors")({
  head: () => ({
    meta: [
      { title: "Vendors | Rentroll" },
      {
        name: "description",
        content: "Your trades directory: who does what, at what rate, and how much work they have.",
      },
    ],
  }),
  component: VendorsPage,
});

/**
 * THE TRADES DIRECTORY.
 *
 * The job counts are DERIVED, never stored — a "jobs completed" counter drifts
 * the first time a work order is reopened, and a directory that overstates
 * someone's record is worse than one that shows none.
 *
 * A vendor is not necessarily a user. Most are a name, a trade and a phone
 * number in a notebook; only the ones who need to see their own assigned jobs
 * get a login. So nothing here creates an account.
 */
function VendorsPage() {
  const canManage = useCan("workorder.close");
  const { data, isLoading, error, refetch } = useVendorDirectory();
  const [openVendorId, setOpenVendorId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const vendors = data?.vendors ?? [];
  const active = vendors.filter((vendor) => vendor.active);

  return (
    <AppShell
      title="Vendors"
      subtitle={isLoading ? "Loading…" : `${active.length} active`}
      actions={
        <>
          <Button asChild variant="ghost" size="sm">
            <Link to="/app/maintenance">
              <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden /> Work orders
            </Link>
          </Button>
          {canManage ? (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Add a vendor
            </Button>
          ) : null}
        </>
      }
    >
      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<TableSkeleton rows={5} />}
        isEmpty={vendors.length === 0}
        empty={
          <EmptyState
            icon={<HardHat className="h-7 w-7" />}
            title="No vendors yet"
            body="Add the trades you use so a job can be assigned to someone the moment it comes in."
            action={
              canManage ? (
                <Button onClick={() => setAdding(true)}>
                  <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Add a vendor
                </Button>
              ) : null
            }
          />
        }
      >
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-plate">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Vendor</TableHead>
                <TableHead>Trade</TableHead>
                <TableHead>Contact</TableHead>
                <TableHead className="text-right">Rate</TableHead>
                <TableHead className="text-right">Jobs</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {vendors.map((vendor) => (
                <TableRow
                  key={vendor.id}
                  onClick={() => setOpenVendorId(vendor.id)}
                  className={`cursor-pointer ${vendor.active ? "" : "opacity-60"}`}
                >
                  <TableCell>
                    <div className="flex items-center gap-2.5">
                      <Avatar className="h-8 w-8">
                        {vendor.avatarUrl ? <AvatarImage src={vendor.avatarUrl} alt="" /> : null}
                        <AvatarFallback>{vendor.name.slice(0, 2)}</AvatarFallback>
                      </Avatar>
                      <span className="font-medium">{vendor.name}</span>
                      {!vendor.active ? <Pill tone="muted">Inactive</Pill> : null}
                    </div>
                  </TableCell>

                  <TableCell className="text-sm">{vendor.trade}</TableCell>

                  <TableCell className="text-sm text-muted-foreground">
                    {vendor.phone ? (
                      <a
                        href={`tel:${vendor.phone}`}
                        className="focus-ringed flex items-center gap-1.5 hover:text-foreground"
                      >
                        <Phone className="h-3 w-3" aria-hidden />
                        {vendor.phone}
                      </a>
                    ) : null}
                    {vendor.email ? (
                      <a
                        href={`mailto:${vendor.email}`}
                        className="focus-ringed flex items-center gap-1.5 hover:text-foreground"
                      >
                        <Mail className="h-3 w-3" aria-hidden />
                        {vendor.email}
                      </a>
                    ) : null}
                    {!vendor.phone && !vendor.email ? "—" : null}
                  </TableCell>

                  <TableCell className="tabular text-right text-sm">
                    {vendor.rate ? (
                      <>
                        {formatDecimal(vendor.rate.amount, vendor.rate.currency)}
                        {vendor.rateUnit ? (
                          <span className="block text-xs text-muted-foreground">
                            per {vendor.rateUnit}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      "—"
                    )}
                  </TableCell>

                  <TableCell className="tabular text-right text-sm">
                    {/* Derived on read. A stored counter would drift the first
                        time a job was reopened. */}
                    {vendor.jobsCompleted} done
                    {vendor.openJobs > 0 ? (
                      <span className="block text-xs text-due">{vendor.openJobs} open</span>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </QueryState>

      {adding ? <VendorDialog open={adding} onOpenChange={setAdding} /> : null}

      <VendorSheet vendorId={openVendorId} onClose={() => setOpenVendorId(null)} />
    </AppShell>
  );
}

function VendorDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const save = useSaveVendor();

  const [name, setName] = useState("");
  const [trade, setTrade] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [rateAmount, setRateAmount] = useState("");
  const [rateCurrency, setRateCurrency] = useState<"NGN" | "USD">("NGN");
  const [rateUnit, setRateUnit] = useState("visit");

  const complete = name.trim() !== "" && trade.trim() !== "";

  const submit = () => {
    save.mutate(
      {
        name: name.trim(),
        trade: trade.trim(),
        ...(phone.trim() === "" ? {} : { phone: phone.trim() }),
        ...(email.trim() === "" ? {} : { email: email.trim() }),
        // The rate and its currency go together or not at all.
        ...(rateAmount.trim() === ""
          ? {}
          : { rateAmount: rateAmount.trim(), rateCurrency, rateUnit: rateUnit.trim() || "visit" }),
      },
      {
        onSuccess: () => {
          toast.success(`${name.trim()} added.`);
          onOpenChange(false);
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a vendor</DialogTitle>
          <DialogDescription>
            A name, a trade and a way to reach them is enough. This does not create a login — add
            one later only if they need to see their own jobs.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="vendor-name">Name</Label>
              <Input
                id="vendor-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Emeka Plumbing"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vendor-trade">Trade</Label>
              <Input
                id="vendor-trade"
                value={trade}
                onChange={(event) => setTrade(event.target.value)}
                placeholder="Plumber"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="vendor-phone">Phone</Label>
              <Input
                id="vendor-phone"
                type="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="+234 801 234 5678"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vendor-email">Email</Label>
              <Input
                id="vendor-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="emeka@example.com"
              />
            </div>
          </div>

          <div className="space-y-1.5 rounded-lg border border-border bg-surface p-4">
            <Label htmlFor="vendor-rate">Typical rate</Label>
            <div className="flex gap-2">
              <Input
                id="vendor-rate"
                value={rateAmount}
                onChange={(event) => setRateAmount(event.target.value.replace(/[^\d.]/g, ""))}
                placeholder="15000"
                inputMode="decimal"
                className="tabular"
              />
              <Select
                value={rateCurrency}
                onValueChange={(value) => setRateCurrency(value as "NGN" | "USD")}
              >
                <SelectTrigger className="w-24" aria-label="Rate currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NGN">NGN</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
              <Select value={rateUnit} onValueChange={setRateUnit}>
                <SelectTrigger className="w-32" aria-label="Rate unit">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="visit">per visit</SelectItem>
                  <SelectItem value="hour">per hour</SelectItem>
                  <SelectItem value="day">per day</SelectItem>
                  <SelectItem value="job">per job</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-muted-foreground">
              Optional, and indicative only — the actual cost is recorded on each job.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!complete || save.isPending}>
            {save.isPending ? "Saving…" : "Add vendor"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
