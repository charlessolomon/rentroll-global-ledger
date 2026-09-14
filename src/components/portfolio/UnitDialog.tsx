import { useState } from "react";
import { X } from "lucide-react";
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
import { Pill } from "@/components/kit/Pill";
import { useCreateUnit, useUpdateUnit, type UnitStatus } from "@/lib/queries";
import { CYCLE_LABEL } from "@/lib/money";
import type { RentCycle } from "@/types";
import { describeApiError } from "@/lib/form-errors";

/**
 * ADD OR EDIT A UNIT.
 *
 * RENT IS AN AMOUNT PLUS A CYCLE, and this form is where that rule is either
 * respected or lost for good. The two controls sit together, the cycle has no
 * blank default, and the summary line beneath restates the pair in full —
 * "₦4,500,000 per year" — because a market rent recorded without its cycle
 * produces a fee stack that is out by a factor of twelve.
 *
 * The cycle defaults from the currency, since annual rent paid a year in
 * advance is the Nigerian norm and monthly is the American one. It is a
 * default, not a constraint: either market can use either cycle.
 */

const RENT_CYCLES: RentCycle[] = ["annual", "biannual", "quarterly", "monthly"];

const UNIT_STATUSES: Array<{ value: UnitStatus; label: string; hint: string }> = [
  { value: "vacant", label: "Vacant", hint: "Available to let" },
  { value: "occupied", label: "Occupied", hint: "Set by an active tenancy" },
  { value: "notice", label: "On notice", hint: "Tenant is leaving" },
  { value: "offline", label: "Offline", hint: "Out of service for works" },
];

export interface UnitDraft {
  id?: string;
  label: string;
  bedrooms: string;
  bathrooms: string;
  sizeSqm: string;
  marketRentAmount: string;
  marketRentCurrency: "NGN" | "USD";
  rentCycle: RentCycle;
  amenities: string[];
  status: UnitStatus;
}

export function emptyUnitDraft(currency: "NGN" | "USD"): UnitDraft {
  return {
    label: "",
    bedrooms: "1",
    bathrooms: "1",
    sizeSqm: "",
    marketRentAmount: "",
    marketRentCurrency: currency,
    rentCycle: currency === "NGN" ? "annual" : "monthly",
    amenities: [],
    status: "vacant",
  };
}

export function UnitDialog({
  open,
  onOpenChange,
  propertyId,
  defaultCurrency,
  existing,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  propertyId: string;
  defaultCurrency: "NGN" | "USD";
  existing?: UnitDraft | undefined;
}) {
  const create = useCreateUnit();
  const update = useUpdateUnit();

  const [draft, setDraft] = useState<UnitDraft>(existing ?? emptyUnitDraft(defaultCurrency));
  const [amenity, setAmenity] = useState("");

  const editing = Boolean(existing?.id);
  const pending = create.isPending || update.isPending;
  const set = <K extends keyof UnitDraft>(key: K, value: UnitDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const complete = draft.label.trim() !== "" && draft.marketRentAmount.trim() !== "";

  const addAmenity = () => {
    const value = amenity.trim();
    if (value === "" || draft.amenities.includes(value)) return;
    set("amenities", [...draft.amenities, value]);
    setAmenity("");
  };

  const save = () => {
    const common = {
      label: draft.label.trim(),
      bedrooms: Number(draft.bedrooms || "0"),
      bathrooms: Number(draft.bathrooms || "0"),
      marketRentAmount: draft.marketRentAmount.trim(),
      marketRentCurrency: draft.marketRentCurrency,
      rentCycle: draft.rentCycle,
      amenities: draft.amenities,
      status: draft.status,
      ...(draft.sizeSqm.trim() === "" ? {} : { sizeSqm: Number(draft.sizeSqm) }),
    };

    if (editing && existing?.id) {
      update.mutate(
        { unitId: existing.id, ...common },
        {
          onSuccess: () => {
            toast.success("Unit updated.");
            onOpenChange(false);
          },
          onError: (error) => toast.error(describeApiError(error)),
        },
      );
      return;
    }

    create.mutate(
      { propertyId, ...common },
      {
        onSuccess: () => {
          toast.success("Unit added.");
          onOpenChange(false);
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${existing?.label}` : "Add a unit"}</DialogTitle>
          <DialogDescription>
            The market rent set here is what the tenancy wizard starts from, and what the fee stack
            is calculated against.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="unit-label">Unit</Label>
            <Input
              id="unit-label"
              value={draft.label}
              onChange={(event) => set("label", event.target.value)}
              placeholder="4B"
              maxLength={80}
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="unit-bedrooms">Bedrooms</Label>
              <Input
                id="unit-bedrooms"
                value={draft.bedrooms}
                onChange={(event) => set("bedrooms", event.target.value.replace(/\D/g, ""))}
                inputMode="numeric"
                className="tabular"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="unit-bathrooms">Bathrooms</Label>
              <Input
                id="unit-bathrooms"
                value={draft.bathrooms}
                onChange={(event) => set("bathrooms", event.target.value.replace(/\D/g, ""))}
                inputMode="numeric"
                className="tabular"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="unit-size">Size (m²)</Label>
              <Input
                id="unit-size"
                value={draft.sizeSqm}
                onChange={(event) => set("sizeSqm", event.target.value.replace(/[^\d.]/g, ""))}
                inputMode="decimal"
                className="tabular"
                placeholder="120"
              />
            </div>
          </div>

          {/* RENT AND CYCLE, together. Never one without the other. */}
          <div className="space-y-2 rounded-lg border border-border bg-surface p-4">
            <Label htmlFor="unit-rent">Market rent</Label>
            <div className="flex gap-2">
              <Input
                id="unit-rent"
                value={draft.marketRentAmount}
                onChange={(event) =>
                  set("marketRentAmount", event.target.value.replace(/[^\d.]/g, ""))
                }
                placeholder="4500000"
                inputMode="decimal"
                className="tabular"
              />
              <Select
                value={draft.marketRentCurrency}
                onValueChange={(value) => {
                  const currency = value as "NGN" | "USD";
                  set("marketRentCurrency", currency);
                  // Follow the market's norm, but only as a starting point.
                  set("rentCycle", currency === "NGN" ? "annual" : "monthly");
                }}
              >
                <SelectTrigger className="w-28" aria-label="Currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NGN">NGN</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <Select
              value={draft.rentCycle}
              onValueChange={(value) => set("rentCycle", value as RentCycle)}
            >
              <SelectTrigger aria-label="Rent cycle">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RENT_CYCLES.map((cycle) => (
                  <SelectItem key={cycle} value={cycle}>
                    {CYCLE_LABEL[cycle]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <p className="text-xs text-muted-foreground">
              {draft.marketRentAmount.trim() === "" ? (
                "Rent is always an amount and a cycle — annual rent paid a year in advance is normal in Nigeria."
              ) : (
                <>
                  This unit lets at{" "}
                  <span className="font-medium text-foreground">
                    {draft.marketRentCurrency === "NGN" ? "₦" : "$"}
                    {Number(draft.marketRentAmount || 0).toLocaleString("en-US")}{" "}
                    {CYCLE_LABEL[draft.rentCycle]}
                  </span>
                  .
                </>
              )}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="unit-status">Status</Label>
            <Select
              value={draft.status}
              onValueChange={(value) => set("status", value as UnitStatus)}
            >
              <SelectTrigger id="unit-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {UNIT_STATUSES.map((status) => (
                  <SelectItem key={status.value} value={status.value}>
                    {status.label} — {status.hint}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="unit-amenity">Amenities</Label>
            <div className="flex gap-2">
              <Input
                id="unit-amenity"
                value={amenity}
                onChange={(event) => setAmenity(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addAmenity();
                  }
                }}
                placeholder="Borehole, generator, parking…"
                maxLength={60}
              />
              <Button type="button" variant="outline" onClick={addAmenity}>
                Add
              </Button>
            </div>

            {draft.amenities.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {draft.amenities.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() =>
                      set(
                        "amenities",
                        draft.amenities.filter((entry) => entry !== item),
                      )
                    }
                    className="focus-ringed"
                    aria-label={`Remove ${item}`}
                  >
                    <Pill tone="muted">
                      {item}
                      <X className="h-3 w-3" aria-hidden />
                    </Pill>
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Listed on the public application form, and used by the AI listing description —
                which only mentions what is recorded here.
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!complete || pending}>
            {pending ? "Saving…" : editing ? "Save changes" : "Add unit"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
