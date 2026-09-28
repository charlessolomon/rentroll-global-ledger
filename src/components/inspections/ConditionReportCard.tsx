import { useState } from "react";
import { CheckCircle2, ClipboardCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FileUpload } from "@/components/kit/FileUpload";
import { PhotoCapture } from "@/components/kit/PhotoCapture";
import { describeApiError } from "@/lib/form-errors";
import { formatDate } from "@/lib/portfolio";
import { useSubmitConditionReport, type PortalConditionReport } from "@/lib/queries";

function daysUntil(dueOn: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const due = new Date(`${dueOn}T00:00:00`);
  return Math.round((due.getTime() - today.getTime()) / 86_400_000);
}

export function ConditionReportCard({
  reports,
  dateFormat,
}: {
  reports: PortalConditionReport[];
  dateFormat?: string | undefined;
}) {
  if (reports.length === 0) return null;
  return (
    <div className="space-y-4">
      {reports.map((report) => (
        <ConditionReport key={report.id} report={report} dateFormat={dateFormat} />
      ))}
    </div>
  );
}

function ConditionReport({
  report,
  dateFormat,
}: {
  report: PortalConditionReport;
  dateFormat?: string | undefined;
}) {
  const [formPath, setFormPath] = useState<string | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const submit = useSubmitConditionReport();
  const moment = report.kind === "move_out" ? "moving out" : "moving in";
  const title =
    report.kind === "move_out" ? "Move-out condition report" : "Move-in condition report";

  if (report.submittedAt) {
    return (
      <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
        <div className="flex items-center gap-2 text-paid">
          <CheckCircle2 className="h-5 w-5" aria-hidden />
          <h2 className="font-display text-base font-semibold">{title} received</h2>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          Sent {formatDate(report.submittedAt.slice(0, 10), dateFormat)}
          {report.status === "late" ? " — after the deadline." : "."} Keep your own copy of the
          photos too.
        </p>
      </section>
    );
  }

  const days = report.dueOn ? daysUntil(report.dueOn) : null;
  const late = days !== null && days < 0;

  async function send() {
    if (!formPath) return;
    try {
      await submit.mutateAsync({ inspectionId: report.id, formPath, photoPaths: photos });
      toast.success("Thank you. Your condition report has been sent.");
    } catch (cause) {
      toast.error("It did not send", { description: describeApiError(cause) });
    }
  }

  return (
    <section
      className={
        late
          ? "rounded-xl border-2 border-overdue bg-card p-5 shadow-plate"
          : "rounded-xl border-2 border-due bg-card p-5 shadow-plate"
      }
    >
      <div className="flex items-center gap-2">
        <ClipboardCheck className="h-5 w-5" aria-hidden />
        <h2 className="font-display text-base font-semibold">{title} needed</h2>
      </div>
      <p className="mt-1 text-sm">
        Fill in the condition form and add photos of each room. This protects you when {moment} — it
        is the record of how the home looked.
      </p>
      {report.dueOn ? (
        <p
          className={
            late ? "mt-2 text-sm font-semibold text-overdue" : "mt-2 text-sm font-semibold"
          }
        >
          {late
            ? `It was due ${formatDate(report.dueOn, dateFormat)}. Please send it now.`
            : days === 0
              ? "Due today."
              : `Due ${formatDate(report.dueOn, dateFormat)} — ${days} day${days === 1 ? "" : "s"} left.`}
        </p>
      ) : null}

      <div className="mt-4 space-y-4">
        <div className="space-y-1.5">
          <Label>Your completed condition form</Label>
          <FileUpload
            kind="inspection"
            value={formPath}
            onChange={setFormPath}
            label="Upload the form (PDF or photo of it)"
          />
        </div>
        <div className="space-y-1.5">
          <Label>Photos of the home</Label>
          <PhotoCapture
            kind="inspection"
            value={photos}
            onChange={setPhotos}
            label="Add photos"
            max={20}
            camera={false}
          />
        </div>
        <Button
          className="h-11 w-full"
          disabled={!formPath || photos.length === 0 || submit.isPending}
          onClick={() => void send()}
        >
          {submit.isPending ? "Sending…" : "Send my condition report"}
        </Button>
        {!formPath || photos.length === 0 ? (
          <p className="text-xs text-muted-foreground">You need the form and at least one photo.</p>
        ) : null}
      </div>
    </section>
  );
}
