import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
  CheckCircle2,
  Loader2,
  MessageSquareWarning,
  Receipt,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { ConditionReportCard } from "@/components/inspections/ConditionReportCard";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Receipt as ReceiptCard } from "@/components/kit/Receipt";
import { PhotoCapture } from "@/components/kit/PhotoCapture";
import { QueryState, StatSkeleton } from "@/components/kit/QueryState";
import { Skeleton } from "@/components/ui/skeleton";
import { RentTimeline } from "@/components/kit/RentTimeline";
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
import {
  useCollectPayment,
  useJurisdiction,
  usePortal,
  useReceipt,
  useReportProblem,
} from "@/lib/queries";
import { TenantMessages } from "@/components/messages/TenantMessages";
import { formatDate } from "@/lib/portfolio";
import { formatDecimal } from "@/lib/money";

export const Route = createFileRoute("/app/portal")({
  head: () => ({
    meta: [
      { title: "My home | Rentroll" },
      {
        name: "description",
        content:
          "What you owe, how to pay, your receipts and a way to report a problem — for the person living in the property.",
      },
    ],
  }),
  component: TenantPortal,
});

/**
 * THE TENANT INTERFACE.
 *
 * Four things: what I owe, pay, my receipts, report a problem. Understandable
 * in five seconds.
 *
 * PLAIN LANGUAGE IS A HARD RULE HERE. No "charge", no "arrears", no "tenancy",
 * no "allocation". A person who has just moved in should not have to learn the
 * industry's vocabulary to find out whether they are up to date. The same data
 * is called something else three screens away, and that is correct.
 *
 * The AGENT's brand sits at the top, not ours — a tenant deals with Ashgrove
 * Estates, not with the software Ashgrove happens to use.
 */
function TenantPortal() {
  const { data, isLoading, error, refetch } = usePortal();
  const [reporting, setReporting] = useState(false);
  const [openReceipt, setOpenReceipt] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);

  const tenancy = data?.tenancies[0];
  const charges = data?.charges ?? [];
  const payments = data?.payments ?? [];
  const balances = data?.balances ?? [];
  const workOrders = data?.workOrders ?? [];
  const conditionReports = data?.conditionReports ?? [];
  const pendingPayments = data?.pendingPayments ?? [];
  const organisation = data?.organisation;

  const { jurisdiction } = useJurisdiction(tenancy?.jurisdictionCode);
  const dateFormat = jurisdiction?.dateFormat;

  const unpaid = charges
    .filter((charge) => charge.status !== "paid")
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const nextDue = unpaid[0];
  const overdue = unpaid.filter((charge) => charge.status === "overdue");

  const rentSegments = charges
    .filter((charge) => charge.kind === "rent" && charge.periodStart && charge.periodEnd)
    .map((charge) => ({
      id: charge.id,
      label: charge.label,
      periodStart: charge.periodStart as string,
      periodEnd: charge.periodEnd as string,
      amount: charge.amount,
      outstanding: charge.outstanding,
      status: charge.status,
      daysLate: charge.daysLate,
    }));

  return (
    <AppShell
      title="My home"
      subtitle={organisation ? `Looked after by ${organisation.name}` : undefined}
      actions={
        tenancy ? (
          <Button className="h-11" onClick={() => setReporting(true)}>
            <MessageSquareWarning className="mr-1.5 h-4 w-4" /> Report a problem
          </Button>
        ) : null
      }
    >
      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<StatSkeleton tiles={2} />}
        isEmpty={!tenancy}
        empty={
          <EmptyState
            title="Nothing here yet"
            body="When your agreement is set up, everything about your home appears here."
          />
        }
      >
        {tenancy ? (
          <div className="space-y-6">
            {/* WHAT I OWE — the first question, answered before anything else. */}
            <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h2 className="font-display text-sm font-semibold">What you owe</h2>
              {balances.length === 0 ? (
                <div className="mt-3 flex items-center gap-2 text-paid">
                  <CheckCircle2 className="h-6 w-6" aria-hidden />
                  <span className="font-display text-2xl font-semibold">You are up to date</span>
                </div>
              ) : (
                <div className="mt-3 space-y-3">
                  {balances.map((balance) => (
                    <div key={balance.currency}>
                      <div
                        className={
                          overdue.length > 0
                            ? "tabular font-display text-3xl font-semibold text-overdue"
                            : "tabular font-display text-3xl font-semibold"
                        }
                      >
                        {formatDecimal(balance.outstanding, balance.currency)}
                      </div>
                      {nextDue ? (
                        <p className="mt-1 text-sm text-muted-foreground">
                          Next payment due {formatDate(nextDue.dueDate, dateFormat)}
                          {nextDue.status === "overdue" ? ` — ${nextDue.daysLate} days late` : ""}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-4 flex flex-wrap gap-2">
                <Button
                  className="h-11 flex-1 sm:flex-none"
                  disabled={balances.length === 0}
                  onClick={() => setPaying(true)}
                >
                  <Wallet className="mr-1.5 h-4 w-4" /> Pay now
                </Button>
              </div>
              {/* The app is the ledger, never the wallet. Money settles directly
                  to the agent's own processor; we never hold or move it. */}
              <p className="mt-2 text-xs text-muted-foreground">
                Payments go straight to {organisation?.name ?? "your agent"}. Rentroll never holds
                your money.
              </p>
            </section>

            <ConditionReportCard reports={conditionReports} dateFormat={dateFormat} />

            <div className="grid gap-4 sm:grid-cols-2">
              <StatTile
                label="Your rent"
                footnote={`Paid ${CYCLE_WORDS[tenancy.rentCycle] ?? tenancy.rentCycle}`}
              >
                <span className="tabular font-display font-semibold">
                  {formatDecimal(tenancy.rent.amount, tenancy.rent.currency)}
                </span>
              </StatTile>
              <StatTile
                label="Your agreement ends"
                footnote={
                  tenancy.daysRemaining >= 0
                    ? `${tenancy.daysRemaining} days from today`
                    : "Already passed"
                }
              >
                <span className="tabular font-display font-semibold">
                  {formatDate(tenancy.endDate, dateFormat)}
                </span>
              </StatTile>
            </div>

            {rentSegments.length > 0 ? (
              <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <SectionHeading
                  title="Your payments across the year"
                  description="Filled means paid. The line shows today."
                />
                <RentTimeline
                  startDate={tenancy.startDate}
                  endDate={tenancy.endDate}
                  segments={rentSegments}
                  dateFormat={dateFormat}
                  density="full"
                  label="Your rent payments across the agreement"
                />
              </section>
            ) : null}

            {/* MESSAGES. A tenant replies here; they raise a problem through
                the button above, which attaches photographs to a real job. */}
            <TenantMessages agentName={organisation?.name ?? "your agent"} />

            {/* MY RECEIPTS */}
            <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <SectionHeading
                title="Your receipts"
                description="Every payment you have made, and what it covered"
              />
              {pendingPayments.length > 0 ? (
                <ul className="mb-3 space-y-2">
                  {pendingPayments.map((pending) => (
                    <li
                      key={pending.id}
                      className="flex items-center justify-between gap-3 rounded-md bg-due-soft px-3 py-2.5 text-sm"
                    >
                      <span>
                        <span className="font-medium">Pending</span> — started{" "}
                        {formatDate(pending.startedAt.slice(0, 10), dateFormat)}, waiting for your
                        bank to confirm
                      </span>
                      <span className="tabular shrink-0">
                        {formatDecimal(pending.amount.amount, pending.amount.currency)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {payments.length === 0 ? (
                <EmptyState
                  icon={<Receipt className="h-6 w-6" />}
                  title="No payments yet"
                  body="Once you have paid, your receipts appear here to keep or share."
                />
              ) : (
                <ul className="divide-y divide-border">
                  {payments.map((payment) => (
                    <li key={payment.id} className="py-3">
                      {/* Tapping a payment opens the receipt — the artifact the
                          tenant actually keeps and forwards. 44px target. */}
                      <button
                        type="button"
                        onClick={() => setOpenReceipt(payment.id)}
                        className="focus-ringed w-full rounded-md text-left"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium">
                              {formatDate(payment.receivedOn, dateFormat)}
                            </div>
                            <div className="font-mono text-xs text-muted-foreground">
                              {payment.reference}
                            </div>
                          </div>
                          <div className="tabular text-right text-sm font-semibold">
                            {formatDecimal(payment.amount.amount, payment.amount.currency)}
                            <span className="block text-xs font-normal text-muted-foreground">
                              View receipt
                            </span>
                          </div>
                        </div>
                      </button>
                      {payment.allocations.length > 0 ? (
                        <ul className="mt-1.5 space-y-0.5 pl-3">
                          {payment.allocations.map((allocation) => (
                            <li
                              key={allocation.chargeId}
                              className="flex justify-between text-xs text-muted-foreground"
                            >
                              <span className="truncate">→ {allocation.label}</span>
                              <span className="tabular ml-3 shrink-0">
                                {formatDecimal(allocation.amount, payment.amount.currency)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* PROBLEMS REPORTED */}
            {workOrders.length > 0 ? (
              <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <SectionHeading title="Problems you reported" />
                <ul className="divide-y divide-border">
                  {workOrders.map((order) => (
                    <li key={order.id} className="flex items-center justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{order.title}</div>
                        <div className="text-xs text-muted-foreground">
                          {formatDate(order.reportedOn, dateFormat)} · {order.reference}
                        </div>
                      </div>
                      <Pill tone={order.status === "closed" ? "paid" : "due"}>
                        {order.status === "closed" ? "Fixed" : "Being looked at"}
                      </Pill>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {/* The tenant carries the legal duty to register in Lagos, so the
                status is shown to them, not only to the agent. */}
            {tenancy.registrationStatus ? (
              <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
                  <ShieldCheck className="h-4 w-4" /> Your agreement registration
                </h3>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Pill
                    tone={
                      tenancy.registrationStatus === "registered"
                        ? "paid"
                        : tenancy.registrationStatus === "rejected"
                          ? "overdue"
                          : "due"
                    }
                  >
                    {tenancy.registrationStatus.replace(/_/g, " ")}
                  </Pill>
                  {tenancy.registrationReference ? (
                    <span className="font-mono text-xs text-muted-foreground">
                      {tenancy.registrationReference}
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Registering your agreement is your responsibility under Lagos rules.{" "}
                  {organisation?.name ?? "Your agent"} prepares the paperwork for you.
                </p>
              </section>
            ) : null}

            {organisation?.support_phone || organisation?.support_email ? (
              <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <h3 className="font-display text-sm font-semibold">Need to talk to someone?</h3>
                <div className="mt-2 space-y-1 text-sm">
                  {organisation.support_phone ? (
                    <a
                      href={`tel:${organisation.support_phone}`}
                      className="focus-ringed block hover:underline"
                    >
                      {organisation.support_phone}
                    </a>
                  ) : null}
                  {organisation.support_email ? (
                    <a
                      href={`mailto:${organisation.support_email}`}
                      className="focus-ringed block hover:underline"
                    >
                      {organisation.support_email}
                    </a>
                  ) : null}
                </div>
              </section>
            ) : null}
          </div>
        ) : null}
      </QueryState>

      <ReceiptDialog paymentId={openReceipt} onClose={() => setOpenReceipt(null)} />

      {tenancy ? (
        <ReportProblemDialog open={reporting} onOpenChange={setReporting} tenancyId={tenancy.id} />
      ) : null}

      <HowToPayDialog
        open={paying}
        onOpenChange={setPaying}
        organisation={organisation}
        balances={balances}
        tenancyId={tenancy?.id ?? null}
        onlineCurrencies={data?.onlinePaymentCurrencies ?? []}
      />
    </AppShell>
  );
}

const CYCLE_WORDS: Record<string, string> = {
  annual: "once a year",
  biannual: "twice a year",
  quarterly: "every three months",
  monthly: "every month",
};

const PROBLEM_CATEGORIES = [
  "Plumbing",
  "Electrical",
  "Water supply",
  "Generator or power",
  "Air conditioning",
  "Doors, locks and windows",
  "Pests",
  "Something else",
];

/**
 * Report a problem — camera first.
 *
 * Urgency is asked in the tenant's terms, not as an enum. "There is water
 * coming in right now" is something a person can answer; "emergency / high /
 * normal / low" is a triage scale they have to guess at.
 */
function ReportProblemDialog({
  open,
  onOpenChange,
  tenancyId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenancyId: string;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [severity, setSeverity] = useState<"normal" | "emergency">("normal");
  const [photos, setPhotos] = useState<string[]>([]);
  const [reference, setReference] = useState<string | null>(null);

  const mutation = useReportProblem();

  function reset() {
    setTitle("");
    setDescription("");
    setCategory("");
    setSeverity("normal");
    setPhotos([]);
    setReference(null);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : reset())}>
      <DialogContent className="max-w-md">
        {reference ? (
          <>
            <DialogHeader>
              <DialogTitle>Thank you — we have it</DialogTitle>
              <DialogDescription>
                Your reference is <span className="font-mono">{reference}</span>. You can see
                progress on this screen.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button onClick={reset} className="h-11">
                Done
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Report a problem</DialogTitle>
              <DialogDescription>
                A photograph helps more than anything else. Take one if you can.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <PhotoCapture
                kind="work-order"
                value={photos}
                onChange={setPhotos}
                label="Take a photograph"
                max={4}
              />

              <div className="space-y-2">
                <Label htmlFor="problem-title">What is wrong?</Label>
                <Input
                  id="problem-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="The kitchen tap is leaking"
                  className="h-11"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="problem-category">What kind of problem?</Label>
                <Select value={category} onValueChange={setCategory}>
                  <SelectTrigger id="problem-category" className="h-11">
                    <SelectValue placeholder="Choose one" />
                  </SelectTrigger>
                  <SelectContent>
                    {PROBLEM_CATEGORIES.map((option) => (
                      <SelectItem key={option} value={option}>
                        {option}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="problem-detail">Anything else we should know?</Label>
                <Textarea
                  id="problem-detail"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  rows={3}
                  placeholder="It started yesterday and it is getting worse."
                />
              </div>

              <label className="flex items-start gap-2.5 rounded-md border border-border p-3 text-sm">
                <input
                  type="checkbox"
                  checked={severity === "emergency"}
                  onChange={(event) => setSeverity(event.target.checked ? "emergency" : "normal")}
                  className="mt-0.5 h-4 w-4"
                />
                <span>
                  This is dangerous or causing damage right now
                  <span className="block text-xs text-muted-foreground">
                    Flooding, no power, a broken lock, or anything unsafe.
                  </span>
                </span>
              </label>

              {mutation.error ? (
                <p role="alert" className="text-sm text-overdue">
                  {mutation.error.message}
                </p>
              ) : null}
            </div>

            <DialogFooter className="gap-2">
              <Button variant="outline" onClick={reset} className="h-11">
                Cancel
              </Button>
              <Button
                className="h-11"
                disabled={title.trim().length < 3 || mutation.isPending}
                onClick={() =>
                  mutation.mutate(
                    {
                      tenancyId,
                      title: title.trim(),
                      description: description.trim(),
                      urgency: severity,
                      photos,
                      ...(category ? { category } : {}),
                    },
                    { onSuccess: (result) => setReference(result.reference) },
                  )
                }
              >
                {mutation.isPending ? (
                  <>
                    <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Sending…
                  </>
                ) : (
                  "Send"
                )}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A receipt, in a sheet.
 *
 * Fetched on open rather than with the payment list: a tenant with three years
 * of history has no reason to download thirty receipts to look at one, and the
 * receipt payload carries the organisation's branding and the full itemisation.
 */
function ReceiptDialog({ paymentId, onClose }: { paymentId: string | null; onClose: () => void }) {
  const { data, isLoading, error } = useReceipt(paymentId ?? undefined);

  return (
    <Dialog open={paymentId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md p-0">
        <DialogHeader className="sr-only">
          <DialogTitle>Your receipt</DialogTitle>
        </DialogHeader>
        {isLoading ? (
          <div className="p-6">
            <Skeleton className="h-64 w-full rounded-xl" />
          </div>
        ) : error ? (
          <p role="alert" className="p-6 text-sm text-overdue">
            {error.message}
          </p>
        ) : data ? (
          // ReceiptCard, not Receipt — `Receipt` is the lucide icon imported
          // above for the empty state, and using it here would silently render
          // an icon instead of the receipt.
          <ReceiptCard data={data} className="p-4" />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * HOW TO PAY.
 *
 * The app is the ledger, never the wallet. There is no card form here and there
 * never will be: each organisation connects its own payment processor and funds
 * settle directly to them. Pretending otherwise — a "Pay" button that appears to
 * take money we never touch — would be the single most misleading thing this
 * product could show a tenant.
 *
 * So this says what to do, in plain language, with the agent's own contact
 * details and the exact figure. Most Nigerian rent arrives by transfer; the
 * useful thing is the amount, who to send it to, and a reminder to keep the
 * reference — not a payment form.
 */
function HowToPayDialog({
  open,
  onOpenChange,
  organisation,
  balances,
  tenancyId,
  onlineCurrencies,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organisation:
    { name: string; support_email: string | null; support_phone: string | null } | null | undefined;
  balances: Array<{ currency: "NGN" | "USD"; outstanding: string }>;
  tenancyId: string | null;
  onlineCurrencies: Array<"NGN" | "USD">;
}) {
  const agent = organisation?.name ?? "your agent";
  const owing = balances.filter((balance) => Number(balance.outstanding) > 0);
  const collect = useCollectPayment();

  /**
   * Sending the payer to the provider is a full page navigation, not a fetch.
   * The hosted page has to own the address bar so the padlock and the domain
   * the payer is trusting are the provider's own — which is also the only
   * thing standing between a tenant and a convincing fake payment screen.
   */
  function payOnline(currency: "NGN" | "USD", amount: string) {
    if (!tenancyId) return;
    collect.mutate(
      { tenancyId, amount, currency },
      { onSuccess: (result) => window.location.assign(result.redirectUrl) },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Paying {agent}</DialogTitle>
          <DialogDescription>
            Your money goes straight to {agent}. Rentroll never holds it.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {owing.length > 0 ? (
            <div className="rounded-lg border border-border bg-surface p-4">
              <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">
                Amount outstanding
              </p>
              {owing.map((balance) => (
                <p
                  key={balance.currency}
                  className="tabular mt-1 font-display text-2xl font-semibold"
                >
                  {formatDecimal(balance.outstanding, balance.currency)}
                </p>
              ))}
            </div>
          ) : (
            <p className="text-sm">You are up to date. Nothing is outstanding.</p>
          )}

          {/* ONLINE, where the agency has connected an account for that
              currency. Offered only when it will actually work: a button that
              sometimes fails teaches people not to trust the button. */}
          {owing
            .filter((balance) => onlineCurrencies.includes(balance.currency))
            .map((balance) => (
              <Button
                key={`pay-${balance.currency}`}
                className="h-11 w-full"
                disabled={collect.isPending}
                onClick={() => payOnline(balance.currency, balance.outstanding)}
              >
                {collect.isPending ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Wallet className="mr-1.5 h-4 w-4" />
                )}
                Pay {formatDecimal(balance.outstanding, balance.currency)} online
              </Button>
            ))}

          {collect.isError ? (
            <p className="text-sm text-destructive">
              {collect.error.message} Nothing has been charged.
            </p>
          ) : null}

          {owing.some((balance) => onlineCurrencies.includes(balance.currency)) ? (
            <p className="text-xs text-muted-foreground">
              You will be taken to {agent}&rsquo;s payment provider. Your receipt appears here once
              they confirm the payment — which can take a few minutes for a bank transfer.
            </p>
          ) : null}

          <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">
            {owing.some((balance) => onlineCurrencies.includes(balance.currency))
              ? "Or pay directly"
              : "How to pay"}
          </p>

          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>
              Contact {agent} for their account details if you do not have them already. They are
              the only people who should give you those.
            </li>
            <li>
              Send the amount above by transfer, card, cash, USSD or POS — whichever they take.
            </li>
            <li>
              <span className="font-medium">Keep the reference.</span> Send it to {agent} so they
              can match your payment straight away. Your receipt appears on this screen once they
              do.
            </li>
          </ol>

          {organisation?.support_phone || organisation?.support_email ? (
            <div className="rounded-lg border border-border p-4 text-sm">
              <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">
                Reaching {agent}
              </p>
              {organisation.support_phone ? (
                <a
                  href={`tel:${organisation.support_phone}`}
                  className="focus-ringed mt-1.5 block min-h-11 py-2 text-primary hover:underline"
                >
                  {organisation.support_phone}
                </a>
              ) : null}
              {organisation.support_email ? (
                <a
                  href={`mailto:${organisation.support_email}`}
                  className="focus-ringed block min-h-11 py-2 text-primary hover:underline"
                >
                  {organisation.support_email}
                </a>
              ) : null}
            </div>
          ) : null}

          {/* Said plainly, because tenants are targeted by exactly this fraud. */}
          <p className="text-xs text-muted-foreground">
            Never send rent to account details that arrive by text or email without checking them by
            phone first.
          </p>
        </div>

        <DialogFooter>
          <Button className="h-11 w-full" onClick={() => onOpenChange(false)}>
            Got it
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
