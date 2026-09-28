import { useState } from "react";
import { FileText, ImageIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FileUpload } from "@/components/kit/FileUpload";
import { PhotoCapture } from "@/components/kit/PhotoCapture";
import { SubmissionStatusPill } from "@/components/inspections/SubmissionStatusPill";
import { describeApiError } from "@/lib/form-errors";
import { formatDate } from "@/lib/portfolio";
import { useRecordInspectionSubmission, useSignedMedia, type InspectionRow } from "@/lib/queries";

const VIA_LABEL: Record<string, string> = {
  tenant_portal: "the tenant portal",
  whatsapp: "WhatsApp",
  email: "email",
  in_person: "in person",
};

function localToday(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 10);
}

export function TenantSubmissionPanel({
  inspection,
  canRecord,
}: {
  inspection: InspectionRow;
  canRecord: boolean;
}) {
  const submission = inspection.submission;
  const locked = inspection.completedAt !== null;
  const [formPath, setFormPath] = useState<string | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [via, setVia] = useState<"whatsapp" | "email" | "in_person">("whatsapp");
  const [submittedOn, setSubmittedOn] = useState(localToday);
  const record = useRecordInspectionSubmission();

  const stored = [submission.formPath, ...submission.photoPaths].filter((path): path is string =>
    Boolean(path),
  );
  const { resolve } = useSignedMedia(stored);

  const kindWord = inspection.kind === "move_out" ? "move-out" : "move-in";

  async function save() {
    if (!formPath) return;
    try {
      const result = await record.mutateAsync({
        inspectionId: inspection.id,
        formPath,
        photoPaths: photos,
        submittedVia: via,
        submittedOn,
      });
      toast.success(
        result.status === "late"
          ? "Recorded. It arrived after the deadline, so it is marked late."
          : "Tenant submission recorded.",
      );
    } catch (cause) {
      toast.error("The submission was not recorded", { description: describeApiError(cause) });
    }
  }

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold">Tenant condition report</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            The tenant&apos;s own {kindWord} condition form and photos. Required before this
            inspection can be completed.
          </p>
        </div>
        <SubmissionStatusPill status={submission.status} />
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">Deadline</dt>
          <dd className="tabular font-medium">
            {submission.dueOn ? formatDate(submission.dueOn) : "No deadline set"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Received</dt>
          <dd className="tabular font-medium">
            {submission.submittedAt ? formatDate(submission.submittedAt.slice(0, 10)) : "Not yet"}
          </dd>
        </div>
        {submission.submittedVia ? (
          <div>
            <dt className="text-xs text-muted-foreground">How</dt>
            <dd>
              Via {VIA_LABEL[submission.submittedVia] ?? submission.submittedVia}
              {submission.recordedByName ? (
                <span className="block text-xs text-muted-foreground">
                  recorded by {submission.recordedByName}
                </span>
              ) : null}
            </dd>
          </div>
        ) : null}
      </dl>

      {submission.submittedAt ? (
        <ul className="mt-4 flex flex-wrap gap-2 text-sm">
          {submission.formPath ? (
            <li>
              <EvidenceLink url={resolve(submission.formPath)} label="Condition form" icon="form" />
            </li>
          ) : null}
          {submission.photoPaths.map((path, index) => (
            <li key={path}>
              <EvidenceLink url={resolve(path)} label={`Photo ${index + 1}`} icon="photo" />
            </li>
          ))}
        </ul>
      ) : canRecord && !locked ? (
        <div className="mt-5 space-y-4 border-t border-border pt-4">
          <p className="text-sm text-muted-foreground">
            The tenant can submit this from their portal. If they sent it another way, record it
            here with screenshots as proof.
          </p>
          <div className="space-y-1.5">
            <Label>Condition form</Label>
            <FileUpload
              kind="inspection"
              value={formPath}
              onChange={setFormPath}
              label="Upload the completed form (PDF or photo)"
            />
          </div>
          <div className="space-y-1.5">
            <Label>Photos or screenshots of what the tenant sent</Label>
            <PhotoCapture
              kind="inspection"
              value={photos}
              onChange={setPhotos}
              label="Add photos or screenshots"
              max={12}
              camera={false}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="submission-via">Tenant sent it by</Label>
              <Select value={via} onValueChange={(next) => setVia(next as typeof via)}>
                <SelectTrigger id="submission-via">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="whatsapp">WhatsApp</SelectItem>
                  <SelectItem value="email">Email</SelectItem>
                  <SelectItem value="in_person">In person</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="submission-date">Date the tenant sent it</Label>
              <input
                id="submission-date"
                type="date"
                max={localToday()}
                value={submittedOn}
                onChange={(event) => setSubmittedOn(event.target.value)}
                className="tabular flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              />
            </div>
          </div>
          <Button
            onClick={() => void save()}
            disabled={!formPath || photos.length === 0 || !submittedOn || record.isPending}
          >
            {record.isPending ? "Saving…" : "Record tenant submission"}
          </Button>
          {!formPath || photos.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              Both the form and at least one photo are required.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function EvidenceLink({
  url,
  label,
  icon,
}: {
  url: string | null;
  label: string;
  icon: "form" | "photo";
}) {
  const Icon = icon === "form" ? FileText : ImageIcon;
  const body = (
    <>
      <Icon className="h-4 w-4" aria-hidden /> {label}
    </>
  );
  return url ? (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="focus-ringed inline-flex h-11 items-center gap-1.5 rounded-md border border-border px-3 hover:bg-muted"
    >
      {body}
    </a>
  ) : (
    <span className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border px-3 text-muted-foreground">
      {body}
    </span>
  );
}
