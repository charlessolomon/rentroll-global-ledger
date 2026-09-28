import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, Camera, Check, CircleAlert, Lock, X } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { TenantSubmissionPanel } from "@/components/inspections/TenantSubmissionPanel";
import { PhotoCapture } from "@/components/kit/PhotoCapture";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import {
  useCompleteInspection,
  useInspection,
  useUpdateInspection,
  type ChecklistItem,
} from "@/lib/queries";
import { formatDate } from "@/lib/portfolio";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/app/inspections/$inspectionId")({
  head: () => ({ meta: [{ title: "Inspection | Rentroll" }] }),
  component: InspectionPage,
});

/**
 * THE CHECKLIST.
 *
 * Built for a phone held in one hand in a stairwell, and it happens to work on
 * a desktop too — not the other way round. Every control is a 44px target, each
 * item saves the moment it is answered, and nothing is lost if the connection
 * drops between the kitchen and the bathroom.
 *
 * A completed inspection is READ ONLY here. Evidence that can be revised after
 * a tenant queries a deduction is not evidence, so the screen stops offering
 * controls rather than offering ones the API will refuse.
 */
function InspectionPage() {
  const { inspectionId } = Route.useParams();
  const { data, isLoading, error, refetch } = useInspection(inspectionId);
  const update = useUpdateInspection();
  const complete = useCompleteInspection();

  const inspection = data?.inspection;
  const locked = Boolean(inspection?.completedAt);
  const checklist = inspection?.checklist ?? [];

  const answered = checklist.filter((item) => item.ok !== null).length;
  const failed = checklist.filter((item) => item.ok === false);
  const undocumented = failed.filter((item) => !item.photoPath);
  const outstanding = checklist.length - answered;
  const needsSubmission =
    (inspection?.kind === "move_in" || inspection?.kind === "move_out") &&
    !inspection?.submission?.submittedAt;

  const [note, setNote] = useState<string | null>(null);

  return (
    <AppShell
      title={inspection ? `${inspection.kindLabel} inspection` : "Inspection"}
      subtitle={
        inspection
          ? [inspection.unitLabel, inspection.propertyName].filter(Boolean).join(", ")
          : undefined
      }
    >
      <div className="mb-4">
        <Link
          to="/app/inspections"
          className="focus-ringed inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          All move-in/move-out inspections
        </Link>
      </div>

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<TableSkeleton rows={6} />}
      >
        {inspection ? (
          <div className="mx-auto max-w-3xl space-y-5">
            <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-base font-semibold">
                      {answered} of {checklist.length} answered
                    </h2>
                    {locked ? (
                      <Pill tone="paid">
                        <Lock className="h-3 w-3" aria-hidden />
                        Completed {formatDate(inspection.completedAt!.slice(0, 10))}
                      </Pill>
                    ) : (
                      <Pill tone="due">In progress</Pill>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {inspection.inspectorName
                      ? `Recorded by ${inspection.inspectorName}`
                      : "No inspector recorded"}
                    {inspection.tenantName ? ` · ${inspection.tenantName}` : ""}
                  </p>
                </div>

                {failed.length > 0 ? <Pill tone="overdue">{failed.length} flagged</Pill> : null}
              </div>

              <Progress
                value={checklist.length === 0 ? 0 : (answered / checklist.length) * 100}
                className="mt-3 h-2"
              />
            </section>

            {inspection.kind === "move_in" || inspection.kind === "move_out" ? (
              <TenantSubmissionPanel inspection={inspection} canRecord />
            ) : null}

            <ul className="space-y-3">
              {checklist.map((item) => (
                <ChecklistCard
                  key={item.key}
                  item={item}
                  locked={locked}
                  saving={update.isPending}
                  onChange={(patch) =>
                    update.mutate(
                      { inspectionId, item: { key: item.key, ...patch } },
                      {
                        onError: (mutationError) => toast.error(mutationError.message),
                      },
                    )
                  }
                />
              ))}
            </ul>

            <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h2 className="font-display text-base font-semibold">Overall note</h2>
              <Textarea
                value={note ?? inspection.note ?? ""}
                onChange={(event) => setNote(event.target.value)}
                onBlur={() => {
                  if (locked || note === null) return;
                  update.mutate({ inspectionId, note });
                }}
                rows={3}
                disabled={locked}
                className="mt-2"
                placeholder="Anything the checklist does not cover."
                aria-label="Overall note"
              />
            </section>

            {!locked ? (
              <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
                {/* The two refusals stated BEFORE the button, not after it is
                    pressed. A field worker who has walked back to the van
                    should not learn there that a photo was missing. */}
                {outstanding > 0 ? (
                  <p className="mb-3 flex items-start gap-2 text-sm text-muted-foreground">
                    <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    {outstanding} item{outstanding === 1 ? "" : "s"} still to answer.
                  </p>
                ) : null}

                {needsSubmission ? (
                  <p className="mb-3 flex items-start gap-2 text-sm text-overdue">
                    <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    The tenant&apos;s condition form and photos are required before completing.
                  </p>
                ) : null}

                {undocumented.length > 0 ? (
                  <p className="mb-3 flex items-start gap-2 text-sm text-overdue">
                    <Camera className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                    Photograph the problem before completing:{" "}
                    {undocumented.map((item) => item.label).join(", ")}. A deduction without a
                    photograph is one you will lose.
                  </p>
                ) : null}

                <Button
                  className="h-11 w-full sm:w-auto"
                  disabled={
                    outstanding > 0 ||
                    undocumented.length > 0 ||
                    needsSubmission ||
                    complete.isPending
                  }
                  onClick={() =>
                    complete.mutate(
                      { inspectionId, ...(note !== null ? { note } : {}) },
                      {
                        onSuccess: () => toast.success("Inspection completed and locked."),
                        onError: (mutationError) => toast.error(mutationError.message),
                      },
                    )
                  }
                >
                  {complete.isPending ? "Completing…" : "Complete inspection"}
                </Button>

                <p className="mt-2 text-xs text-muted-foreground">
                  Completing locks the checklist. Anything found afterwards is a new inspection.
                </p>
              </section>
            ) : null}
          </div>
        ) : null}
      </QueryState>
    </AppShell>
  );
}

function ChecklistCard({
  item,
  locked,
  saving,
  onChange,
}: {
  item: ChecklistItem;
  locked: boolean;
  saving: boolean;
  onChange: (patch: Partial<ChecklistItem>) => void;
}) {
  const [note, setNote] = useState<string | null>(null);
  const needsPhoto = item.ok === false && !item.photoPath;

  return (
    <li
      className={cn(
        "rounded-xl border bg-card p-4 shadow-plate transition-colors",
        needsPhoto ? "border-overdue/50" : "border-border",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <span className="text-sm font-medium">{item.label}</span>

        {locked ? (
          item.ok === true ? (
            <Pill tone="paid">In order</Pill>
          ) : item.ok === false ? (
            <Pill tone="overdue">Problem</Pill>
          ) : (
            <Pill tone="muted">Not answered</Pill>
          )
        ) : (
          <div className="flex gap-2">
            {/* 44px targets. This is pressed with a thumb, outdoors. */}
            <Button
              type="button"
              variant={item.ok === true ? "default" : "outline"}
              className="h-11 px-4"
              disabled={saving}
              onClick={() => onChange({ ok: true })}
              aria-pressed={item.ok === true}
            >
              <Check className="mr-1.5 h-4 w-4" aria-hidden />
              In order
            </Button>
            <Button
              type="button"
              variant={item.ok === false ? "destructive" : "outline"}
              className="h-11 px-4"
              disabled={saving}
              onClick={() => onChange({ ok: false })}
              aria-pressed={item.ok === false}
            >
              <X className="mr-1.5 h-4 w-4" aria-hidden />
              Problem
            </Button>
          </div>
        )}
      </div>

      {/* The photograph slot opens as soon as a problem is recorded, because
          the moment to take it is now, standing in front of it. */}
      {item.ok === false && !locked ? (
        <div className="mt-3 space-y-3">
          <PhotoCapture
            kind="inspection"
            max={1}
            value={item.photoPath ? [item.photoPath] : []}
            onChange={(paths) => onChange({ photoPath: paths[0] ?? null })}
            label={item.photoPath ? "Replace the photograph" : "Photograph the problem"}
          />

          <Textarea
            value={note ?? item.note ?? ""}
            onChange={(event) => setNote(event.target.value)}
            onBlur={() => {
              if (note === null) return;
              onChange({ note });
            }}
            rows={2}
            placeholder="What is wrong with it?"
            aria-label={`Note for ${item.label}`}
          />
        </div>
      ) : null}

      {locked && item.note ? (
        <p className="mt-2 text-sm text-muted-foreground">{item.note}</p>
      ) : null}

      {locked && item.photoPath ? (
        <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Camera className="h-3 w-3" aria-hidden />
          Photograph on file
        </p>
      ) : null}
    </li>
  );
}
