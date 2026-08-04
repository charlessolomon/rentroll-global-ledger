import { createFileRoute } from "@tanstack/react-router";
import {
  CalendarDays, FileText, Hammer, Home, Receipt, ShieldCheck, Wallet,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { CurrencyStack, MoneyText, RentText } from "@/components/kit/Money";
import { ChargeStatusPill, Pill, TenancyStatusPill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  getJurisdiction, getPartyForSession, listChargesForTenancy, listPaymentsForTenancy,
  listProperties, listTenancies, listUnits, listWorkOrders,
} from "@/data";
import { balanceOf, PAYMENT_METHOD_LABEL } from "@/lib/ledger";
import { daysUntil, formatDate } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";

export const Route = createFileRoute("/app/portal")({
  head: () => ({
    meta: [
      { title: "My home | Rentroll" },
      {
        name: "description",
        content:
          "The tenant view: your tenancy, what you owe, what you have paid, your repair requests and your tenancy documents.",
      },
      { property: "og:title", content: "My home | Rentroll" },
      {
        property: "og:description",
        content: "Your rent, your balance, your repairs and your documents in one place.",
      },
    ],
  }),
  component: TenantPortal,
});

function TenantPortal() {
  const { session } = useSession();
  const party = getPartyForSession(session);
  const tenancy = listTenancies(session).find((t) => t.partyId === party?.id);

  if (!party || !tenancy) {
    return (
      <AppShell title="My home" subtitle="Nothing linked to you yet">
        <EmptyState
          icon={<Home className="h-6 w-6" />}
          title="No tenancy is linked to this sign in"
          body="Once your manager links a tenancy to your details, your rent, balance and documents will appear here."
        />
      </AppShell>
    );
  }

  const property = listProperties(session).find((p) => p.id === tenancy.propertyId);
  const unit = listUnits(session).find((u) => u.id === tenancy.unitId);
  const jurisdiction = property ? getJurisdiction(property.jurisdictionCode) : undefined;
  const charges = listChargesForTenancy(session, tenancy.id);
  const payments = listPaymentsForTenancy(session, tenancy.id);
  const balance = balanceOf(charges);
  const nextCharge = [...charges]
    .filter((c) => c.status !== "paid")
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];
  const myRequests = listWorkOrders(session).filter((w) => w.reportedByPartyId === party.id);
  const daysToEnd = daysUntil(tenancy.endDate);
  const dateFormat = jurisdiction?.dateFormat;

  return (
    <AppShell
      title={`Welcome back, ${party.name.split(" ")[0]}`}
      subtitle={`${property?.name ?? "Your home"} · ${unit?.label ?? ""}`}
      actions={
        <>
          <Button size="sm" variant="outline">
            <Hammer className="mr-1.5 h-4 w-4" /> Report a repair
          </Button>
          <Button size="sm">
            <Wallet className="mr-1.5 h-4 w-4" /> Pay rent
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Balance owing" footnote={balance.length === 0 ? "You are all square" : "Across open charges"}>
          <CurrencyStack totals={balance} tone={balance.length ? "overdue" : "paid"} emptyLabel="Nothing owing" />
        </StatTile>
        <StatTile
          label="Next payment due"
          footnote={nextCharge ? formatDate(nextCharge.dueDate, dateFormat) : "No charge scheduled"}
        >
          {nextCharge ? <MoneyText value={nextCharge.amount} /> : <span className="text-muted-foreground">-</span>}
        </StatTile>
        <StatTile
          label="Tenancy ends"
          footnote={
            daysToEnd >= 0
              ? `${daysToEnd} days left, notice period ${jurisdiction?.noticePeriodDays ?? 0} days`
              : "Term has passed"
          }
        >
          <span className="text-lg">{formatDate(tenancy.endDate, dateFormat)}</span>
        </StatTile>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-6">
          <div>
            <SectionHeading title="What you owe" description="Every charge raised on your tenancy" />
            <div className="overflow-hidden rounded-xl border border-border bg-card shadow-plate">
              {charges.length === 0 ? (
                <EmptyState icon={<Receipt className="h-6 w-6" />} title="No charges raised yet" className="border-0" />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Charge</TableHead>
                      <TableHead>Due</TableHead>
                      <TableHead>Amount</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {charges.map((charge) => (
                      <TableRow key={charge.id}>
                        <TableCell className="font-medium">{charge.label}</TableCell>
                        <TableCell className="text-sm">{formatDate(charge.dueDate, dateFormat)}</TableCell>
                        <TableCell>
                          <MoneyText value={charge.amount} />
                        </TableCell>
                        <TableCell>
                          <ChargeStatusPill status={charge.status} />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </div>

          <div>
            <SectionHeading title="What you have paid" description="Receipts are issued for every payment recorded" />
            <div className="overflow-hidden rounded-xl border border-border bg-card shadow-plate">
              {payments.length === 0 ? (
                <EmptyState icon={<Wallet className="h-6 w-6" />} title="No payments recorded yet" className="border-0" />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Received</TableHead>
                      <TableHead>Method</TableHead>
                      <TableHead>Reference</TableHead>
                      <TableHead>Amount</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {payments.map((payment) => (
                      <TableRow key={payment.id}>
                        <TableCell className="text-sm">{formatDate(payment.receivedOn, dateFormat)}</TableCell>
                        <TableCell className="text-sm">{PAYMENT_METHOD_LABEL[payment.method]}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">{payment.reference}</TableCell>
                        <TableCell>
                          <MoneyText value={payment.amount} tone="paid" />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          </div>

          <div>
            <SectionHeading title="Your repair requests" description="Anything you have reported on this home" />
            {myRequests.length === 0 ? (
              <EmptyState
                icon={<Hammer className="h-6 w-6" />}
                title="Nothing reported"
                body="Report a repair and your caretaker will pick it up."
              />
            ) : (
              <ul className="space-y-2">
                {myRequests.map((order) => (
                  <li
                    key={order.id}
                    className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-plate"
                  >
                    <span className="mt-0.5 rounded-full bg-muted p-1.5 text-muted-foreground">
                      <Hammer className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{order.title}</div>
                      <p className="text-xs text-muted-foreground">
                        Reported {formatDate(order.reportedOn, dateFormat)} · {order.category}
                      </p>
                    </div>
                    <Pill tone={order.status === "closed" ? "paid" : "due"} className="ml-auto shrink-0">
                      {order.status.replace("_", " ")}
                    </Pill>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <aside className="space-y-4">
          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="font-display text-sm font-semibold">Your tenancy</h3>
            <dl className="mt-3 space-y-2.5 text-sm">
              <Row label="Home" value={`${property?.name ?? ""} ${unit?.label ?? ""}`} />
              <Row label="Started" value={formatDate(tenancy.startDate, dateFormat)} />
              <Row label="Ends" value={formatDate(tenancy.endDate, dateFormat)} />
              <div className="flex items-start justify-between gap-3">
                <dt className="text-muted-foreground">Rent</dt>
                <dd className="text-right font-medium">
                  <RentText rent={tenancy.rent} cycle={tenancy.rentCycle} />
                </dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="text-muted-foreground">Deposit held</dt>
                <dd className="text-right font-medium">
                  <MoneyText value={tenancy.depositHeld} />
                </dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="text-muted-foreground">Status</dt>
                <dd>
                  <TenancyStatusPill status={tenancy.status} />
                </dd>
              </div>
            </dl>
          </div>

          {tenancy.registration ? (
            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
                <ShieldCheck className="h-4 w-4" /> Registration
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Your tenancy is filed with {tenancy.registration.body}.
              </p>
              <div className="mt-3 space-y-2 text-sm">
                <Row label="Reference" value={tenancy.registration.reference ?? "Pending"} />
                <Row label="Status" value={tenancy.registration.status.replace("_", " ")} />
              </div>
            </div>
          ) : null}

          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
              <FileText className="h-4 w-4" /> Documents
            </h3>
            <ul className="mt-3 space-y-2 text-sm">
              {(jurisdiction?.eSignableDocumentTypes ?? []).map((doc) => (
                <li key={doc} className="flex items-center justify-between gap-3">
                  <span className="capitalize text-muted-foreground">{doc.replace(/_/g, " ")}</span>
                  <Button size="sm" variant="ghost">
                    View
                  </Button>
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
              <CalendarDays className="h-4 w-4" /> Moving out
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Give at least {jurisdiction?.noticePeriodDays ?? 30} days notice in {jurisdiction?.label ?? "this area"}.
              Your deposit is returned within the local statutory window after the final inspection.
            </p>
            <Button size="sm" variant="outline" className="mt-3 w-full">
              Start a notice to quit
            </Button>
          </div>
        </aside>
      </div>
    </AppShell>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}
