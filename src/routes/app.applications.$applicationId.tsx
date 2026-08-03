import { Link, createFileRoute, notFound } from "@tanstack/react-router";
import {
  ArrowLeft, BadgeCheck, CircleSlash, FileText, IdCard, Mail, Phone, ShieldCheck, Wallet,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading } from "@/components/kit/Layout";
import { MoneyText, RentText } from "@/components/kit/Money";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getJurisdiction, listApplications, listParties, listProperties, listUnits } from "@/data";
import { formatDate } from "@/lib/portfolio";
import { formatMoney } from "@/lib/money";
import { useSession } from "@/lib/session-context";
import { APPLICATION_STATUS, FEE_STATUS } from "./app.applications.index";

export const Route = createFileRoute("/app/applications/$applicationId")({
  head: () => ({
    meta: [
      { title: "Application review | Rentroll" },
      {
        name: "description",
        content:
          "Review one rental application: applicant details, income against rent, application fee, identity verification and screening steps for the local jurisdiction.",
      },
      { property: "og:title", content: "Application review | Rentroll" },
      {
        property: "og:description",
        content: "Applicant details, income to rent, fees, identity and screening in one review sheet.",
      },
    ],
  }),
  component: ApplicationDetail,
});

function ApplicationDetail() {
  const { applicationId } = Route.useParams();
  const { session } = useSession();
  const application = listApplications(session).find((a) => a.id === applicationId);

  if (!application) {
    return (
      <AppShell title="Application" subtitle="Not available">
        <EmptyState
          icon={<CircleSlash className="h-6 w-6" />}
          title="This application is not in your scope"
          body="It may belong to another organisation or a property you cannot see."
          action={
            <Button asChild variant="outline">
              <Link to="/app/applications">Back to applications</Link>
            </Button>
          }
        />
      </AppShell>
    );
  }

  const property = listProperties(session).find((p) => p.id === application.propertyId);
  const unit = listUnits(session).find((u) => u.id === application.unitId);
  const party = listParties(session).find((p) => p.id === application.partyId);
  const jurisdiction = property ? getJurisdiction(property.jurisdictionCode) : undefined;

  const rentPerMonth =
    unit?.marketRent && unit.marketRentCycle
      ? unit.marketRent.amount / cycleMonths(unit.marketRentCycle)
      : undefined;
  const income = party?.monthlyIncome;
  const incomeRatio =
    rentPerMonth && income && income.currency === unit?.marketRent?.currency
      ? income.amount / rentPerMonth
      : undefined;

  const feeCap = jurisdiction?.applicationFeeCap;
  const chargedFee = property?.applicationFee;
  const feeOverCap =
    feeCap && chargedFee && feeCap.currency === chargedFee.currency && chargedFee.amount > feeCap.amount;

  return (
    <AppShell
      title={party?.name ?? "Application"}
      subtitle={`${property?.name ?? "Property"} · ${unit?.label ?? "Any unit"}`}
      actions={
        <>
          <Button asChild variant="ghost" size="sm">
            <Link to="/app/applications">
              <ArrowLeft className="mr-1.5 h-4 w-4" /> All applications
            </Link>
          </Button>
          <Button size="sm" variant="outline">
            Request more information
          </Button>
          <Button size="sm">Approve applicant</Button>
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-6">
          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <div className="flex items-start gap-4">
              <Avatar className="h-14 w-14">
                <AvatarImage src={party?.avatarUrl} alt={party?.name ?? ""} />
                <AvatarFallback>{party?.name.slice(0, 2) ?? "AP"}</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-lg font-semibold">{party?.name ?? "Applicant"}</h2>
                  <Pill tone={APPLICATION_STATUS[application.status].tone}>
                    {APPLICATION_STATUS[application.status].label}
                  </Pill>
                </div>
                <p className="mt-0.5 text-sm text-muted-foreground">{party?.employer ?? "Employer not given"}</p>
                <div className="mt-3 flex flex-wrap gap-4 text-sm text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <Mail className="h-3.5 w-3.5" /> {party?.email}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Phone className="h-3.5 w-3.5" /> {party?.phone}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div>
            <SectionHeading title="Affordability" description="Income measured against the asking rent, in the currency it is billed in" />
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              <Panel label="Declared monthly income">
                <MoneyText value={income} />
              </Panel>
              <Panel label="Asking rent">
                {unit?.marketRent && unit.marketRentCycle ? (
                  <RentText rent={unit.marketRent} cycle={unit.marketRentCycle} />
                ) : (
                  <span className="text-muted-foreground">Not published</span>
                )}
              </Panel>
              <Panel label="Income to rent">
                {incomeRatio ? (
                  <span className="tabular">{incomeRatio.toFixed(1)}x monthly rent</span>
                ) : (
                  <span className="text-sm text-muted-foreground">Different currencies, compare by hand</span>
                )}
              </Panel>
            </div>
          </div>

          <div>
            <SectionHeading
              title="Review steps"
              description={`Steps required in ${jurisdiction?.label ?? "this jurisdiction"}`}
            />
            <ul className="mt-3 space-y-2">
              <Step
                done={Boolean(application.submittedOn)}
                icon={FileText}
                title="Application form submitted"
                detail={
                  application.submittedOn && property
                    ? formatDate(application.submittedOn, property.jurisdictionCode)
                    : "The applicant has not finished the form"
                }
              />
              <Step
                done={application.feeStatus === "paid" || application.feeStatus === "not_required"}
                icon={Wallet}
                title="Application fee"
                detail={
                  property?.applicationFeeMode === "none"
                    ? "No fee charged on this property"
                    : `${formatMoney(chargedFee)} ${application.feeStatus === "paid" ? "received" : "not yet received"}`
                }
              />
              {jurisdiction?.identityVerificationEnabled ? (
                <Step
                  done={Boolean(application.identityVerified)}
                  icon={IdCard}
                  title="Identity verification"
                  detail="National identity number checked against the applicant's documents"
                />
              ) : null}
              {jurisdiction?.screeningEnabled ? (
                <Step
                  done={application.status === "approved" || application.status === "declined"}
                  icon={ShieldCheck}
                  title="Consumer report screening"
                  detail="Credit, criminal and eviction history. A decline, a co-signer requirement or a higher deposit needs a written adverse action notice."
                />
              ) : null}
            </ul>
          </div>
        </div>

        <aside className="space-y-4">
          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="font-display text-sm font-semibold">Local rules</h3>
            <dl className="mt-3 space-y-2.5 text-sm">
              <Row label="Jurisdiction" value={jurisdiction?.label ?? "Unknown"} />
              <Row
                label="Application fee cap"
                value={feeCap ? formatMoney(feeCap) : jurisdiction?.applicationFeeCap === null ? "Capped locally" : "No cap"}
              />
              <Row label="Fee charged" value={chargedFee ? formatMoney(chargedFee) : "None"} />
              <Row
                label="Screening"
                value={jurisdiction?.screeningEnabled ? "Consumer reports allowed with notice" : "Not used here"}
              />
              <Row
                label="Identity check"
                value={jurisdiction?.identityVerificationEnabled ? "National identity number" : "Not required"}
              />
            </dl>
            {feeOverCap ? (
              <p className="mt-3 rounded-md bg-overdue-soft px-3 py-2 text-xs text-overdue">
                The fee charged sits above the local cap. Lower it before collecting.
              </p>
            ) : null}
          </div>

          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="font-display text-sm font-semibold">Decision</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              Every decision is written to the audit trail with the reviewer's name.
            </p>
            <div className="mt-3 grid gap-2">
              <Button size="sm">
                <BadgeCheck className="mr-1.5 h-4 w-4" /> Approve and start a tenancy
              </Button>
              <Button size="sm" variant="outline">
                Decline with adverse action notice
              </Button>
            </div>
            <div className="mt-3 flex flex-wrap gap-1">
              <Pill tone={FEE_STATUS[application.feeStatus].tone}>
                {FEE_STATUS[application.feeStatus].label}
              </Pill>
              {application.identityVerified ? <Pill tone="paid">ID verified</Pill> : null}
            </div>
          </div>
        </aside>
      </div>
    </AppShell>
  );
}

function cycleMonths(cycle: "annual" | "biannual" | "quarterly" | "monthly") {
  return { annual: 12, biannual: 6, quarterly: 3, monthly: 1 }[cycle];
}

function Panel({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-plate">
      <div className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        {label}
      </div>
      <div className="mt-1.5 text-lg">{children}</div>
    </div>
  );
}

function Step({
  done,
  icon: Icon,
  title,
  detail,
}: {
  done: boolean;
  icon: typeof FileText;
  title: string;
  detail: string;
}) {
  return (
    <li className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-plate">
      <span
        className={
          done
            ? "mt-0.5 rounded-full bg-paid-soft p-1.5 text-paid"
            : "mt-0.5 rounded-full bg-muted p-1.5 text-muted-foreground"
        }
      >
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <div className="text-sm font-medium">{title}</div>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      <Pill tone={done ? "paid" : "muted"} className="ml-auto shrink-0">
        {done ? "Done" : "Pending"}
      </Pill>
    </li>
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
