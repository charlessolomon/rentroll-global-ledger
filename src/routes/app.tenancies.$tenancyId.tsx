import { createFileRoute } from "@tanstack/react-router";
import { CheckCircle2, CircleAlert, FileSignature, Receipt } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { QueryState, StatSkeleton } from "@/components/kit/QueryState";
import { RentTimeline } from "@/components/kit/RentTimeline";
import { useTenancy } from "@/lib/queries";
import { DocumentsPanel } from "@/components/documents/DocumentsPanel";
import { RecordThreads } from "@/components/messages/RecordThreads";
import { NotificationLog } from "@/components/kit/NotificationLog";
import { VoidPaymentDialog } from "@/components/money/VoidPaymentDialog";
import { formatDate } from "@/lib/portfolio";
import { CYCLE_LABEL, formatDecimal } from "@/lib/money";
import type { RentCycle } from "@/types";

export const Route = createFileRoute("/app/tenancies/$tenancyId")({
  head: () => ({ meta: [{ title: "Tenancy | Rentroll" }] }),
  component: TenancyDetailPage,
});

const CHARGE_TONE: Record<string, "paid" | "due" | "overdue"> = {
  paid: "paid",
  overdue: "overdue",
  part_paid: "due",
  due: "due",
};

function TenancyDetailPage() {
  const { tenancyId } = Route.useParams();
  const { data, isLoading, error, refetch } = useTenancy(tenancyId);

  const tenancy = data?.tenancy;
  const charges = data?.charges ?? [];
  const payments = data?.payments ?? [];
  const pendingPayments = data?.pendingPayments ?? [];
  const balances = data?.balances ?? [];
  const compliance = data?.compliance ?? [];

  // Only rent charges with a real period belong on the bar. Fees and deposits
  // are points in time, not spans, and would each render as a sliver.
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
      title={(tenancy?.["tenantName"] as string) ?? "Tenancy"}
      subtitle={
        tenancy
          ? `${tenancy["propertyName"] as string} · ${tenancy["unitLabel"] as string}`
          : undefined
      }
    >
      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<StatSkeleton tiles={4} />}
      >
        {tenancy ? (
          <>
            <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
              <StatTile label="Rent" footnote={CYCLE_LABEL[tenancy["rentCycle"] as RentCycle]}>
                <span className="tabular font-display font-semibold">
                  {formatDecimal(
                    (tenancy["rent"] as { amount: string }).amount,
                    (tenancy["rent"] as { currency: "NGN" | "USD" }).currency,
                  )}
                </span>
              </StatTile>

              <StatTile
                label="Term ends"
                footnote={`${tenancy["daysRemaining"] as number} days remaining`}
              >
                <span className="tabular font-display font-semibold">
                  {formatDate(tenancy["endDate"] as string)}
                </span>
              </StatTile>

              {/* Balances are per currency and never added across them. A
                  tenancy is single-currency in practice, but the shape stays
                  honest so nothing downstream learns the wrong habit. */}
              {balances.map((balance) => (
                <StatTile
                  key={balance.currency}
                  label="Outstanding"
                  footnote={`${formatDecimal(balance.received, balance.currency)} received of ${formatDecimal(balance.billed, balance.currency)}`}
                >
                  <span className="tabular font-display font-semibold">
                    {formatDecimal(balance.outstanding, balance.currency)}
                  </span>
                </StatTile>
              ))}

              <StatTile
                label="Deposit held"
                footnote={
                  tenancy["depositHeld"] ? "Refundable — a liability, not income" : "None recorded"
                }
              >
                <span className="tabular font-display font-semibold">
                  {tenancy["depositHeld"]
                    ? formatDecimal(
                        (tenancy["depositHeld"] as { amount: string }).amount,
                        (tenancy["depositHeld"] as { currency: "NGN" | "USD" }).currency,
                      )
                    : "—"}
                </span>
              </StatTile>
            </div>

            {/* THE RENT TIMELINE, full width. The same component renders
                compactly in list rows and stacked on the dashboard; only its
                density changes. */}
            <section className="mt-6 rounded-xl border border-border bg-card p-5 shadow-plate">
              <SectionHeading
                title="Rent timeline"
                description="Filled is paid, hollow is outstanding, hatched is overdue. The vertical rule is today."
              />
              <RentTimeline
                startDate={tenancy["startDate"] as string}
                endDate={tenancy["endDate"] as string}
                segments={rentSegments}
                density="full"
                label={`Rent timeline for ${tenancy["tenantName"] as string}`}
              />
              {rentSegments.length === 0 ? (
                <p className="mt-2 text-xs text-muted-foreground">
                  No rent charges carry a period yet, so there is nothing to plot across the term.
                </p>
              ) : null}
            </section>

            <div className="mt-6 grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
              <div className="space-y-5">
                <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                  <SectionHeading
                    title="Charges"
                    description="What is owed. Status is derived, so overdue is always current."
                  />
                  {charges.length === 0 ? (
                    <EmptyState title="No charges" body="Nothing has been raised yet." />
                  ) : (
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>What it covers</TableHead>
                            <TableHead>Due</TableHead>
                            <TableHead className="text-right">Amount</TableHead>
                            <TableHead className="text-right">Balance due</TableHead>
                            <TableHead>Status</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {charges.map((charge) => {
                            const amount = charge["amount"] as {
                              amount: string;
                              currency: "NGN" | "USD";
                            };
                            const outstanding = charge["outstanding"] as {
                              amount: string;
                              currency: "NGN" | "USD";
                            };
                            const status = charge["status"] as string;
                            return (
                              <TableRow key={charge["id"] as string}>
                                <TableCell className="text-sm">
                                  {charge["label"] as string}
                                  {charge["refundable"] ? (
                                    <span className="ml-2 text-xs text-muted-foreground">
                                      refundable
                                    </span>
                                  ) : null}
                                </TableCell>
                                <TableCell className="tabular text-sm">
                                  {formatDate(charge["dueDate"] as string)}
                                  {(charge["daysLate"] as number) > 0 ? (
                                    <span className="block text-xs text-overdue">
                                      {charge["daysLate"] as number} days late
                                    </span>
                                  ) : null}
                                </TableCell>
                                <TableCell className="tabular text-right text-sm">
                                  {formatDecimal(amount.amount, amount.currency)}
                                </TableCell>
                                <TableCell className="tabular text-right text-sm font-medium">
                                  {formatDecimal(outstanding.amount, outstanding.currency)}
                                </TableCell>
                                <TableCell>
                                  <Pill tone={CHARGE_TONE[status] ?? "due"}>
                                    {status.replace(/_/g, " ")}
                                  </Pill>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  )}
                </section>

                <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                  <SectionHeading
                    title="Payments"
                    description="Money received, and exactly which charges each payment covered"
                  />
                  {pendingPayments.length > 0 ? (
                    <ul className="mb-3 divide-y divide-border rounded-md border border-due/30 bg-due-soft/40">
                      {pendingPayments.map((pending) => (
                        <li
                          key={pending.id}
                          className="flex items-center justify-between gap-3 px-3 py-2.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-xs text-muted-foreground">
                                {pending.reference}
                              </span>
                              <Pill tone="due">Pending</Pill>
                            </div>
                            <div className="text-xs text-muted-foreground">
                              Online payment started {formatDate(pending.startedAt.slice(0, 10))}
                              {pending.gateway ? ` · ${pending.gateway}` : ""} · not yet confirmed
                              by the processor
                            </div>
                          </div>
                          <div className="tabular text-right text-sm text-muted-foreground">
                            {formatDecimal(pending.amount.amount, pending.amount.currency)}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {payments.length === 0 ? (
                    <EmptyState
                      icon={<Receipt className="h-6 w-6" />}
                      title="No payments yet"
                      body="Record one from the Payments screen."
                    />
                  ) : (
                    <ul className="divide-y divide-border">
                      {payments.map((payment) => {
                        const amount = payment["amount"] as {
                          amount: string;
                          currency: "NGN" | "USD";
                        };
                        const allocations = (payment["allocations"] ?? []) as Array<{
                          chargeId: string;
                          label: string;
                          amount: string;
                        }>;
                        const voided = payment["voided"] as boolean;
                        const voidReason = payment["voidReason"] as string | null;
                        const reference = payment["reference"] as string;
                        return (
                          <li key={payment["id"] as string} className="py-3">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs text-muted-foreground">
                                    {reference}
                                  </span>
                                  {/* A void is an EVENT, not a deletion. The row
                                      stays visible with its allocations intact. */}
                                  {voided ? (
                                    <Pill tone="overdue">Voided</Pill>
                                  ) : (
                                    <Pill tone="paid">Payment received</Pill>
                                  )}
                                </div>
                                <div className="text-xs text-muted-foreground">
                                  {formatDate(payment["receivedOn"] as string)} ·{" "}
                                  {String(payment["method"]).replace(/_/g, " ")}
                                  {payment["recordedByName"]
                                    ? ` · recorded by ${payment["recordedByName"] as string}`
                                    : ""}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <div
                                  className={
                                    voided
                                      ? "tabular text-right text-sm text-muted-foreground line-through"
                                      : "tabular text-right text-sm font-medium"
                                  }
                                >
                                  {formatDecimal(amount.amount, amount.currency)}
                                </div>
                                <VoidPaymentDialog
                                  paymentId={payment["id"] as string}
                                  reference={reference}
                                  amount={amount}
                                  voided={voided}
                                />
                              </div>
                            </div>

                            {voided && voidReason ? (
                              <p className="mt-1 text-xs text-muted-foreground">
                                Voided: {voidReason}
                              </p>
                            ) : null}

                            {allocations.length > 0 ? (
                              <ul className="mt-2 space-y-0.5 pl-3">
                                {allocations.map((allocation) => (
                                  <li
                                    key={allocation.chargeId}
                                    className="flex justify-between text-xs text-muted-foreground"
                                  >
                                    <span className="truncate">→ {allocation.label}</span>
                                    <span className="tabular ml-3 shrink-0">
                                      {formatDecimal(allocation.amount, amount.currency)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="mt-1 pl-3 text-xs text-muted-foreground">
                                Not yet applied to any charge
                              </p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <DocumentsPanel
                  tenancyId={tenancyId}
                  jurisdictionCode={tenancy["jurisdictionCode"] as string | undefined}
                  suggestedSigners={[
                    {
                      name: tenancy["tenantName"] as string,
                      partyId: tenancy["partyId"] as string | undefined,
                    },
                  ]}
                />
              </div>

              <div className="space-y-5">
                <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                  <SectionHeading title="Compliance" description="Protection for you, not admin" />
                  {compliance.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      Nothing required in this jurisdiction.
                    </p>
                  ) : (
                    <ul className="space-y-3">
                      {compliance.map((task) => {
                        const overdue = task["overdue"] as boolean;
                        const done = task["status"] === "done" || task["status"] === "waived";
                        return (
                          <li key={task["id"] as string} className="flex items-start gap-2.5">
                            {done ? (
                              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-paid" />
                            ) : (
                              <CircleAlert
                                className={
                                  overdue
                                    ? "mt-0.5 h-4 w-4 shrink-0 text-overdue"
                                    : "mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                                }
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="text-sm">{task["label"] as string}</div>
                              {task["dueDate"] ? (
                                <div
                                  className={
                                    overdue
                                      ? "text-xs font-medium text-overdue"
                                      : "text-xs text-muted-foreground"
                                  }
                                >
                                  {overdue ? "Overdue — " : "Due "}
                                  {formatDate(task["dueDate"] as string)}
                                </div>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                  <SectionHeading title="Registration" />
                  {tenancy["registrationStatus"] ? (
                    <div className="space-y-2">
                      <Pill
                        tone={
                          tenancy["registrationStatus"] === "registered"
                            ? "paid"
                            : tenancy["registrationStatus"] === "rejected"
                              ? "overdue"
                              : "due"
                        }
                      >
                        {String(tenancy["registrationStatus"]).replace(/_/g, " ")}
                      </Pill>
                      {tenancy["registrationReference"] ? (
                        <p className="font-mono text-xs text-muted-foreground">
                          {tenancy["registrationReference"] as string}
                        </p>
                      ) : null}
                      <p className="text-xs text-muted-foreground">
                        The tenant carries the legal duty to register, so this status also appears
                        on their portal.
                      </p>
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Not required in this jurisdiction.
                    </p>
                  )}
                </section>

                <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                  <SectionHeading title="Agreement" />
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <FileSignature className="h-4 w-4" aria-hidden />
                    {tenancy["signedOn"]
                      ? `Signed ${formatDate(tenancy["signedOn"] as string)}`
                      : "Not yet signed"}
                  </div>
                </section>

                <RecordThreads
                  kind="tenancy"
                  subjectId={tenancyId}
                  defaultSubject={`${tenancy["tenantName"] as string} — ${tenancy["unitLabel"] as string}`}
                  description="The tenant is added for you. Drafting a reminder happens inside the thread."
                />

                <NotificationLog
                  subjectType="Tenancy"
                  subjectId={tenancyId}
                  title="What we sent about this tenancy"
                />
              </div>
            </div>
          </>
        ) : null}
      </QueryState>
    </AppShell>
  );
}
