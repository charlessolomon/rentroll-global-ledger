import { useState } from "react";
import { History, Lock, ScrollText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SectionHeading } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Skeleton } from "@/components/ui/skeleton";
import { useCan } from "@/lib/session-context";
import { usePublishScreeningCriteria, useScreeningCriteria } from "@/lib/queries";
import { formatDate } from "@/lib/portfolio";
import { describeApiError } from "@/lib/form-errors";

/**
 * WRITTEN SCREENING CRITERIA — US JURISDICTIONS ONLY.
 *
 * The standard every applicant is judged against, in writing, before anyone is
 * judged against it. Three properties of this screen are the whole point:
 *
 *   A PUBLISHED VERSION IS IMMUTABLE. There is no edit control anywhere here —
 *   only "publish a new version", which closes the one in force and opens the
 *   next. Every decision records the version it was judged against, and a
 *   criteria row rewritten afterwards would make that record a lie.
 *
 *   IT APPLIES TO EVERY APPLICANT EQUALLY. That is what a written, versioned
 *   standard is for: the defence against a fair-housing complaint is being able
 *   to show the same bar was applied to everyone, and which bar it was.
 *
 *   IT IS PROSE, NOT A SCORE. The income multiple and credit floor are
 *   optional, structured hints; the body is where the actual standard lives,
 *   because most real criteria do not reduce to two numbers.
 */
export function ScreeningCriteriaPanel({
  propertyId,
  propertyName,
  jurisdictionCode,
}: {
  propertyId?: string | undefined;
  propertyName?: string | undefined;
  jurisdictionCode: string;
}) {
  const canPublish = useCan("org.settings");
  const { data, isLoading } = useScreeningCriteria(propertyId);
  const publish = usePublishScreeningCriteria();

  const [drafting, setDrafting] = useState(false);
  const [body, setBody] = useState("");
  const [incomeMultiple, setIncomeMultiple] = useState("");
  const [minimumCreditScore, setMinimumCreditScore] = useState("");
  const [showHistory, setShowHistory] = useState(false);

  // US only. Nigerian lettings have no FCRA-equivalent regime, and presenting
  // one would be an obligation invented by software.
  if (!jurisdictionCode.startsWith("US-")) return null;

  const criteria = data?.criteria ?? [];
  const current = criteria.find((entry) => entry.isCurrent);
  const superseded = criteria.filter((entry) => !entry.isCurrent);

  const submit = () => {
    publish.mutate(
      {
        propertyId: propertyId ?? null,
        body: body.trim(),
        ...(incomeMultiple.trim() === "" ? {} : { incomeMultiple: incomeMultiple.trim() }),
        ...(minimumCreditScore.trim() === ""
          ? {}
          : { minimumCreditScore: Number(minimumCreditScore) }),
      },
      {
        onSuccess: (result) => {
          toast.success(`Version ${result.version} published and now in force.`);
          setDrafting(false);
          setBody("");
        },
        onError: (error) => toast.error(describeApiError(error)),
      },
    );
  };

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <SectionHeading
        title="Screening criteria"
        description={
          propertyName
            ? `The written standard for ${propertyName}, applied to every applicant.`
            : "The organisation-wide written standard, applied to every applicant."
        }
        action={
          canPublish && !drafting ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                // Start from the version in force, so publishing a change is an
                // edit of the text rather than a retype from nothing.
                setBody(current?.body ?? "");
                setIncomeMultiple(current?.incomeMultiple ?? "");
                setMinimumCreditScore(
                  current?.minimumCreditScore ? String(current.minimumCreditScore) : "",
                );
                setDrafting(true);
              }}
            >
              <ScrollText className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              {current ? "Publish a new version" : "Publish criteria"}
            </Button>
          ) : null
        }
      />

      {isLoading ? (
        <Skeleton className="h-24 w-full rounded-lg" />
      ) : !current ? (
        <p className="text-sm text-muted-foreground">
          No written criteria published. Until there are, a decline recorded here cannot name the
          standard it was judged against — which is the record that answers a fair-housing
          complaint.
        </p>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone="paid">
              <Lock className="h-3 w-3" aria-hidden />
              Version {current.version} — in force
            </Pill>
            <span className="text-xs text-muted-foreground">
              since {formatDate(current.effectiveFrom)}
              {current.publishedByName ? ` · published by ${current.publishedByName}` : ""}
            </span>
          </div>

          <p className="whitespace-pre-wrap rounded-lg border border-border bg-surface p-4 text-sm leading-relaxed">
            {current.body}
          </p>

          {current.incomeMultiple || current.minimumCreditScore ? (
            <dl className="flex flex-wrap gap-6 text-sm">
              {current.incomeMultiple ? (
                <div>
                  <dt className="text-xs text-muted-foreground">Income requirement</dt>
                  <dd className="tabular font-medium">
                    {Number(current.incomeMultiple)}× the monthly rent
                  </dd>
                </div>
              ) : null}
              {current.minimumCreditScore ? (
                <div>
                  <dt className="text-xs text-muted-foreground">Minimum credit score</dt>
                  <dd className="tabular font-medium">{current.minimumCreditScore}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}
        </div>
      )}

      {/* Superseded versions stay readable — a decision made last year points at
          the version that was in force last year, and that text has to remain
          available to defend it. */}
      {superseded.length > 0 ? (
        <div className="mt-4 border-t border-border pt-3">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={() => setShowHistory((value) => !value)}
          >
            <History className="mr-1.5 h-3.5 w-3.5" aria-hidden />
            {showHistory ? "Hide" : `${superseded.length} superseded version`}
            {!showHistory && superseded.length !== 1 ? "s" : ""}
          </Button>

          {showHistory ? (
            <ul className="mt-2 space-y-3">
              {superseded.map((entry) => (
                <li key={entry.id} className="rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Pill tone="muted">Version {entry.version}</Pill>
                    <span>
                      {formatDate(entry.effectiveFrom)}
                      {entry.effectiveTo ? ` to ${formatDate(entry.effectiveTo)}` : ""}
                    </span>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-sm text-muted-foreground">
                    {entry.body}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {drafting ? (
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          <div className="space-y-1.5">
            <Label htmlFor="criteria-body">The written standard</Label>
            <Textarea
              id="criteria-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={8}
              placeholder={
                "Applicants must show verifiable gross income of at least three times the monthly rent.\n\n" +
                "A satisfactory reference from the most recent landlord is required.\n\n" +
                "Adverse credit is considered in the context of the whole application, not as an automatic bar."
              }
            />
            <p className="text-xs text-muted-foreground">
              Write what you actually apply, in full sentences. This text is what you would show to
              defend a decision — and it is applied identically to every applicant.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="criteria-income">Income multiple</Label>
              <Input
                id="criteria-income"
                value={incomeMultiple}
                onChange={(event) => setIncomeMultiple(event.target.value.replace(/[^\d.]/g, ""))}
                inputMode="decimal"
                className="tabular"
                placeholder="3"
              />
              <p className="text-xs text-muted-foreground">Optional. Times the monthly rent.</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="criteria-credit">Minimum credit score</Label>
              <Input
                id="criteria-credit"
                value={minimumCreditScore}
                onChange={(event) =>
                  setMinimumCreditScore(event.target.value.replace(/\D/g, "").slice(0, 4))
                }
                inputMode="numeric"
                className="tabular"
                placeholder="620"
              />
              <p className="text-xs text-muted-foreground">Optional.</p>
            </div>
          </div>

          <p className="rounded-lg bg-muted px-3 py-2.5 text-xs text-muted-foreground">
            Publishing creates{" "}
            <span className="font-medium text-foreground">
              version {(current?.version ?? 0) + 1}
            </span>{" "}
            and closes the one in force. Nothing already published is changed — decisions already
            made keep pointing at the version they were judged against.
          </p>

          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={body.trim().length < 10 || publish.isPending}
              onClick={submit}
            >
              {publish.isPending ? "Publishing…" : "Publish"}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setDrafting(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
