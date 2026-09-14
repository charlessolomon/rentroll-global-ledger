import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import { Switch } from "@/components/ui/switch";
import { useSession } from "@/lib/session-context";
import {
  useCreateProperty,
  useJurisdictions,
  useUpdateProperty,
  type PropertyType,
} from "@/lib/queries";
import { describeApiError, fieldErrors, labelForField } from "@/lib/form-errors";
import { cn } from "@/lib/utils";

/**
 * ADD OR EDIT A PROPERTY.
 *
 * Two decisions on this form carry more weight than the rest and are labelled
 * accordingly rather than left as bare selects:
 *
 *   THE JURISDICTION decides the fee stack, the compliance checklist and which
 *   government touchpoints appear. It is offered only from the ones the
 *   organisation actually operates in, and it CANNOT BE CHANGED once the
 *   property exists — tenancies already raised under the old rules would
 *   silently reinterpret themselves. On edit the control is replaced by a
 *   read-only line saying so.
 *
 *   THE APPLICATION FEE is per property, set by the agent, and "no fee" is a
 *   first-class choice rather than a zero. That is the product rule, so the
 *   amount field only exists once a fee mode that needs one is chosen.
 */

const PROPERTY_TYPES: Array<{ value: PropertyType; label: string }> = [
  { value: "apartment_block", label: "Apartment block" },
  { value: "detached", label: "Detached house" },
  { value: "terrace", label: "Terrace" },
  { value: "duplex", label: "Duplex" },
  { value: "condo", label: "Condominium" },
  { value: "land", label: "Land" },
];

export interface PropertyDraft {
  id?: string;
  name: string;
  addressLine: string;
  city: string;
  region: string;
  jurisdictionCode: string;
  propertyType: PropertyType;
  description: string;
  yearBuilt: string;
  applicationFeeMode: "none" | "fixed" | "custom";
  applicationFeeAmount: string;
  applicationFeeCurrency: "NGN" | "USD";
  applicationsOpen: boolean;
}

function emptyDraft(jurisdictionCode: string): PropertyDraft {
  return {
    name: "",
    addressLine: "",
    city: "",
    region: "",
    jurisdictionCode,
    propertyType: "apartment_block",
    description: "",
    yearBuilt: "",
    applicationFeeMode: "none",
    applicationFeeAmount: "",
    applicationFeeCurrency: jurisdictionCode.startsWith("NG") ? "NGN" : "USD",
    applicationsOpen: true,
  };
}

export function PropertyDialog({
  open,
  onOpenChange,
  existing,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Absent when adding. Present when editing. */
  existing?: PropertyDraft | undefined;
  onSaved?: (id: string) => void;
}) {
  const { organisation } = useSession();
  const { data: jurisdictionData } = useJurisdictions();
  const create = useCreateProperty();
  const update = useUpdateProperty();

  // Only the jurisdictions this organisation operates in. A Lagos agency must
  // not be able to create a Texas property by scrolling far enough.
  const enabled = organisation?.jurisdictions ?? [];
  const jurisdictions = (jurisdictionData?.jurisdictions ?? []).filter((jurisdiction) =>
    enabled.includes(jurisdiction.code),
  );

  const [draft, setDraft] = useState<PropertyDraft>(existing ?? emptyDraft(enabled[0] ?? "NG-LA"));
  const [errors, setErrors] = useState<Record<string, string>>({});

  const editing = Boolean(existing?.id);
  const pending = create.isPending || update.isPending;
  const set = <K extends keyof PropertyDraft>(key: K, value: PropertyDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key as string];
      return next;
    });
  };

  const onError = (error: unknown) => {
    setErrors(fieldErrors(error));
    toast.error(describeApiError(error));
  };

  /**
   * THE SAME RANGE THE API ENFORCES (1800-2100), checked here too.
   *
   * Not a substitute for the server check — the server is the authority and
   * still rejects out-of-range years — but a round trip to be told "1800 to
   * 2100" is a worse experience than being told before pressing Save.
   */
  const YEAR_MIN = 1800;
  const YEAR_MAX = 2100;
  const yearValue = draft.yearBuilt.trim();
  const yearOutOfRange =
    yearValue !== "" && (Number(yearValue) < YEAR_MIN || Number(yearValue) > YEAR_MAX);
  const yearError =
    errors["yearBuilt"] ??
    (yearOutOfRange ? `Enter a year between ${YEAR_MIN} and ${YEAR_MAX}.` : undefined);

  const complete =
    draft.name.trim() !== "" &&
    draft.addressLine.trim() !== "" &&
    draft.city.trim() !== "" &&
    draft.region.trim() !== "" &&
    draft.jurisdictionCode !== "" &&
    !yearOutOfRange &&
    (draft.applicationFeeMode === "none" || draft.applicationFeeAmount.trim() !== "");

  const save = () => {
    setErrors({});

    const feeFields =
      draft.applicationFeeMode === "none"
        ? { applicationFeeMode: "none" as const }
        : {
            applicationFeeMode: draft.applicationFeeMode,
            applicationFeeAmount: draft.applicationFeeAmount.trim(),
            applicationFeeCurrency: draft.applicationFeeCurrency,
          };

    const common = {
      name: draft.name.trim(),
      addressLine: draft.addressLine.trim(),
      city: draft.city.trim(),
      region: draft.region.trim(),
      propertyType: draft.propertyType,
      description: draft.description.trim(),
      applicationsOpen: draft.applicationsOpen,
      ...(draft.yearBuilt.trim() === "" ? {} : { yearBuilt: Number(draft.yearBuilt) }),
      ...feeFields,
    };

    if (editing && existing?.id) {
      update.mutate(
        { propertyId: existing.id, ...common },
        {
          onSuccess: (result) => {
            toast.success("Property updated.");
            onOpenChange(false);
            onSaved?.(result.id);
          },
          onError,
        },
      );
      return;
    }

    create.mutate(
      { ...common, jurisdictionCode: draft.jurisdictionCode },
      {
        onSuccess: (result) => {
          toast.success("Property added. Add its units next.");
          onOpenChange(false);
          onSaved?.(result.id);
        },
        onError,
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit property" : "Add a property"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "The jurisdiction cannot be changed — it decides the fee stack and the compliance rules already applied to this property's tenancies."
              : "The jurisdiction you choose decides the fee stack, the compliance checklist and which government steps apply. Choose it carefully — it cannot be changed later."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="property-name">Name</Label>
            <Input
              id="property-name"
              value={draft.name}
              onChange={(event) => set("name", event.target.value)}
              placeholder="Lekki Court"
              maxLength={200}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="property-address">Street address</Label>
            <Input
              id="property-address"
              value={draft.addressLine}
              onChange={(event) => set("addressLine", event.target.value)}
              placeholder="14 Admiralty Way"
              maxLength={300}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="property-city">City</Label>
              <Input
                id="property-city"
                value={draft.city}
                onChange={(event) => set("city", event.target.value)}
                placeholder="Lagos"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="property-region">State or region</Label>
              <Input
                id="property-region"
                value={draft.region}
                onChange={(event) => set("region", event.target.value)}
                placeholder="Lagos State"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="property-jurisdiction">Jurisdiction</Label>
              {editing ? (
                <div className="flex h-9 items-center rounded-md border border-border bg-muted px-3 text-sm text-muted-foreground">
                  {jurisdictions.find((j) => j.code === draft.jurisdictionCode)?.label ??
                    draft.jurisdictionCode}
                </div>
              ) : (
                <Select
                  value={draft.jurisdictionCode}
                  onValueChange={(value) => {
                    set("jurisdictionCode", value);
                    // The fee currency follows the market unless the agent has
                    // already overridden it — a Lagos property defaulting to
                    // dollars is a wrong figure on a public form.
                    set("applicationFeeCurrency", value.startsWith("NG") ? "NGN" : "USD");
                  }}
                >
                  <SelectTrigger id="property-jurisdiction">
                    <SelectValue placeholder="Choose a jurisdiction" />
                  </SelectTrigger>
                  <SelectContent>
                    {jurisdictions.map((jurisdiction) => (
                      <SelectItem key={jurisdiction.code} value={jurisdiction.code}>
                        {jurisdiction.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {!editing && jurisdictions.length === 0 ? (
                <p className="text-xs text-overdue">
                  This organisation has no jurisdictions enabled. Add one under Settings first.
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="property-type">Type</Label>
              <Select
                value={draft.propertyType}
                onValueChange={(value) => set("propertyType", value as PropertyType)}
              >
                <SelectTrigger id="property-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROPERTY_TYPES.map((type) => (
                    <SelectItem key={type.value} value={type.value}>
                      {type.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="property-year">Year built</Label>
            <Input
              id="property-year"
              value={draft.yearBuilt}
              onChange={(event) => set("yearBuilt", event.target.value.replace(/\D/g, ""))}
              placeholder="2018"
              inputMode="numeric"
              maxLength={4}
              aria-invalid={yearError ? true : undefined}
              aria-describedby={yearError ? "property-year-error" : undefined}
              className={cn(
                "tabular w-32",
                yearError && "border-overdue focus-visible:ring-overdue",
              )}
            />
            {yearError ? (
              <p id="property-year-error" role="alert" className="text-xs text-overdue">
                {yearError}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="property-description">Description</Label>
            <Textarea
              id="property-description"
              value={draft.description}
              onChange={(event) => set("description", event.target.value)}
              rows={3}
              placeholder="What a prospective tenant should know about the building."
            />
          </div>

          {/* THE APPLICATION FEE — per property, the agent's decision. */}
          <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
            <div className="space-y-1.5">
              <Label htmlFor="property-fee-mode">Application fee</Label>
              <Select
                value={draft.applicationFeeMode}
                onValueChange={(value) =>
                  set("applicationFeeMode", value as PropertyDraft["applicationFeeMode"])
                }
              >
                <SelectTrigger id="property-fee-mode">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No fee</SelectItem>
                  <SelectItem value="fixed">Fixed fee</SelectItem>
                  <SelectItem value="custom">Custom amount</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Charged on the public application form for this property only. Caps set by the
                jurisdiction still apply.
              </p>
            </div>

            {draft.applicationFeeMode !== "none" ? (
              <div className="flex gap-2">
                <Input
                  value={draft.applicationFeeAmount}
                  onChange={(event) =>
                    set("applicationFeeAmount", event.target.value.replace(/[^\d.]/g, ""))
                  }
                  placeholder="25000"
                  inputMode="decimal"
                  className="tabular"
                  aria-label="Application fee amount"
                />
                <Select
                  value={draft.applicationFeeCurrency}
                  onValueChange={(value) => set("applicationFeeCurrency", value as "NGN" | "USD")}
                >
                  <SelectTrigger className="w-28" aria-label="Fee currency">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NGN">NGN</SelectItem>
                    <SelectItem value="USD">USD</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-4">
            <div>
              <Label htmlFor="property-open">Accepting applications</Label>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Turning this off closes the public link without deleting it.
              </p>
            </div>
            <Switch
              id="property-open"
              checked={draft.applicationsOpen}
              onCheckedChange={(checked) => set("applicationsOpen", checked)}
            />
          </div>
        </div>

        {Object.keys(errors).filter((key) => key !== "yearBuilt").length > 0 ? (
          <p
            role="alert"
            className="rounded-md border border-overdue/40 bg-overdue/5 px-3 py-2 text-sm text-overdue"
          >
            {Object.entries(errors)
              .filter(([key]) => key !== "yearBuilt")
              .map(([key, message]) => `${labelForField(key)}: ${message}`)
              .join(" ")}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!complete || pending}>
            {pending ? "Saving…" : editing ? "Save changes" : "Add property"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
