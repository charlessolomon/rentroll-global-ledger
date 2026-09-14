import { Link, createFileRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Info, Loader2, Plus, Trash2 } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { SectionHeading } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { HelpTerm } from "@/components/kit/HelpTerm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useCreateTenancy,
  useParties,
  useProperties,
  useProperty,
  useTenancyQuote,
  type QuoteInput,
} from "@/lib/queries";
import { formatDecimal } from "@/lib/money";
import { formatDate } from "@/lib/portfolio";
import { useCan } from "@/lib/session-context";
import { TENANCY_WIZARD_STORAGE_KEY } from "@/lib/account-storage";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/app/tenancies/new")({
  validateSearch: (search: Record<string, unknown>) => ({
    // Approving an application flows straight into here with the person
    // prefilled — ONE PERSON RECORD THROUGHOUT, no re-keying.
    partyId: typeof search["partyId"] === "string" ? search["partyId"] : undefined,
    unitId: typeof search["unitId"] === "string" ? search["unitId"] : undefined,
  }),
  head: () => ({ meta: [{ title: "New tenancy | Rentroll" }] }),
  component: NewTenancyWizard,
});

const STEPS = ["Unit", "Tenant", "Rent and term", "Fees", "Review"] as const;
type Step = 0 | 1 | 2 | 3 | 4;

const STORAGE_KEY = TENANCY_WIZARD_STORAGE_KEY;

interface WizardState {
  step: Step;
  propertyId: string;
  unitId: string;
  partyId: string;
  rent: string;
  rentCycle: "annual" | "biannual" | "quarterly" | "monthly";
  startDate: string;
  endDate: string;
  depositAmount: string;
  removedFeeKeys: string[];
  feeOverrides: Record<string, string>;
  customFees: Array<{ label: string; amount: string; refundable: boolean }>;
}

function emptyState(): WizardState {
  const today = new Date().toISOString().slice(0, 10);
  const nextYear = new Date();
  nextYear.setFullYear(nextYear.getFullYear() + 1);

  return {
    step: 0,
    propertyId: "",
    unitId: "",
    partyId: "",
    rent: "",
    rentCycle: "annual",
    startDate: today,
    endDate: nextYear.toISOString().slice(0, 10),
    depositAmount: "",
    removedFeeKeys: [],
    feeOverrides: {},
    customFees: [],
  };
}

/**
 * THE NEW TENANCY WIZARD.
 *
 * Five steps, and PROGRESS IS SAVED BETWEEN THEM. An agent setting up a Lagos
 * tenancy is reading figures off a signed agreement while someone waits; losing
 * four steps of work to a refresh or a phone call is the difference between a
 * tool they trust and one they avoid.
 *
 * The fee step is the point of the whole wizard: the system reads the
 * jurisdiction and shows the applicable stack ALREADY CALCULATED, each row
 * editable or removable, refundable rows marked, and caps enforced. Nothing
 * here computes a fee — every figure comes from the server, which recomputes
 * them again on submit and refuses anything that exceeds a cap.
 */
function NewTenancyWizard() {
  const navigate = useNavigate();
  const search = useSearch({ from: "/app/tenancies/new" });
  const canCreate = useCan("tenancy.create");

  const [state, setState] = useState<WizardState>(() => {
    if (typeof window === "undefined") return emptyState();
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved) return { ...emptyState(), ...(JSON.parse(saved) as WizardState) };
    } catch {
      // A corrupt saved draft must not prevent the wizard from opening.
    }
    return emptyState();
  });

  // Prefill from an approved application. Applied once, and only over an empty
  // field, so it cannot clobber a draft the agent has already started.
  useEffect(() => {
    if (!search.partyId && !search.unitId) return;
    setState((current) => ({
      ...current,
      partyId: current.partyId || (search.partyId ?? ""),
      unitId: current.unitId || (search.unitId ?? ""),
    }));
  }, [search.partyId, search.unitId]);

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  const set = (patch: Partial<WizardState>) => setState((current) => ({ ...current, ...patch }));

  const { data: propertyData } = useProperties();
  const properties = propertyData?.properties ?? [];
  const { data: propertyDetail } = useProperty(state.propertyId || undefined);
  const units = propertyDetail?.units ?? [];
  const { data: partyData } = useParties();
  const parties = partyData?.parties ?? [];

  const quoteInput: QuoteInput | null = useMemo(() => {
    if (!state.unitId || !state.rent || !state.startDate || !state.endDate) return null;
    return {
      unitId: state.unitId,
      rent: state.rent,
      rentCycle: state.rentCycle,
      startDate: state.startDate,
      endDate: state.endDate,
      depositAmount: state.depositAmount || null,
    };
  }, [
    state.unitId,
    state.rent,
    state.rentCycle,
    state.startDate,
    state.endDate,
    state.depositAmount,
  ]);

  const { data: quote, isLoading: quoting, error: quoteError } = useTenancyQuote(quoteInput);
  const create = useCreateTenancy();

  const selectedUnit = units.find((unit) => unit.id === state.unitId);
  const selectedParty = parties.find((party) => party.id === state.partyId);
  const currency = quote?.currency ?? selectedUnit?.marketRent.currency ?? "NGN";

  const activeFees = (quote?.fees ?? []).filter(
    (fee) => fee.payableBy === "tenant" && !state.removedFeeKeys.includes(fee.key),
  );

  // The itemised move-in total: every fee actually being raised, plus the first
  // rent charge, because that is what the tenant hands over on day one.
  const moveInTotal = useMemo(() => {
    const fees = activeFees.reduce(
      (sum, fee) => sum + Number(state.feeOverrides[fee.key] ?? fee.amount),
      0,
    );
    const custom = state.customFees.reduce((sum, fee) => sum + Number(fee.amount || 0), 0);
    const firstRent = Number(quote?.schedule[0]?.amount ?? 0);
    return fees + custom + firstRent;
  }, [activeFees, state.feeOverrides, state.customFees, quote]);

  const canAdvance: Record<Step, boolean> = {
    0: Boolean(state.unitId),
    1: Boolean(state.partyId),
    2: Boolean(state.rent && state.startDate && state.endDate && state.endDate > state.startDate),
    3: (quote?.violations.length ?? 0) === 0,
    4: true,
  };

  if (!canCreate) {
    return (
      <AppShell title="New tenancy">
        <div className="rounded-xl border border-border bg-elevated p-6 text-sm text-muted-foreground">
          Your role does not include creating tenancies.
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell
      title="New tenancy"
      subtitle={STEPS[state.step]}
      actions={
        <Button asChild variant="ghost" size="sm">
          <Link to="/app/tenancies">
            <ArrowLeft className="mr-1.5 h-4 w-4" /> Cancel
          </Link>
        </Button>
      }
    >
      <ol className="mb-6 flex flex-wrap gap-1.5">
        {STEPS.map((label, index) => (
          <li key={label}>
            <button
              type="button"
              onClick={() => index < state.step && set({ step: index as Step })}
              disabled={index > state.step}
              className={cn(
                "focus-ringed flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
                index === state.step
                  ? "bg-primary text-primary-foreground"
                  : index < state.step
                    ? "bg-paid-soft text-paid hover:bg-paid-soft/80"
                    : "bg-muted text-muted-foreground",
              )}
            >
              {index < state.step ? <Check className="h-3 w-3" /> : null}
              {label}
            </button>
          </li>
        ))}
      </ol>

      <div className="max-w-3xl space-y-6">
        {/* ---------------------------------------------------------- unit */}
        {state.step === 0 ? (
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading
              title="Which unit?"
              description="The property decides the rules that apply."
            />
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>Property</Label>
                <Select
                  value={state.propertyId}
                  onValueChange={(value) => set({ propertyId: value, unitId: "" })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Choose a property" />
                  </SelectTrigger>
                  <SelectContent>
                    {properties.map((property) => (
                      <SelectItem key={property.id} value={property.id}>
                        {property.name} — {property.city}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {state.propertyId ? (
                <div className="space-y-2">
                  <Label>Unit</Label>
                  <Select
                    value={state.unitId}
                    onValueChange={(value) => {
                      const unit = units.find((u) => u.id === value);
                      set({
                        unitId: value,
                        // Seed rent from the unit's market rent, which the agent
                        // then confirms or edits against the signed agreement.
                        rent: unit ? unit.marketRent.amount : state.rent,
                        rentCycle: unit ? unit.rentCycle : state.rentCycle,
                      });
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Choose a unit" />
                    </SelectTrigger>
                    <SelectContent>
                      {units.map((unit) => (
                        <SelectItem
                          key={unit.id}
                          value={unit.id}
                          disabled={unit.status === "occupied"}
                        >
                          {unit.label} · {unit.bedrooms} bed ·{" "}
                          {formatDecimal(unit.marketRent.amount, unit.marketRent.currency)}
                          {unit.status === "occupied" ? " — occupied" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* --------------------------------------------------------- tenant */}
        {state.step === 1 ? (
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading
              title="Who is the tenant?"
              description="One person record throughout — an approved applicant is already here, not a new profile."
            />
            <div className="space-y-2">
              <Label>Person</Label>
              <Select value={state.partyId} onValueChange={(value) => set({ partyId: value })}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose a person" />
                </SelectTrigger>
                <SelectContent>
                  {parties.map((party) => (
                    <SelectItem key={party.id} value={party.id}>
                      {party.name}
                      {party.stage ? ` — ${party.stage}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </section>
        ) : null}

        {/* ---------------------------------------------------- rent and term */}
        {state.step === 2 ? (
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading
              title="Rent and term"
              description="Rent is an amount AND a cycle. Annual rent paid a year in advance is normal in Nigeria."
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="rent">Rent ({currency})</Label>
                <Input
                  id="rent"
                  inputMode="decimal"
                  value={state.rent}
                  onChange={(event) => set({ rent: event.target.value.replace(/[^\d.]/g, "") })}
                  className="tabular"
                />
              </div>
              <div className="space-y-2">
                <Label>Paid</Label>
                <Select
                  value={state.rentCycle}
                  onValueChange={(value) => set({ rentCycle: value as WizardState["rentCycle"] })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="annual">Annually</SelectItem>
                    <SelectItem value="biannual">Twice a year</SelectItem>
                    <SelectItem value="quarterly">Quarterly</SelectItem>
                    <SelectItem value="monthly">Monthly</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="start">Starts</Label>
                <Input
                  id="start"
                  type="date"
                  value={state.startDate}
                  onChange={(event) => set({ startDate: event.target.value })}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="end">Ends</Label>
                <Input
                  id="end"
                  type="date"
                  value={state.endDate}
                  onChange={(event) => set({ endDate: event.target.value })}
                />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="deposit">Deposit held ({currency}), if any</Label>
                <Input
                  id="deposit"
                  inputMode="decimal"
                  value={state.depositAmount}
                  onChange={(event) =>
                    set({ depositAmount: event.target.value.replace(/[^\d.]/g, "") })
                  }
                  className="tabular"
                />
                {quote?.caps.depositCapMonths ? (
                  <p className="text-xs text-muted-foreground">
                    This jurisdiction caps the deposit at {Number(quote.caps.depositCapMonths)}{" "}
                    months' rent.
                  </p>
                ) : null}
              </div>
            </div>
          </section>
        ) : null}

        {/* ----------------------------------------------------------- fees */}
        {state.step === 3 ? (
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading
              title="Fees"
              description="Read from the jurisdiction and already calculated. Edit or remove any row; caps are enforced."
            />

            {quoting ? (
              <Skeleton className="h-40 w-full rounded-lg" />
            ) : quoteError ? (
              <p role="alert" className="text-sm text-overdue">
                {quoteError.message}
              </p>
            ) : (
              <>
                {(quote?.violations ?? []).map((violation) => (
                  <p
                    key={violation.kind}
                    role="alert"
                    className="mb-3 rounded-md bg-overdue-soft px-3 py-2 text-sm text-overdue"
                  >
                    {violation.message}
                  </p>
                ))}

                <ul className="divide-y divide-border">
                  {(quote?.fees ?? [])
                    .filter((fee) => fee.payableBy === "tenant")
                    .map((fee) => {
                      const removed = state.removedFeeKeys.includes(fee.key);
                      return (
                        <li key={fee.key} className={cn("py-3", removed && "opacity-50")}>
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                                {fee.label}
                                {/* The fee stack is exactly where this vocabulary
                                    first hits someone: caution deposit, agency
                                    fee, stamp duty. helpKey has been carried on
                                    ComputedFee all along. */}
                                {fee.helpKey ? <HelpTerm termKey={fee.helpKey} /> : null}
                                {fee.refundable ? <Pill tone="info">Refundable</Pill> : null}
                                {fee.capped ? (
                                  <Pill tone="due">
                                    <Info className="h-3 w-3" /> Capped
                                  </Pill>
                                ) : null}
                              </div>
                              <p className="text-xs text-muted-foreground">
                                {fee.basis === "percent_of_rent"
                                  ? `${Number(fee.value)}% of rent`
                                  : fee.basis === "months_of_rent"
                                    ? `${Number(fee.value)} months' rent`
                                    : "Fixed"}
                                {fee.capped && fee.uncappedAmount
                                  ? ` · reduced from ${formatDecimal(fee.uncappedAmount, currency)} by the local cap`
                                  : ""}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <Input
                                inputMode="decimal"
                                value={state.feeOverrides[fee.key] ?? fee.amount}
                                disabled={removed}
                                onChange={(event) =>
                                  set({
                                    feeOverrides: {
                                      ...state.feeOverrides,
                                      [fee.key]: event.target.value.replace(/[^\d.]/g, ""),
                                    },
                                  })
                                }
                                className="tabular w-36 text-right"
                                aria-label={`${fee.label} amount`}
                              />
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  set({
                                    removedFeeKeys: removed
                                      ? state.removedFeeKeys.filter((k) => k !== fee.key)
                                      : [...state.removedFeeKeys, fee.key],
                                  })
                                }
                                aria-label={
                                  removed ? `Restore ${fee.label}` : `Remove ${fee.label}`
                                }
                              >
                                {removed ? (
                                  <Plus className="h-4 w-4" />
                                ) : (
                                  <Trash2 className="h-4 w-4" />
                                )}
                              </Button>
                            </div>
                          </div>
                        </li>
                      );
                    })}

                  {state.customFees.map((fee, index) => (
                    <li key={index} className="flex items-center gap-2 py-3">
                      <Input
                        value={fee.label}
                        placeholder="What is this fee for?"
                        onChange={(event) => {
                          const next = [...state.customFees];
                          next[index] = { ...fee, label: event.target.value };
                          set({ customFees: next });
                        }}
                      />
                      <Input
                        inputMode="decimal"
                        value={fee.amount}
                        onChange={(event) => {
                          const next = [...state.customFees];
                          next[index] = {
                            ...fee,
                            amount: event.target.value.replace(/[^\d.]/g, ""),
                          };
                          set({ customFees: next });
                        }}
                        className="tabular w-36 text-right"
                        aria-label="Custom fee amount"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          set({ customFees: state.customFees.filter((_, i) => i !== index) })
                        }
                        aria-label="Remove this fee"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </li>
                  ))}
                </ul>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={() =>
                    set({
                      customFees: [
                        ...state.customFees,
                        { label: "", amount: "", refundable: false },
                      ],
                    })
                  }
                >
                  <Plus className="mr-1.5 h-4 w-4" /> Add a custom fee
                </Button>
              </>
            )}
          </section>
        ) : null}

        {/* --------------------------------------------------------- review */}
        {state.step === 4 ? (
          <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <SectionHeading
              title="Review"
              description="The itemised move-in total, and the schedule that will be generated."
            />

            <dl className="mb-4 grid grid-cols-2 gap-3 text-sm">
              <Summary label="Unit" value={selectedUnit?.label ?? "—"} />
              <Summary label="Tenant" value={(selectedParty?.["name"] as string) ?? "—"} />
              <Summary
                label="Rent"
                value={`${formatDecimal(state.rent || "0", currency)} ${state.rentCycle}`}
              />
              <Summary
                label="Term"
                value={`${formatDate(state.startDate)} – ${formatDate(state.endDate)}`}
              />
            </dl>

            <div className="rounded-lg border border-border">
              <div className="border-b border-border px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Due on move-in
              </div>
              <ul className="divide-y divide-border">
                {quote?.schedule[0] ? (
                  <Row
                    label={quote.schedule[0].label}
                    amount={quote.schedule[0].amount}
                    currency={currency}
                  />
                ) : null}
                {activeFees.map((fee) => (
                  <Row
                    key={fee.key}
                    label={fee.label}
                    amount={state.feeOverrides[fee.key] ?? fee.amount}
                    currency={currency}
                    note={fee.refundable ? "refundable" : undefined}
                  />
                ))}
                {state.customFees
                  .filter((fee) => fee.label && fee.amount)
                  .map((fee, index) => (
                    <Row key={index} label={fee.label} amount={fee.amount} currency={currency} />
                  ))}
                <li className="flex items-center justify-between gap-3 bg-muted px-4 py-3">
                  <span className="font-display text-sm font-semibold">Total</span>
                  <span className="tabular font-display text-lg font-semibold">
                    {formatDecimal(String(moveInTotal), currency)}
                  </span>
                </li>
              </ul>
            </div>

            <div className="mt-4 rounded-lg border border-border">
              <div className="border-b border-border px-4 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Payment schedule — {quote?.schedule.length ?? 0}{" "}
                {(quote?.schedule.length ?? 0) === 1 ? "charge" : "charges"}
              </div>
              <ul className="divide-y divide-border">
                {(quote?.schedule ?? []).slice(0, 6).map((period) => (
                  <Row
                    key={period.dueDate}
                    label={`Due ${formatDate(period.dueDate)}`}
                    amount={period.amount}
                    currency={currency}
                  />
                ))}
                {(quote?.schedule.length ?? 0) > 6 ? (
                  <li className="px-4 py-2 text-xs text-muted-foreground">
                    and {(quote?.schedule.length ?? 0) - 6} more
                  </li>
                ) : null}
              </ul>
            </div>

            {create.error ? (
              <p role="alert" className="mt-4 text-sm text-overdue">
                {create.error.message}
              </p>
            ) : null}
          </section>
        ) : null}

        {/* ------------------------------------------------------ navigation */}
        <div className="flex items-center justify-between gap-3">
          <Button
            variant="outline"
            onClick={() => set({ step: Math.max(0, state.step - 1) as Step })}
            disabled={state.step === 0}
          >
            <ArrowLeft className="mr-1.5 h-4 w-4" /> Back
          </Button>

          {state.step < 4 ? (
            <Button
              onClick={() => set({ step: (state.step + 1) as Step })}
              disabled={!canAdvance[state.step]}
            >
              Continue <ArrowRight className="ml-1.5 h-4 w-4" />
            </Button>
          ) : (
            <Button
              disabled={create.isPending || !quote}
              onClick={() =>
                create.mutate(
                  {
                    unitId: state.unitId,
                    partyId: state.partyId,
                    rent: state.rent,
                    rentCycle: state.rentCycle,
                    startDate: state.startDate,
                    endDate: state.endDate,
                    depositAmount: state.depositAmount || null,
                    feeKeys: activeFees.map((fee) => fee.key),
                    feeOverrides: state.feeOverrides,
                    customFees: state.customFees.filter((fee) => fee.label && fee.amount),
                    status: "active",
                  },
                  {
                    onSuccess: (result) => {
                      // The draft is finished, so the saved progress is cleared.
                      window.localStorage.removeItem(STORAGE_KEY);
                      void navigate({
                        to: "/app/tenancies/$tenancyId",
                        params: { tenancyId: result.id },
                      });
                    },
                  },
                )
              }
            >
              {create.isPending ? (
                <>
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Creating…
                </>
              ) : (
                "Create the tenancy"
              )}
            </Button>
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          Your progress is saved as you go, so you can leave this and come back.
        </p>
      </div>
    </AppShell>
  );
}

function Row({
  label,
  amount,
  currency,
  note,
}: {
  label: string;
  amount: string;
  currency: "NGN" | "USD";
  note?: string | undefined;
}) {
  return (
    <li className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
      <span className="min-w-0 truncate">
        {label}
        {note ? <span className="ml-1.5 text-xs text-muted-foreground">{note}</span> : null}
      </span>
      <span className="tabular shrink-0 font-medium">{formatDecimal(amount, currency)}</span>
    </li>
  );
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-medium">{value}</dd>
    </div>
  );
}
