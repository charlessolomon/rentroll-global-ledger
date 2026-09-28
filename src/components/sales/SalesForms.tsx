import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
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
  useCreateInstalmentPlan,
  useCreateSalesContract,
  useJurisdiction,
  useParties,
  useProperties,
  useProperty,
  useRecordSalePayment,
} from "@/lib/queries";
import { describeApiError } from "@/lib/form-errors";
import { formatDecimal } from "@/lib/money";

const DECIMAL = /^\d{1,16}(\.\d{1,2})?$/;
const WHOLE = /^\d{1,16}$/;

function amountPattern(currency: string | undefined): RegExp {
  return currency === "NGN" ? WHOLE : DECIMAL;
}

function amountHint(currency: string | undefined): string {
  return currency === "NGN" ? "Whole naira only." : "Numbers only, up to 2 decimal places.";
}

function scaleOf(currency: string): number {
  return currency === "NGN" ? 0 : 2;
}
const today = () => new Date().toISOString().slice(0, 10);
const NO_UNIT = "__whole__";

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function NewContractDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (id: string) => void;
}) {
  const { data: propertyData } = useProperties();
  const { data: partyData } = useParties();
  const create = useCreateSalesContract();

  const [propertyId, setPropertyId] = useState("");
  const [unitId, setUnitId] = useState(NO_UNIT);
  const [buyerId, setBuyerId] = useState("");
  const [reference, setReference] = useState("");
  const [price, setPrice] = useState("");
  const [contractDate, setContractDate] = useState(today());
  const [completionTarget, setCompletionTarget] = useState("");

  const properties = propertyData?.properties ?? [];
  const property = properties.find((p) => p.id === propertyId);
  const { data: detail } = useProperty(propertyId || undefined);
  const { jurisdiction } = useJurisdiction(property?.jurisdictionCode);
  const currency = jurisdiction?.currency;

  const parties = partyData?.parties ?? [];

  const priceValid = amountPattern(currency).test(price) && Number(price) > 0;
  const datesValid = !completionTarget || completionTarget >= contractDate;
  const ready =
    Boolean(propertyId) && Boolean(buyerId) && reference.trim() !== "" && priceValid && datesValid;

  function reset() {
    setPropertyId("");
    setUnitId(NO_UNIT);
    setBuyerId("");
    setReference("");
    setPrice("");
    setContractDate(today());
    setCompletionTarget("");
  }

  function submit() {
    create.mutate(
      {
        propertyId,
        ...(unitId !== NO_UNIT ? { unitId } : {}),
        buyerPartyId: buyerId,
        reference: reference.trim(),
        priceAmount: price,
        contractDate,
        ...(completionTarget ? { completionTarget } : {}),
      },
      {
        onSuccess: ({ id }) => {
          toast.success(`Contract ${reference.trim()} created.`);
          reset();
          onOpenChange(false);
          onCreated(id);
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New sales contract</DialogTitle>
          <DialogDescription>
            The price is in the property's own currency. Instalments are set up once the contract
            exists.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <Field id="sale-property" label="Property">
            <Select
              value={propertyId}
              onValueChange={(value) => {
                setPropertyId(value);
                setUnitId(NO_UNIT);
              }}
            >
              <SelectTrigger id="sale-property">
                <SelectValue placeholder="Choose a property" />
              </SelectTrigger>
              <SelectContent>
                {properties.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {propertyId ? (
            <Field
              id="sale-unit"
              label="Unit"
              hint="Leave as the whole property for a building sale."
            >
              <Select value={unitId} onValueChange={setUnitId}>
                <SelectTrigger id="sale-unit">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_UNIT}>Whole property</SelectItem>
                  {(detail?.units ?? []).map((u) => (
                    <SelectItem key={u.id} value={u.id}>
                      {u.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}

          <Field id="sale-buyer" label="Buyer" hint="Add a new buyer on the People page first.">
            <Select value={buyerId} onValueChange={setBuyerId}>
              <SelectTrigger id="sale-buyer">
                <SelectValue placeholder="Choose a person" />
              </SelectTrigger>
              <SelectContent>
                {parties.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field id="sale-reference" label="Reference">
              <Input
                id="sale-reference"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="ASH-OFP-2026-002"
                className="font-mono"
              />
            </Field>
            <Field
              id="sale-price"
              label={currency ? `Price (${currency})` : "Price"}
              hint={
                price && !priceValid
                  ? amountHint(currency)
                  : priceValid && currency
                    ? formatDecimal(price, currency)
                    : undefined
              }
            >
              <Input
                id="sale-price"
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(e.target.value.replace(/,/g, ""))}
                className="tabular text-right"
                disabled={!propertyId}
              />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field id="sale-date" label="Contract date">
              <Input
                id="sale-date"
                type="date"
                value={contractDate}
                onChange={(e) => setContractDate(e.target.value)}
              />
            </Field>
            <Field
              id="sale-completion"
              label="Target completion"
              hint={!datesValid ? "Must be on or after the contract date." : "Optional."}
            >
              <Input
                id="sale-completion"
                type="date"
                value={completionTarget}
                min={contractDate}
                onChange={(e) => setCompletionTarget(e.target.value)}
              />
            </Field>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!ready || create.isPending}>
            {create.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Create contract
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function InstalmentPlanForm({
  contractId,
  price,
  currency,
  contractDate,
}: {
  contractId: string;
  price: string;
  currency: "NGN" | "USD";
  contractDate: string;
}) {
  const create = useCreateInstalmentPlan(contractId);
  const [deposit, setDeposit] = useState("0");
  const [count, setCount] = useState("8");
  const [frequency, setFrequency] = useState("quarterly");
  const [firstDue, setFirstDue] = useState(contractDate);

  const depositValid = amountPattern(currency).test(deposit) && Number(deposit) < Number(price);
  const countNumber = Number(count);
  const countValid = Number.isInteger(countNumber) && countNumber >= 1 && countNumber <= 240;

  const preview = useMemo(() => {
    if (!depositValid || !countValid) return null;
    const unit = 10 ** scaleOf(currency);
    const remaining = Math.round(Number(price) * unit) - Math.round(Number(deposit) * unit);
    const each = Math.round(remaining / countNumber);
    const last = remaining - each * (countNumber - 1);
    if (last <= 0) return null;
    const digits = scaleOf(currency);
    return { each: (each / unit).toFixed(digits), last: (last / unit).toFixed(digits) };
  }, [price, deposit, countNumber, depositValid, countValid, currency]);

  function submit() {
    create.mutate(
      {
        depositAmount: deposit || "0",
        instalmentCount: countNumber,
        frequency,
        firstDueDate: firstDue,
      },
      {
        onSuccess: ({ chargesCreated }) =>
          toast.success(`${chargesCreated} charges raised for this contract.`),
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  }

  return (
    <div className="space-y-4 rounded-lg border border-border p-4">
      <div className="grid grid-cols-2 gap-3">
        <Field
          id="plan-deposit"
          label={`Deposit (${currency})`}
          hint={
            !amountPattern(currency).test(deposit)
              ? amountHint(currency)
              : !depositValid
                ? "Must be less than the price."
                : undefined
          }
        >
          <Input
            id="plan-deposit"
            inputMode="decimal"
            value={deposit}
            onChange={(e) => setDeposit(e.target.value.replace(/,/g, ""))}
            className="tabular text-right"
          />
        </Field>
        <Field
          id="plan-count"
          label="Instalments"
          hint={!countValid ? "Between 1 and 240." : undefined}
        >
          <Input
            id="plan-count"
            inputMode="numeric"
            value={count}
            onChange={(e) => setCount(e.target.value)}
            className="tabular text-right"
          />
        </Field>
        <Field id="plan-frequency" label="Every">
          <Select value={frequency} onValueChange={setFrequency}>
            <SelectTrigger id="plan-frequency">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="monthly">Month</SelectItem>
              <SelectItem value="quarterly">Quarter</SelectItem>
              <SelectItem value="biannual">Six months</SelectItem>
              <SelectItem value="annual">Year</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field id="plan-first" label="First payment due">
          <Input
            id="plan-first"
            type="date"
            value={firstDue}
            onChange={(e) => setFirstDue(e.target.value)}
          />
        </Field>
      </div>

      {preview ? (
        <p className="text-sm text-muted-foreground">
          {Number(deposit) > 0 ? `${formatDecimal(deposit, currency)} deposit, then ` : ""}
          {preview.last === preview.each || countNumber === 1
            ? `${countNumber} × ${formatDecimal(preview.last, currency)}`
            : `${countNumber - 1} × ${formatDecimal(preview.each, currency)} and a final ${formatDecimal(preview.last, currency)}, so the total matches the price exactly`}
          .
        </p>
      ) : null}

      <Button onClick={submit} disabled={!preview || create.isPending}>
        {create.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
        Raise the instalments
      </Button>
    </div>
  );
}

export function RecordSalePaymentForm({
  contractId,
  currency,
  outstanding,
}: {
  contractId: string;
  currency: "NGN" | "USD";
  outstanding: string;
}) {
  const record = useRecordSalePayment(contractId);
  const [amount, setAmount] = useState("");
  const [receivedOn, setReceivedOn] = useState(today());
  const [method, setMethod] = useState<"card" | "transfer" | "cash" | "ussd" | "pos" | "ach">(
    currency === "NGN" ? "transfer" : "ach",
  );
  const [reference, setReference] = useState("");

  const amountValid = amountPattern(currency).test(amount) && Number(amount) > 0;
  const over = amountValid && Number(amount) > Number(outstanding);
  const ready = amountValid && reference.trim() !== "" && receivedOn !== "";

  function submit() {
    record.mutate(
      { amount, receivedOn, method, reference: reference.trim() },
      {
        onSuccess: ({ allocated, unallocated }) => {
          toast.success(
            Number(unallocated) > 0
              ? `Recorded. ${formatDecimal(unallocated, currency)} was left unapplied — nothing more is owed on this contract.`
              : `Recorded and applied across ${allocated} ${allocated === 1 ? "instalment" : "instalments"}, oldest first.`,
          );
          setAmount("");
          setReference("");
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  }

  return (
    <div className="space-y-4 rounded-lg border border-border p-4">
      <div className="grid grid-cols-2 gap-3">
        <Field
          id="pay-amount"
          label={`Amount (${currency})`}
          hint={
            over
              ? `More than the ${formatDecimal(outstanding, currency)} outstanding. The excess is recorded but left unapplied.`
              : amount && !amountValid
                ? amountHint(currency)
                : undefined
          }
        >
          <Input
            id="pay-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/,/g, ""))}
            className="tabular text-right"
          />
        </Field>
        <Field id="pay-date" label="Received on">
          <Input
            id="pay-date"
            type="date"
            value={receivedOn}
            max={today()}
            onChange={(e) => setReceivedOn(e.target.value)}
          />
        </Field>
        <Field id="pay-method" label="Method">
          <Select value={method} onValueChange={(v) => setMethod(v as typeof method)}>
            <SelectTrigger id="pay-method">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="transfer">Bank transfer</SelectItem>
              <SelectItem value="cash">Cash</SelectItem>
              <SelectItem value="card">Card</SelectItem>
              <SelectItem value="ussd">USSD</SelectItem>
              <SelectItem value="pos">POS</SelectItem>
              <SelectItem value="ach">ACH</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field id="pay-reference" label="Reference">
          <Input
            id="pay-reference"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            className="font-mono"
          />
        </Field>
      </div>

      <Button onClick={submit} disabled={!ready || record.isPending}>
        {record.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
        Record payment
      </Button>
    </div>
  );
}
