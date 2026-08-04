import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Banknote, Coins, Wallet } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { CurrencyStack, MoneyText } from "@/components/kit/Money";
import { ChargeStatusPill, Pill } from "@/components/kit/Pill";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  getJurisdiction, listAllocations, listCharges, listParties, listPayments, listProperties,
  listTenancies,
} from "@/data";
import {
  AGE_BUCKETS, CHARGE_KIND_LABEL, PAYMENT_METHOD_LABEL, ageing, balanceOf, bucketOf,
  daysLate, outstandingOf, receivedTotal, unappliedCredit,
} from "@/lib/ledger";
import { formatAmount } from "@/lib/money";
import { formatDate, totalsByCurrency } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app/money")({
  head: () => ({
    meta: [
      { title: "Money | Rentroll" },
      {
        name: "description",
        content:
          "Arrears ageing, open charges and recorded payments in naira and dollars, kept in separate currency columns and never blended.",
      },
      { property: "og:title", content: "Money | Rentroll" },
      {
        property: "og:description",
        content: "Arrears ageing, open charges and payments received across both currencies.",
      },
    ],
  }),
  component: MoneyPage,
});

const BUCKET_LABEL: Record<string, string> = {
  current: "Not yet late",
  "1-30": "1 to 30 days",
  "31-60": "31 to 60 days",
  "61-90": "61 to 90 days",
  "90+": "Over 90 days",
};

function MoneyPage() {
  const { session } = useSession();
  const charges = listCharges(session);
  const payments = listPayments(session);
  const allocations = listAllocations(session);
  const tenancies = listTenancies(session);
  const properties = listProperties(session);
  const parties = listParties(session);

  const [kind, setKind] = useState("all");

  const tenancyOf = (tenancyId: string) => tenancies.find((t) => t.id === tenancyId);
  const propertyOf = (tenancyId: string) => {
    const tenancy = tenancyOf(tenancyId);
    return properties.find((p) => p.id === tenancy?.propertyId);
  };
  const tenantOf = (tenancyId: string) => {
    const tenancy = tenancyOf(tenancyId);
    return parties.find((p) => p.id === tenancy?.partyId)?.name ?? "Tenant";
  };
  const dateFormatOf = (tenancyId: string) =>
    getJurisdiction(propertyOf(tenancyId)?.jurisdictionCode ?? "")?.dateFormat;

  const open = charges
    .filter((c) => c.status !== "paid")
    .filter((c) => (kind === "all" ? true : c.kind === kind))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const buckets = ageing(charges);
  const collected = receivedTotal(payments);
  const credit = unappliedCredit(payments, allocations);
  const overdueTotals = totalsByCurrency(
    charges.filter((c) => c.status === "overdue").map(outstandingOf),
  );

  return (
    <AppShell
      title="Money"
      subtitle="Naira and dollars tracked side by side, never summed together"
    >
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <StatTile label="Balance owing" footnote={`${open.length} open charges`}>
          <CurrencyStack totals={balanceOf(charges)} tone="due" className="text-2xl" emptyLabel="Clear" />
        </StatTile>
        <StatTile label="Overdue" footnote="Past the due date">
          <CurrencyStack totals={overdueTotals} tone="overdue" className="text-2xl" emptyLabel="None" />
        </StatTile>
        <StatTile label="Received" footnote={`${payments.length} payments recorded`}>
          <CurrencyStack totals={collected} tone="paid" className="text-2xl" />
        </StatTile>
        <StatTile label="Unapplied credit" footnote="Money received, not yet allocated">
          <CurrencyStack totals={credit} className="text-2xl" emptyLabel="None" />
        </StatTile>
      </div>

      <section className="mt-6">
        <SectionHeading
          title="Arrears ageing"
          description="Outstanding balance by how late it is, split per currency"
        />
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Age</TableHead>
                <TableHead className="text-right">Naira</TableHead>
                <TableHead className="text-right">Dollars</TableHead>
                <TableHead className="text-right">Charges</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {AGE_BUCKETS.map((bucket) => {
                const totals = buckets[bucket];
                const ngn = totals.find((t) => t.currency === "NGN")?.amount ?? 0;
                const usd = totals.find((t) => t.currency === "USD")?.amount ?? 0;
                const count = charges.filter(
                  (c) => c.status !== "paid" && bucketOf(c) === bucket,
                ).length;
                return (
                  <TableRow key={bucket}>
                    <TableCell className="font-medium">{BUCKET_LABEL[bucket]}</TableCell>
                    <TableCell className="tabular text-right">
                      {ngn === 0 ? "-" : formatAmount(ngn, "NGN")}
                    </TableCell>
                    <TableCell className="tabular text-right">
                      {usd === 0 ? "-" : formatAmount(usd, "USD")}
                    </TableCell>
                    <TableCell className="tabular text-right text-muted-foreground">{count}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </section>

      <Tabs defaultValue="charges" className="mt-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="-mx-1 overflow-x-auto px-1 pb-1">
<TabsList className="w-max justify-start">
            <TabsTrigger value="charges">Open charges</TabsTrigger>
            <TabsTrigger value="payments">Payments received</TabsTrigger>
          </TabsList>
</div>
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger className="w-[180px]" aria-label="Filter by charge kind">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All kinds</SelectItem>
              {Object.entries(CHARGE_KIND_LABEL).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <TabsContent value="charges" className="mt-4">
          {open.length === 0 ? (
            <EmptyState
              icon={<Coins className="h-7 w-7" />}
              title="Nothing outstanding"
              body="Every charge in your scope has been paid in full."
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Charge</TableHead>
                    <TableHead>Tenant and property</TableHead>
                    <TableHead>Due</TableHead>
                    <TableHead className="text-right">Outstanding</TableHead>
                    <TableHead className="text-right">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {open.map((charge) => {
                    const late = daysLate(charge);
                    return (
                      <TableRow key={charge.id}>
                        <TableCell>
                          <Link
                            to="/app/tenancies/$tenancyId"
                            params={{ tenancyId: charge.tenancyId }}
                            className="focus-ringed rounded-sm text-sm font-medium hover:underline"
                          >
                            {charge.label}
                          </Link>
                          <div className="text-xs text-muted-foreground">
                            {CHARGE_KIND_LABEL[charge.kind]}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm">
                          <div>{tenantOf(charge.tenancyId)}</div>
                          <div className="text-xs text-muted-foreground">
                            {propertyOf(charge.tenancyId)?.name ?? "Property"}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm">
                          <div className="tabular">
                            {formatDate(charge.dueDate, dateFormatOf(charge.tenancyId))}
                          </div>
                          {late > 0 ? (
                            <div className="text-xs text-overdue">{late} days late</div>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right">
                          <MoneyText value={outstandingOf(charge)} tone="due" className="text-sm" />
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
        </TabsContent>

        <TabsContent value="payments" className="mt-4">
          {payments.length === 0 ? (
            <EmptyState
              icon={<Wallet className="h-7 w-7" />}
              title="No payments recorded"
              body="Payments recorded against tenancies in your scope appear here."
            />
          ) : (
            <div className="overflow-hidden rounded-xl border border-border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Received</TableHead>
                    <TableHead>Tenant</TableHead>
                    <TableHead>Method and reference</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...payments]
                    .sort((a, b) => b.receivedOn.localeCompare(a.receivedOn))
                    .map((payment) => (
                      <TableRow key={payment.id}>
                        <TableCell className="tabular text-sm">
                          {formatDate(payment.receivedOn, dateFormatOf(payment.tenancyId))}
                        </TableCell>
                        <TableCell className="text-sm">
                          <Link
                            to="/app/tenancies/$tenancyId"
                            params={{ tenancyId: payment.tenancyId }}
                            className="focus-ringed rounded-sm hover:underline"
                          >
                            {tenantOf(payment.tenancyId)}
                          </Link>
                        </TableCell>
                        <TableCell className="text-sm">
                          <div>{PAYMENT_METHOD_LABEL[payment.method]}</div>
                          <div className="text-xs text-muted-foreground">{payment.reference}</div>
                        </TableCell>
                        <TableCell className="text-right">
                          {payment.voided ? (
                            <Pill tone="muted">Voided</Pill>
                          ) : (
                            <MoneyText value={payment.amount} tone="paid" className="text-sm" />
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>
      </Tabs>

      <p className="mt-6 flex items-center gap-2 text-xs text-muted-foreground">
        <Banknote className="h-4 w-4" />
        Totals are held per currency. Naira and dollars are never added together without a rate and a
        rate date.
      </p>
    </AppShell>
  );
}
