import { Link, createFileRoute, useParams } from "@tanstack/react-router";
import {
  ArrowLeft, ClipboardList, FileCheck2, Landmark, ReceiptText, ShieldCheck, Wallet,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { CurrencyStack, MoneyText, RentText } from "@/components/kit/Money";
import { ChargeStatusPill, Pill, TenancyStatusPill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  getJurisdiction, getParty, getProperty, getTenancy, getUnit, getUser,
  listAllocations, listChargesForTenancy, listPaymentsForTenancy,
} from "@/data";
import { formatMoney } from "@/lib/money";
import {
  CHARGE_KIND_LABEL, PAYMENT_METHOD_LABEL, REGISTRATION_STATUS_LABEL,
  allocationsForPayment, balanceOf, billedTotal, daysLate, outstandingOf, receivedTotal,
} from "@/lib/ledger";
import { daysUntil, formatDate } from "@/lib/portfolio";
import { can } from "@/lib/permissions";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app/tenancies/$tenancyId")({
  head: () => ({
    meta: [
      { title: "Tenancy | Rentroll" },
      {
        name: "description",
        content:
          "One tenancy in full: rent cycle, deposit held, charge schedule, payments received and statutory registration.",
      },
      { property: "og:title", content: "Tenancy | Rentroll" },
      {
        property: "og:description",
        content: "Charge schedule, payments received and registration status for a single tenancy.",
      },
    ],
  }),
  component: TenancyDetail,
});

function TenancyDetail() {
  const { tenancyId } = useParams({ from: "/app/tenancies/$tenancyId" });
  const { session } = useSession();
  const tenancy = getTenancy(session, tenancyId);

  if (!tenancy) {
    return (
      <AppShell title="Tenancy">
        <EmptyState
          icon={<ClipboardList className="h-7 w-7" />}
          title="Not available"
          body="This tenancy is outside your organisation or your property scope."
          action={
            <Button asChild variant="outline" size="sm">
              <Link to="/app/tenancies">Back to tenancies</Link>
            </Button>
          }
        />
      </AppShell>
    );
  }

  const property = getProperty(session, tenancy.propertyId);
  const unit = getUnit(session, tenancy.unitId);
  const party = getParty(session, tenancy.partyId);
  const juris = getJurisdiction(property?.jurisdictionCode ?? "");
  const charges = listChargesForTenancy(session, tenancy.id);
  const payments = listPaymentsForTenancy(session, tenancy.id);
  const allocations = listAllocations(session);
  const balance = balanceOf(charges);
  const daysLeft = daysUntil(tenancy.endDate);
  const canRecord = can(session, "payment.record", tenancy);

  return (
    <AppShell
      title={party?.name ?? "Tenancy"}
      subtitle={`${property?.name ?? "Property"} · ${unit?.label ?? "Unit"} · ${juris?.label ?? ""}`}
      actions={
        <>
          <Button asChild variant="ghost" size="sm" className="gap-1.5">
            <Link to="/app/tenancies">
              <ArrowLeft className="h-4 w-4" /> All tenancies
            </Link>
          </Button>
          {canRecord ? (
            <Button size="sm" className="gap-1.5">
              <Wallet className="h-4 w-4" /> Record payment
            </Button>
          ) : null}
        </>
      }
    >
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <StatTile label="Contracted rent" footnote={`Deposit held ${formatMoney(tenancy.depositHeld)}`}>
              <RentText rent={tenancy.rent} cycle={tenancy.rentCycle} className="text-xl font-display font-semibold" />
            </StatTile>
            <StatTile
              label="Balance owing"
              footnote={balance.length === 0 ? "Nothing outstanding" : "Across open charges"}
            >
              <CurrencyStack totals={balance} tone="due" className="text-2xl" emptyLabel="Clear" />
            </StatTile>
            <StatTile
              label="Term ends"
              footnote={
                daysLeft >= 0
                  ? `${daysLeft} days left · ${juris?.noticePeriodDays ?? 0} days notice`
                  : `Ended ${Math.abs(daysLeft)} days ago`
              }
            >
              <span className="tabular font-display text-xl font-semibold">
                {formatDate(tenancy.endDate, juris?.dateFormat)}
              </span>
            </StatTile>
          </div>

          <Tabs defaultValue="charges">
            <div className="-mx-1 overflow-x-auto px-1 pb-1">
<TabsList className="w-max justify-start">
              <TabsTrigger value="charges">Charge schedule</TabsTrigger>
              <TabsTrigger value="payments">Payments</TabsTrigger>
              <TabsTrigger value="terms">Terms</TabsTrigger>
            </TabsList>
</div>

            <TabsContent value="charges" className="mt-4">
              {charges.length === 0 ? (
                <EmptyState
                  icon={<ReceiptText className="h-7 w-7" />}
                  title="No charges raised"
                  body="Rent, fees and service charges raised on this tenancy appear here."
                />
              ) : (
                <div className="overflow-hidden rounded-xl border border-border bg-card">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Charge</TableHead>
                        <TableHead>Due</TableHead>
                        <TableHead className="text-right">Billed</TableHead>
                        <TableHead className="text-right">Outstanding</TableHead>
                        <TableHead className="text-right">Status</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {charges.map((charge) => {
                        const late = daysLate(charge);
                        return (
                          <TableRow key={charge.id}>
                            <TableCell>
                              <div className="text-sm font-medium">{charge.label}</div>
                              <div className="text-xs text-muted-foreground">
                                {CHARGE_KIND_LABEL[charge.kind]}
                                {charge.refundable ? " · refundable" : ""}
                              </div>
                            </TableCell>
                            <TableCell className="text-sm">
                              <div className="tabular">
                                {formatDate(charge.dueDate, juris?.dateFormat)}
                              </div>
                              {late > 0 && charge.status !== "paid" ? (
                                <div className="text-xs text-overdue">{late} days late</div>
                              ) : null}
                            </TableCell>
                            <TableCell className="text-right">
                              <MoneyText value={charge.amount} className="text-sm" />
                            </TableCell>
                            <TableCell className="text-right">
                              <MoneyText
                                value={outstandingOf(charge)}
                                tone={charge.status === "paid" ? "muted" : "due"}
                                className="text-sm"
                              />
                            </TableCell>
                            <TableCell className="text-right">
                              <ChargeStatusPill status={charge.status} />
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
              <div className="mt-3 flex flex-wrap gap-6 px-1 text-xs text-muted-foreground">
                <span>
                  Billed:{" "}
                  <CurrencyStack totals={billedTotal(charges)} className="inline-flex text-xs" />
                </span>
                <span>
                  Received:{" "}
                  <CurrencyStack totals={receivedTotal(payments)} className="inline-flex text-xs" />
                </span>
              </div>
            </TabsContent>

            <TabsContent value="payments" className="mt-4">
              {payments.length === 0 ? (
                <EmptyState
                  icon={<Wallet className="h-7 w-7" />}
                  title="No payments recorded"
                  body="Every payment recorded against this tenancy is listed here with its allocation."
                />
              ) : (
                <div className="overflow-hidden rounded-xl border border-border bg-card">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Received</TableHead>
                        <TableHead>Method and reference</TableHead>
                        <TableHead>Applied to</TableHead>
                        <TableHead className="text-right">Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {payments.map((payment) => {
                        const applied = allocationsForPayment(allocations, payment.id);
                        const recorder = getUser(payment.recordedByUserId);
                        return (
                          <TableRow key={payment.id}>
                            <TableCell className="tabular text-sm">
                              {formatDate(payment.receivedOn, juris?.dateFormat)}
                            </TableCell>
                            <TableCell className="text-sm">
                              <div>{PAYMENT_METHOD_LABEL[payment.method]}</div>
                              <div className="text-xs text-muted-foreground">
                                {payment.reference}
                                {recorder ? ` · recorded by ${recorder.name}` : ""}
                              </div>
                            </TableCell>
                            <TableCell className="text-sm">
                              {applied.length === 0 ? (
                                <Pill tone="due">Unapplied</Pill>
                              ) : (
                                <div className="space-y-0.5">
                                  {applied.map((allocation) => (
                                    <div key={allocation.id} className="text-xs text-muted-foreground">
                                      {charges.find((c) => c.id === allocation.chargeId)?.label ??
                                        allocation.chargeId}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              <MoneyText
                                value={payment.amount}
                                tone={payment.voided ? "muted" : "paid"}
                                className="text-sm"
                              />
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              )}
            </TabsContent>

            <TabsContent value="terms" className="mt-4">
              <div className="rounded-xl border border-border bg-card p-5">
                <dl className="grid grid-cols-2 gap-5 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">Term</dt>
                    <dd className="tabular">
                      {formatDate(tenancy.startDate, juris?.dateFormat)} to{" "}
                      {formatDate(tenancy.endDate, juris?.dateFormat)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Rent</dt>
                    <dd>
                      <RentText rent={tenancy.rent} cycle={tenancy.rentCycle} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Deposit held</dt>
                    <dd>
                      <MoneyText value={tenancy.depositHeld} />
                      {juris?.depositCapMonths
                        ? ` · cap ${juris.depositCapMonths} months`
                        : ""}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Notice period</dt>
                    <dd className="tabular">{juris?.noticePeriodDays ?? 0} days</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Status</dt>
                    <dd>
                      <TenancyStatusPill status={tenancy.status} />
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">Jurisdiction</dt>
                    <dd>{juris?.label ?? property?.jurisdictionCode}</dd>
                  </div>
                </dl>
              </div>
            </TabsContent>
          </Tabs>
        </div>

        <aside className="space-y-6">
          <section className="rounded-xl border border-border bg-card p-5">
            <SectionHeading title="Registration" description="Statutory filing for this tenancy" />
            {juris?.tenancyRegistrationEnabled ? (
              tenancy.registration ? (
                <div className="space-y-3 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-muted-foreground" />
                      {tenancy.registration.body}
                    </span>
                    <Pill
                      tone={
                        tenancy.registration.status === "registered"
                          ? "paid"
                          : tenancy.registration.status === "rejected"
                            ? "overdue"
                            : "due"
                      }
                    >
                      {REGISTRATION_STATUS_LABEL[tenancy.registration.status]}
                    </Pill>
                  </div>
                  {tenancy.registration.reference ? (
                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span>Reference</span>
                      <span className="tabular">{tenancy.registration.reference}</span>
                    </div>
                  ) : null}
                  {tenancy.registration.submittedOn ? (
                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span>Submitted</span>
                      <span className="tabular">
                        {formatDate(tenancy.registration.submittedOn, juris.dateFormat)}
                      </span>
                    </div>
                  ) : null}
                  <Button variant="outline" size="sm" className="w-full gap-1.5">
                    <FileCheck2 className="h-4 w-4" /> Open registration pack
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Registration with {juris.label} is required but has not been started.
                </p>
              )
            ) : (
              <p className="text-sm text-muted-foreground">
                {juris?.label ?? "This jurisdiction"} does not require tenancy registration.
              </p>
            )}
          </section>

          <section className="rounded-xl border border-border bg-card p-5">
            <SectionHeading title="Local rules" description={juris?.label ?? ""} />
            <ul className="space-y-2 text-sm">
              <RuleLine label="Default rent cycle" value={juris?.defaultRentCycle ?? "-"} />
              <RuleLine label="Notice period" value={`${juris?.noticePeriodDays ?? 0} days`} />
              <RuleLine
                label="Deposit cap"
                value={juris?.depositCapMonths ? `${juris.depositCapMonths} months` : "None"}
              />
              <RuleLine
                label="Advance rent cap"
                value={juris?.advanceRentCapMonths ? `${juris.advanceRentCapMonths} months` : "None"}
              />
              {(juris?.statutoryDeadlines ?? []).map((deadline) => (
                <RuleLine
                  key={deadline.key}
                  label={deadline.label}
                  value={`${deadline.days} days from ${deadline.from.replace("_", " ")}`}
                />
              ))}
            </ul>
          </section>

          {party ? (
            <section className="rounded-xl border border-border bg-card p-5">
              <SectionHeading title="Tenant" />
              <div className="flex items-center gap-3">
                <img
                  src={party.avatarUrl}
                  alt={party.name}
                  loading="lazy"
                  className="h-10 w-10 rounded-full object-cover"
                />
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{party.name}</div>
                  <div className="truncate text-xs text-muted-foreground">{party.email}</div>
                </div>
              </div>
              <div className="mt-3 space-y-1.5 text-xs text-muted-foreground">
                <div className="flex items-center gap-2">
                  <Landmark className="h-3.5 w-3.5" />
                  {party.employer ?? "Employer not recorded"}
                </div>
                <div className="tabular">{party.phone}</div>
              </div>
            </section>
          ) : null}
        </aside>
      </div>
    </AppShell>
  );
}

function RuleLine({ label, value }: { label: string; value: string }) {
  return (
    <li className="flex items-start justify-between gap-3 border-b border-border/60 pb-2 last:border-0 last:pb-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium">{value}</span>
    </li>
  );
}
