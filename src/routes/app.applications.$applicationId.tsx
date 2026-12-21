import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
  ArrowLeft,
  BadgeCheck,
  CircleHelp,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestion,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { BackgroundCheckControl } from "@/components/applications/BackgroundCheck";
import { ScreeningPanel } from "@/components/applications/ScreeningPanel";
import { EmptyState, SectionHeading } from "@/components/kit/Layout";
import { MoneyText, RentText } from "@/components/kit/Money";
import { Pill } from "@/components/kit/Pill";
import { QueryState } from "@/components/kit/QueryState";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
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
  useApplication,
  useApplicationDecision,
  useApplicationSummary,
  useJurisdiction,
} from "@/lib/queries";
import { AiDraft } from "@/components/ai/AiDraft";
import { RecordThreads } from "@/components/messages/RecordThreads";
import { AdverseActionPanel } from "@/components/compliance/AdverseActionPanel";
import { formatDate, formatDateTime } from "@/lib/portfolio";
import { toMoney } from "@/lib/money";
import { useCan } from "@/lib/session-context";
import { APPLICATION_STATUS, FEE_STATUS } from "./app.applications.index";

export const Route = createFileRoute("/app/applications/$applicationId")({
  head: () => ({
    meta: [
      { title: "Application | Rentroll" },
      {
        name: "description",
        content:
          "Everything an applicant submitted, their identity verification status, references and fee, with the three decisions open to you.",
      },
      { property: "og:title", content: "Application | Rentroll" },
      {
        property: "og:description",
        content: "One application in full, with approve, decline and request-more-information.",
      },
    ],
  }),
  component: ApplicationDetail,
});

/** Answer keys the public form collects, in the order it asks for them. */
const ANSWER_SECTIONS: Array<{ title: string; keys: Array<[string, string]> }> = [
  {
    title: "Household",
    keys: [
      ["householdSize", "People moving in"],
      ["dependents", "Dependents"],
      ["pets", "Pets"],
      ["smoker", "Smoker"],
      ["moveInDate", "Preferred move-in"],
    ],
  },
  {
    title: "Employment and income",
    keys: [
      ["employer", "Employer"],
      ["jobTitle", "Role"],
      ["employmentType", "Employment type"],
      ["yearsInRole", "Years in role"],
      ["otherIncome", "Other income"],
    ],
  },
  {
    title: "Previous landlord",
    keys: [
      ["previousAddress", "Previous address"],
      ["previousLandlordName", "Landlord"],
      ["previousLandlordPhone", "Landlord phone"],
      ["tenancyLength", "Length of tenancy"],
      ["reasonForLeaving", "Reason for leaving"],
    ],
  },
];

function ApplicationDetail() {
  const { applicationId } = Route.useParams();
  const canReview = useCan("application.review");
  const canUseAi = useCan("ai.use");

  const { data, isLoading, error, refetch } = useApplication(applicationId);
  const application = data?.application;
  const answers = data?.answers ?? {};

  const { jurisdiction } = useJurisdiction(application?.jurisdictionCode);
  const [decision, setDecision] = useState<"approved" | "declined" | "info_requested" | null>(null);

  const summary = useApplicationSummary();

  const coApplicants = (answers["coApplicants"] ?? []) as Array<Record<string, unknown>>;
  const decided = application?.status === "approved" || application?.status === "declined";

  return (
    <AppShell
      title={application?.applicantName ?? "Application"}
      subtitle={
        application
          ? `${application.propertyName}${application.unitLabel ? ` · ${application.unitLabel}` : ""}`
          : undefined
      }
      actions={
        <>
          <Button asChild variant="ghost" size="sm">
            <Link to="/app/applications">
              <ArrowLeft className="mr-1.5 h-4 w-4" /> All applications
            </Link>
          </Button>
          {application && canReview && !decided ? (
            <>
              <Button size="sm" variant="outline" onClick={() => setDecision("info_requested")}>
                Request more information
              </Button>
              <Button size="sm" variant="outline" onClick={() => setDecision("declined")}>
                Decline
              </Button>
              <Button size="sm" onClick={() => setDecision("approved")}>
                Approve
              </Button>
            </>
          ) : null}
        </>
      }
    >
      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<Skeleton className="h-96 w-full rounded-xl" />}
      >
        {application ? (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="space-y-6">
              <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <div className="flex items-start gap-4">
                  <Avatar className="h-14 w-14">
                    {application.avatarUrl ? (
                      <AvatarImage src={application.avatarUrl} alt={application.applicantName} />
                    ) : null}
                    <AvatarFallback>{application.applicantName.slice(0, 2)}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <h2 className="font-display text-lg font-semibold">
                      {application.applicantName}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      {application.email ?? "No email"}
                      {application.phone ? ` · ${application.phone}` : ""}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Pill tone={APPLICATION_STATUS[application.status]?.tone ?? "muted"}>
                        {APPLICATION_STATUS[application.status]?.label ?? application.status}
                      </Pill>
                      <Pill tone={FEE_STATUS[application.feeStatus]?.tone ?? "muted"}>
                        Fee: {FEE_STATUS[application.feeStatus]?.label ?? application.feeStatus}
                        {application.fee ? (
                          <>
                            {" · "}
                            <MoneyText value={toMoney(application.fee)} />
                          </>
                        ) : null}
                      </Pill>
                      {decided && application.decidedOn ? (
                        <span className="text-xs font-medium">
                          {application.status === "approved" ? "Approved" : "Declined"} on{" "}
                          {formatDateTime(application.decidedOn, jurisdiction?.dateFormat)}
                          {application.decidedByName ? ` by ${application.decidedByName}` : ""}
                        </span>
                      ) : null}
                      {application.source === "email" ? (
                        <Pill tone="info">Received by email</Pill>
                      ) : null}
                      {application.submittedOn ? (
                        <span className="text-xs text-muted-foreground">
                          Submitted{" "}
                          {formatDateTime(application.submittedOn, jurisdiction?.dateFormat)}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          Not submitted — stopped at {application.currentStep ?? "the start"}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {application.decisionNote ? (
                  <p className="mt-4 rounded-md bg-muted px-3 py-2 text-sm">
                    <span className="font-medium">
                      {application.status === "approved" ? "Approved" : "Decision"}:
                    </span>{" "}
                    {application.decisionNote}
                  </p>
                ) : null}
              </div>

              {/* THE SUMMARY. It describes; it does not score, rate, rank or
                  recommend, and the standing line beneath it comes from the
                  server so this screen cannot render the prose without it.
                  There is no Send here — the summary is for the reviewer, and
                  it never becomes part of the decision record. */}
              {canUseAi ? (
                <AiDraft
                  title="Application summary"
                  description="Plain language, income against rent, verification and reference status, and the gaps."
                  generateLabel="Summarise this application"
                  output={summary.data?.output}
                  isPending={summary.isPending}
                  error={summary.error}
                  onGenerate={() => summary.mutate({ applicationId })}
                  disclaimer={summary.data?.disclaimer}
                  rows={12}
                />
              ) : null}

              {/* AFFORDABILITY, shown as facts. It is deliberately not a score,
                  a rating or a recommendation — a person decides. */}
              <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <SectionHeading
                  title="Income against rent"
                  description="Stated by the applicant. Verify before relying on it."
                />
                <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
                  <Field label="Employer" value={application.employer ?? "Not stated"} />
                  <Field
                    label="Monthly income"
                    value={
                      application.monthlyIncome ? (
                        <MoneyText value={toMoney(application.monthlyIncome)} />
                      ) : (
                        "Not stated"
                      )
                    }
                  />
                  <Field
                    label="Advertised rent"
                    value={
                      application.unitRent && application.rentCycle ? (
                        <RentText
                          rent={toMoney(application.unitRent)!}
                          cycle={application.rentCycle}
                        />
                      ) : (
                        "Not set"
                      )
                    }
                  />
                </dl>
              </section>

              {ANSWER_SECTIONS.map((section) => {
                const present = section.keys.filter(([key]) => answers[key] !== undefined);
                if (present.length === 0) return null;
                return (
                  <section
                    key={section.title}
                    className="rounded-xl border border-border bg-card p-5 shadow-plate"
                  >
                    <SectionHeading title={section.title} />
                    <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
                      {present.map(([key, label]) => (
                        <Field key={key} label={label} value={formatAnswer(answers[key])} />
                      ))}
                    </dl>
                  </section>
                );
              })}

              {coApplicants.length > 0 ? (
                <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                  <SectionHeading
                    title="Co-applicants"
                    description="Each is assessed against the same written criteria"
                  />
                  <ul className="divide-y divide-border">
                    {coApplicants.map((person, index) => (
                      <li key={index} className="flex items-center justify-between gap-3 py-2.5">
                        <div className="min-w-0">
                          <div className="text-sm font-medium">
                            {(person["name"] as string) ?? "Unnamed"}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {(person["email"] as string) ?? "No email"}
                          </div>
                        </div>
                        <span className="text-xs text-muted-foreground">
                          {(person["relationship"] as string) ?? "Co-applicant"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              {Object.keys(answers).length === 0 ? (
                <EmptyState
                  icon={<CircleHelp className="h-6 w-6" />}
                  title="No answers yet"
                  body="This application has not progressed past the first step."
                />
              ) : null}
            </div>

            <aside className="space-y-4">
              <BackgroundCheckControl
                applicationId={applicationId}
                status={application.backgroundCheck?.status ?? "not_started"}
                updatedAt={application.backgroundCheck?.updatedAt ?? null}
                updatedByName={application.backgroundCheck?.updatedByName ?? null}
                canEdit={canReview}
              />
              <IdentityCard application={application} dateFormat={jurisdiction?.dateFormat} />

              {/* US jurisdictions only — the component returns null elsewhere,
                  so a Lagos agency never sees an FCRA screen. */}
              <ScreeningPanel
                applicationId={applicationId}
                canReview={canReview}
                screeningEnabled={Boolean(jurisdiction?.rule?.screeningEnabled)}
              />

              <AdverseActionPanel
                applicationId={applicationId}
                propertyId={application.propertyId}
                jurisdictionCode={application.jurisdictionCode}
              />

              {/* "Request more information" is a decision; this is the channel
                  it actually travels down. Started here so the applicant is in
                  the thread without anyone having to add them. */}
              <RecordThreads
                kind="application"
                subjectId={applicationId}
                defaultSubject={`${application.applicantName} — application`}
                description="Ask for what is missing without leaving the record."
              />

              <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <h3 className="font-display text-sm font-semibold">Property</h3>
                <Link
                  to="/app/properties/$propertyId"
                  params={{ propertyId: application.propertyId }}
                  className="focus-ringed mt-2 block text-sm hover:underline"
                >
                  {application.propertyName}
                </Link>
                <p className="text-xs text-muted-foreground">
                  {application.unitLabel ?? "No unit chosen"} ·{" "}
                  {jurisdiction?.label ?? application.jurisdictionCode}
                </p>
              </div>

              {/* Screening and adverse action are US-only. A Lagos agency must
                  never see an FCRA screen. */}
              {jurisdiction?.rule?.screeningEnabled ? (
                <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
                  <h3 className="font-display text-sm font-semibold">Screening</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    This jurisdiction requires a written, versioned standard applied to every
                    applicant, and an adverse action notice on any less favourable outcome.
                  </p>
                  <Button asChild size="sm" variant="outline" className="mt-3 w-full">
                    <Link to="/app/admin">Screening criteria</Link>
                  </Button>
                </div>
              ) : null}
            </aside>
          </div>
        ) : null}
      </QueryState>

      {application ? (
        <DecisionDialog
          decision={decision}
          onClose={() => setDecision(null)}
          applicationId={application.id}
          applicantName={application.applicantName}
          screeningEnabled={Boolean(jurisdiction?.rule?.screeningEnabled)}
        />
      ) : null}
    </AppShell>
  );
}

/**
 * Identity verification, Nigeria (NIMC/NIN).
 *
 * THE NIN IS NOT HERE, and there is nowhere for it to be. The schema stores the
 * outcome, which fields matched, the provider, its reference, the timestamp and
 * the consent record — never the number, never an ID photograph. This card can
 * only render what was kept, which is the point.
 */
function IdentityCard({
  application,
  dateFormat,
}: {
  application: {
    identityOutcome: string | null;
    identityProvider: string | null;
    identityMatchedFields: string[];
    identityConsentGiven: boolean | null;
    identityCheckedAt: string | null;
  };
  dateFormat: string | undefined;
}) {
  const outcome = application.identityOutcome;

  const presentation =
    outcome === "verified"
      ? { icon: ShieldCheck, tone: "paid" as const, title: "Identity verified" }
      : outcome === "not_verified"
        ? { icon: ShieldAlert, tone: "overdue" as const, title: "Not verified" }
        : outcome === "unavailable"
          ? { icon: ShieldQuestion, tone: "muted" as const, title: "Check unavailable" }
          : outcome === "pending"
            ? { icon: ShieldQuestion, tone: "due" as const, title: "Check pending" }
            : { icon: ShieldQuestion, tone: "muted" as const, title: "Not checked" };

  const Icon = presentation.icon;

  return (
    <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <h3 className="font-display text-sm font-semibold">Identity</h3>
      <div className="mt-3 flex items-center gap-2">
        <Icon
          className={
            presentation.tone === "paid"
              ? "h-5 w-5 text-paid"
              : presentation.tone === "overdue"
                ? "h-5 w-5 text-overdue"
                : "h-5 w-5 text-muted-foreground"
          }
          aria-hidden
        />
        <Pill tone={presentation.tone}>{presentation.title}</Pill>
      </div>

      {application.identityMatchedFields.length > 0 ? (
        <div className="mt-3">
          <div className="text-xs text-muted-foreground">Fields that matched</div>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {application.identityMatchedFields.map((field) => (
              <Pill key={field} tone="muted">
                <BadgeCheck className="h-3 w-3" /> {field.replace(/_/g, " ")}
              </Pill>
            ))}
          </div>
        </div>
      ) : null}

      <dl className="mt-3 space-y-1.5 text-xs">
        {application.identityProvider ? (
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Provider</dt>
            <dd className="font-medium">{application.identityProvider}</dd>
          </div>
        ) : null}
        {application.identityCheckedAt ? (
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">Checked</dt>
            <dd className="tabular">{formatDate(application.identityCheckedAt, dateFormat)}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">Consent</dt>
          <dd className="font-medium">
            {application.identityConsentGiven ? "Given and recorded" : "Not given"}
          </dd>
        </div>
      </dl>

      <p className="mt-3 border-t border-border pt-3 text-xs text-muted-foreground">
        The identity number itself is never stored or displayed. Only the outcome, which fields
        matched, the provider and the consent are kept.
      </p>
    </div>
  );
}

const DECISION_COPY = {
  approved: {
    title: "Approve this application",
    body: "The applicant becomes an approved person on the same record — no second profile is created — and the New Tenancy wizard opens with their details prefilled.",
    confirm: "Approve",
  },
  declined: {
    title: "Decline this application",
    body: "Say why. The reason is kept with the application.",
    confirm: "Decline",
  },
  info_requested: {
    title: "Request more information",
    body: "The applicant is asked for what you name here, and the application stays open.",
    confirm: "Send request",
  },
} as const;

function DecisionDialog({
  decision,
  onClose,
  applicationId,
  applicantName,
  screeningEnabled,
}: {
  decision: "approved" | "declined" | "info_requested" | null;
  onClose: () => void;
  applicationId: string;
  applicantName: string;
  screeningEnabled: boolean;
}) {
  const [note, setNote] = useState("");
  const mutation = useApplicationDecision();
  const copy = decision ? DECISION_COPY[decision] : null;

  return (
    <Dialog open={decision !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{copy?.title}</DialogTitle>
          <DialogDescription>{copy?.body}</DialogDescription>
        </DialogHeader>

        {/* ADVERSE ACTION triggers on ANY less favourable outcome, not only a
            denial. In a screening jurisdiction, declining starts a two-step
            notice with a waiting period — the reviewer is told before they
            commit, not after. */}
        {decision === "declined" && screeningEnabled ? (
          <p className="rounded-md bg-due-soft px-3 py-2 text-xs text-due">
            This jurisdiction requires an adverse action notice. Declining {applicantName} starts
            the two-step workflow: a pre-adverse action notice with a copy of any consumer report
            and a waiting period, then a final notice.
          </p>
        ) : null}

        <div className="space-y-2">
          <Label htmlFor="decision-note">
            {decision === "info_requested" ? "What do you need?" : "Reason"}
          </Label>
          <Textarea
            id="decision-note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
            placeholder={
              decision === "info_requested"
                ? "A recent payslip and your previous landlord's phone number."
                : "Kept with the application as the record of why."
            }
          />
        </div>

        {mutation.error ? (
          <p role="alert" className="text-sm text-overdue">
            {mutation.error.message}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() =>
              decision &&
              mutation.mutate(
                {
                  applicationId,
                  decision,
                  ...(note.trim() ? { note: note.trim() } : {}),
                },
                {
                  onSuccess: () => {
                    setNote("");
                    onClose();
                  },
                },
              )
            }
            disabled={mutation.isPending}
          >
            {mutation.isPending ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Saving…
              </>
            ) : (
              copy?.confirm
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function formatAnswer(value: unknown): string {
  if (value === null || value === undefined) return "Not stated";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 font-medium">{value}</dd>
    </div>
  );
}
