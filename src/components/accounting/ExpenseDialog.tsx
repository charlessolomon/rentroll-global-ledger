import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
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
import { useExpenseCategories, useProperties, useRecordExpense, useVendors } from "@/lib/queries";
import { describeApiError } from "@/lib/form-errors";

/**
 * RECORDING AN OUTGOING.
 *
 * The form is arranged around the two questions an agency actually has to
 * answer, which are easy to conflate and expensive to get wrong:
 *
 *   WHOSE COST IS IT? `billableToOwner` decides whether this reaches the
 *   owner's statement. The category supplies a default — repairs are the
 *   owner's, the agency's own marketing is not — and the agent can overrule it
 *   on the day.
 *
 *   HAVE WE PAID IT YET? Separate from when it was incurred. An agency pays a
 *   plumber in March and bills the owner in April routinely, and a form that
 *   collapsed the two would make both months wrong.
 *
 * THE CURRENCY IS CHOSEN ONCE AND NEVER EDITED AFTERWARDS. Changing it later
 * would silently reinterpret the amount — ₦450,000 becoming $450,000 — along
 * with every total that already included it.
 */
export function ExpenseDialog({
  open,
  onOpenChange,
  defaultPropertyId,
  workOrderId,
  onRecorded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultPropertyId?: string;
  /** Set when raised from a job, so the cost and the job stay in step. */
  workOrderId?: string;
  onRecorded?: () => void;
}) {
  const { data: propertyData } = useProperties();
  const { data: categoryData } = useExpenseCategories();
  const { data: vendorData } = useVendors();
  const record = useRecordExpense();

  const properties = propertyData?.properties ?? [];
  const categories = categoryData?.categories ?? [];
  const vendors = vendorData?.vendors ?? [];

  const [propertyId, setPropertyId] = useState(defaultPropertyId ?? "");
  const [categoryId, setCategoryId] = useState("");
  const [vendorId, setVendorId] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<"NGN" | "USD">("NGN");
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const [incurredOn, setIncurredOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [paid, setPaid] = useState(true);
  const [paidOn, setPaidOn] = useState(() => new Date().toISOString().slice(0, 10));
  const [billable, setBillable] = useState(true);
  // Tracked so the category's default stops applying once they decide.
  const [billableTouched, setBillableTouched] = useState(false);

  const chosenProperty = properties.find((property) => property.id === propertyId);
  const chosenCategory = categories.find((category) => category.id === categoryId);

  // The property's own jurisdiction decides the currency far more reliably than
  // a global default: a Lagos building is billed in naira, a Houston one in
  // dollars, and defaulting to the wrong one invites a mis-keyed figure.
  useEffect(() => {
    if (!chosenProperty) return;
    setCurrency(chosenProperty.jurisdictionCode.startsWith("NG") ? "NGN" : "USD");
  }, [chosenProperty]);

  // The category is a hint about whose cost this is, until the agent says
  // otherwise.
  useEffect(() => {
    if (!chosenCategory || billableTouched) return;
    setBillable(chosenCategory.billableDefault);
  }, [chosenCategory, billableTouched]);

  const complete =
    propertyId !== "" &&
    categoryId !== "" &&
    amount.trim() !== "" &&
    Number(amount) > 0 &&
    description.trim() !== "" &&
    (!paid || paidOn >= incurredOn);

  const submit = () => {
    record.mutate(
      {
        propertyId,
        categoryId,
        amount,
        currency,
        description: description.trim(),
        incurredOn,
        billableToOwner: billable,
        ...(paid ? { paidOn } : {}),
        ...(vendorId ? { vendorId } : {}),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        ...(workOrderId ? { workOrderId } : {}),
      },
      {
        onSuccess: () => {
          toast.success("Expense recorded.");
          onOpenChange(false);
          onRecorded?.();
          setAmount("");
          setDescription("");
          setReference("");
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Record an expense</DialogTitle>
          <DialogDescription>
            Money spent on a property. What you mark billable is what reaches the owner's statement.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="expense-property">Property</Label>
            <Select
              value={propertyId}
              onValueChange={setPropertyId}
              disabled={Boolean(defaultPropertyId)}
            >
              <SelectTrigger id="expense-property">
                <SelectValue placeholder="Choose a property" />
              </SelectTrigger>
              <SelectContent>
                {properties.map((property) => (
                  <SelectItem key={property.id} value={property.id}>
                    {property.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="expense-category">Category</Label>
            <Select value={categoryId} onValueChange={setCategoryId}>
              <SelectTrigger id="expense-category">
                <SelectValue placeholder="Choose a category" />
              </SelectTrigger>
              <SelectContent>
                {categories.map((category) => (
                  <SelectItem key={category.id} value={category.id}>
                    {category.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
            <div className="space-y-1.5">
              <Label htmlFor="expense-amount">Amount</Label>
              <Input
                id="expense-amount"
                value={amount}
                onChange={(event) => setAmount(event.target.value.replace(/[^\d.]/g, ""))}
                inputMode="decimal"
                className="tabular"
                placeholder="0.00"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="expense-currency">Currency</Label>
              <Select value={currency} onValueChange={(next) => setCurrency(next as "NGN" | "USD")}>
                <SelectTrigger id="expense-currency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NGN">NGN</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="expense-description">What was it for</Label>
            <Textarea
              id="expense-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Replaced the pressure pump and serviced the borehole"
              rows={2}
              maxLength={300}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="expense-vendor">Paid to</Label>
              <Select value={vendorId} onValueChange={setVendorId}>
                <SelectTrigger id="expense-vendor">
                  <SelectValue placeholder="Optional" />
                </SelectTrigger>
                <SelectContent>
                  {vendors.map((vendor) => (
                    <SelectItem key={vendor.id} value={vendor.id}>
                      {vendor.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="expense-reference">Invoice reference</Label>
              <Input
                id="expense-reference"
                value={reference}
                onChange={(event) => setReference(event.target.value)}
                placeholder="INV-2043"
                maxLength={120}
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="expense-incurred">Incurred on</Label>
              <Input
                id="expense-incurred"
                type="date"
                value={incurredOn}
                onChange={(event) => setIncurredOn(event.target.value)}
                className="tabular"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="expense-paid-on">Paid on</Label>
              <Input
                id="expense-paid-on"
                type="date"
                value={paidOn}
                onChange={(event) => setPaidOn(event.target.value)}
                disabled={!paid}
                className="tabular"
              />
            </div>
          </div>

          {paid && paidOn < incurredOn ? (
            <p className="text-xs text-overdue">It cannot have been paid before it was incurred.</p>
          ) : null}

          <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
            <div className="flex items-start gap-2.5">
              <Checkbox
                id="expense-paid"
                checked={paid}
                onCheckedChange={(checked) => setPaid(checked === true)}
                className="mt-0.5"
              />
              <Label htmlFor="expense-paid" className="font-normal leading-relaxed">
                We have already paid this
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  Leave unticked for an invoice you still owe. It still counts against the period it
                  was incurred in.
                </span>
              </Label>
            </div>

            <div className="flex items-start gap-2.5">
              <Checkbox
                id="expense-billable"
                checked={billable}
                onCheckedChange={(checked) => {
                  setBillable(checked === true);
                  setBillableTouched(true);
                }}
                className="mt-0.5"
              />
              <Label htmlFor="expense-billable" className="font-normal leading-relaxed">
                Recharge to the owner
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  Ticked, this reduces what the owner is paid and appears on their statement.
                  Unticked, the agency carries it.
                </span>
              </Label>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!complete || record.isPending}>
            {record.isPending ? "Saving…" : "Record expense"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
