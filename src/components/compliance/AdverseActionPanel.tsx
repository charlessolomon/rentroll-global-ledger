import { useState } from "react";
import { CheckCircle2, ScrollText, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SectionHeading } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Skeleton } from "@/components/ui/skeleton";
import { useCan } from "@/lib/session-context";
import {
  useAdverseActions,
  useRecordAdverseAction,
  useScreeningCriteria,
  type AdverseActionReason,
} from "@/lib/queries";
import { formatDate } from "@/lib/portfolio";
import { describeApiError } from "@/lib/form-errors";

/**
 * ADVERSE ACTION — US JURISDICTIONS ONLY.
 *
 * The most legally consequential screen in the product. Four things are built
 * into its shape rather than left to the person filling it in:
 *
 *   IT IS NOT ONLY DENIAL. Requiring a co-signer, increasing the deposit, or
 *   offering terms less favourable than advertised are each adverse action.
 *   All four are first-class options, listed together, because an agent who
 *   thinks "I didn't decline them, I just asked for a guarantor" is the person
 *   this notice exists to catch.
 *
 *   A CONSUMER REPORT MAKES IT TWO-STEP. Where one was used, a pre-adverse
 *   notice with a copy of the report and a waiting period must come first, and
 *   the final notice is not offered until the pre-adverse one is on record.
 *
 *   THE AGENCY MUST BE NAMED. If a report was relied on, its name and contact
 *   details are required — and the notice states that the agency did not make
 *   the decision and that the applicant may dispute what it holds.
 *
 *   ARREST RECORDS ARE NEVER A DECISION INPUT. Said in the evidence field's own
 *   help text, at the moment someone might type one in.
 */

const REASONS: Array<{ value: AdverseActionReason; label: string; hint: string }> = [
  { value: "denial", label: "Application declined", hint: "The application was refused" },
  {
    value: "cosigner_required",
    label: "Co-signer required",
    hint: "Approved, but only with a guarantor",
  },
  {
    value: "increased_deposit",
    label: "Deposit increased",
    hint: "Approved at a higher deposit than advertised",
  },
  {
    value: "less_favourable_terms",
    label: "Less favourable terms",
    hint: "Approved on worse terms than advertised",
  },
];

const REASON_LABEL: Record<string, string> = Object.fromEntries(
  REASONS.map((reason) => [reason.value, reason.label]),
);

export function AdverseActionPanel({
  applicationId,
  propertyId,
  jurisdictionCode,
}: {
  applicationId: string;
  propertyId: string;
  jurisdictionCode: string;
}) {
  const canReview = useCan("application.review");
  const { data, isLoading } = useAdverseActions(applicationId);
  const { data: criteriaData } = useScreeningCriteria(propertyId);
  const record = useRecordAdverseAction();

  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<AdverseActionReason>("denial");
  const [consumerReportUsed, setConsumerReportUsed] = useState(false);
  const [agencyName, setAgencyName] = useState("");
  const [agencyContact, setAgencyContact] = useState("");
  const [evidence, setEvidence] = useState("");
  const [deliveredVia, setDeliveredVia] = useState<"email" | "post" | "hand" | "sms">("email");

  // US jurisdictions only. A Lagos agency never sees an FCRA screen, and
  // rendering one there would be a compliance obligation invented by software.
  if (!jurisdictionCode.startsWith("US-")) return null;

  const actions = data?.actions ?? [];
  const preAdverseSent = actions.some((action) => action.stage === "pre_adverse");
  const finalSent = actions.some((action) => action.stage === "final");

  // Where a report was used the pre-adverse notice comes first, and the final
  // one is unavailable until it is on record.
  const stage: "pre_adverse" | "final" =
    consumerReportUsed && !preAdverseSent ? "pre_adverse" : "final";

  const criteria = criteriaData?.criteria ?? [];
  const currentCriteria = criteria.find((entry) => entry.isCurrent) ?? criteria[0];

  const complete = !consumerReportUsed || (agencyName.trim() !== "" && agencyContact.trim() !== "");

  const submit = () => {
    record.mutate(
      {
        applicationId,
        reason,
        stage,
        consumerReportUsed,
        deliveredVia,
        ...(consumerReportUsed
          ? {
              reportingAgencyName: agencyName.trim(),
              reportingAgencyContact: agencyContact.trim(),
            }
          : {}),
        ...(evidence.trim() === "" ? {} : { evidenceNote: evidence.trim() }),
        ...(currentCriteria ? { screeningCriteriaId: currentCriteria.id } : {}),
      },
      {
        onSuccess: (result) => {
          toast.success(
            result.stage === "pre_adverse"
              ? "Pre-adverse notice recorded. The final notice can follow after the waiting period."
              : "Final adverse action notice recorded.",
          );
          setOpen(false);
          setEvidence("");
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <SectionHeading
        title="Adverse action"
        description="Required whenever the outcome is less favourable than advertised — not only on a decline."
        action={
          canReview && !open && !finalSent ? (
            <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
              <ScrollText className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              Record
            </Button>
          ) : null
        }
      />

      {isLoading ? (
        <Skeleton className="h-16 w-full rounded-lg" />
      ) : actions.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing recorded. If this applicant is declined, asked for a co-signer, asked for a higher
          deposit, or offered worse terms than advertised, a notice belongs here.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {actions.map((action) => (
            <li key={action.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Pill tone={action.stage === "final" ? "overdue" : "due"}>
                  {action.stage === "final" ? "Final notice" : "Pre-adverse notice"}
                </Pill>
                <span className="text-sm font-medium">
                  {REASON_LABEL[action.reason] ?? action.reason}
                </span>
              </div>

              <div className="mt-1 text-xs text-muted-foreground">
                {formatDate(action.createdAt.slice(0, 10))}
                {action.createdByName ? ` · ${action.createdByName}` : ""}
                {action.deliveredVia ? ` · delivered by ${action.deliveredVia}` : ""}
              </div>

              {action.consumerReportUsed ? (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  A consumer report was relied on, from{" "}
                  <span className="font-medium text-foreground">
                    {action.reportingAgencyName ?? "an unnamed agency"}
                  </span>
                  {action.reportingAgencyContact ? ` (${action.reportingAgencyContact})` : ""}. The
                  agency did not make this decision, and the applicant may dispute what it holds.
                </p>
              ) : null}

              {action.evidenceNote ? <p className="mt-1.5 text-sm">{action.evidenceNote}</p> : null}
            </li>
          ))}
        </ul>
      )}

      {open ? (
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          <div className="space-y-1.5">
            <Label htmlFor="aa-reason">What happened</Label>
            <Select
              value={reason}
              onValueChange={(value) => setReason(value as AdverseActionReason)}
            >
              <SelectTrigger id="aa-reason">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REASONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label} — {option.hint}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-start justify-between gap-3 rounded-lg border border-border bg-surface p-4">
            <div className="min-w-0">
              <Label htmlFor="aa-report">A consumer report was used</Label>
              <p className="mt-0.5 text-xs text-muted-foreground">
                A credit or screening report from a third party. This makes the process two-step: a
                pre-adverse notice with a copy of the report and a waiting period, then a final
                notice.
              </p>
            </div>
            <Switch
              id="aa-report"
              checked={consumerReportUsed}
              onCheckedChange={setConsumerReportUsed}
            />
          </div>

          {consumerReportUsed ? (
            <div className="space-y-3 rounded-lg border border-border p-4">
              <p className="text-xs text-muted-foreground">
                The notice must name the agency and say that it did not make this decision, and that
                the applicant may dispute what it holds. Both fields are required.
              </p>
              <div className="space-y-1.5">
                <Label htmlFor="aa-agency">Reporting agency</Label>
                <Input
                  id="aa-agency"
                  value={agencyName}
                  onChange={(event) => setAgencyName(event.target.value)}
                  placeholder="TransUnion SmartMove"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="aa-agency-contact">Agency contact details</Label>
                <Input
                  id="aa-agency-contact"
                  value={agencyContact}
                  onChange={(event) => setAgencyContact(event.target.value)}
                  placeholder="1-833-458-6338, transunion.com/disputes"
                />
              </div>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="aa-evidence">What was relied on</Label>
            <Textarea
              id="aa-evidence"
              value={evidence}
              onChange={(event) => setEvidence(event.target.value)}
              rows={3}
              placeholder="Stated income is 1.8 times the monthly rent, against a written requirement of 3 times."
            />
            {/* Said here, where someone might otherwise type one in. */}
            <p className="text-xs text-muted-foreground">
              Arrest records are never a decision input and must not appear here.
              {currentCriteria
                ? ` This decision will be recorded against screening criteria version ${currentCriteria.version}.`
                : " No written screening criteria are published for this property yet — publish them first so the decision records which standard was applied."}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="aa-delivery">Delivered by</Label>
            <Select
              value={deliveredVia}
              onValueChange={(value) => setDeliveredVia(value as typeof deliveredVia)}
            >
              <SelectTrigger id="aa-delivery" className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="email">Email</SelectItem>
                <SelectItem value="post">Post</SelectItem>
                <SelectItem value="hand">By hand</SelectItem>
                <SelectItem value="sms">SMS</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              How and when it was delivered is part of the legal record, not a nicety.
            </p>
          </div>

          <div className="rounded-lg bg-muted px-3 py-2.5 text-sm">
            {stage === "pre_adverse" ? (
              <>
                This will be recorded as a <span className="font-medium">pre-adverse notice</span>.
                Send the applicant a copy of the report with it, and allow the waiting period before
                the final notice.
              </>
            ) : preAdverseSent ? (
              <>
                This will be recorded as the <span className="font-medium">final notice</span>,
                following the pre-adverse notice already on record.
              </>
            ) : (
              <>
                This will be recorded as a <span className="font-medium">final notice</span>. No
                consumer report was used, so the two-step process does not apply.
              </>
            )}
          </div>

          <div className="flex gap-2">
            <Button size="sm" disabled={!complete || record.isPending} onClick={submit}>
              {record.isPending ? "Recording…" : "Record notice"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {finalSent && !open ? (
        <p className="mt-3 flex items-center gap-1.5 border-t border-border pt-3 text-xs text-muted-foreground">
          <CheckCircle2 className="h-3.5 w-3.5 text-paid" aria-hidden />
          The final notice is on record for this application.
        </p>
      ) : null}

      {consumerReportUsed && preAdverseSent && !finalSent && !open ? (
        <p className="mt-3 flex items-center gap-1.5 border-t border-border pt-3 text-xs text-due">
          <ShieldAlert className="h-3.5 w-3.5" aria-hidden />A pre-adverse notice has been sent. The
          final notice is still outstanding.
        </p>
      ) : null}
    </section>
  );
}
