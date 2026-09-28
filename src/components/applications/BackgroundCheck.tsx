import { toast } from "sonner";
import { Pill } from "@/components/kit/Pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatDate } from "@/lib/portfolio";
import { describeApiError } from "@/lib/form-errors";
import { useSetBackgroundCheck, type BackgroundCheckStatus } from "@/lib/queries";

export const BACKGROUND_CHECK: Record<
  BackgroundCheckStatus,
  { label: string; tone: "paid" | "due" | "overdue" | "muted" | "info" }
> = {
  not_started: { label: "Not started", tone: "muted" },
  in_progress: { label: "In progress", tone: "due" },
  clear: { label: "Clear", tone: "paid" },
  concerns: { label: "Concerns found", tone: "overdue" },
  not_required: { label: "Not required", tone: "info" },
};

export function BackgroundCheckPill({ status }: { status: BackgroundCheckStatus }) {
  const meta = BACKGROUND_CHECK[status] ?? BACKGROUND_CHECK.not_started;
  return <Pill tone={meta.tone}>{meta.label}</Pill>;
}

export function BackgroundCheckControl({
  applicationId,
  status,
  updatedAt,
  updatedByName,
  canEdit,
}: {
  applicationId: string;
  status: BackgroundCheckStatus;
  updatedAt: string | null;
  updatedByName: string | null;
  canEdit: boolean;
}) {
  const mutation = useSetBackgroundCheck();

  return (
    <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
      <h3 className="font-display text-sm font-semibold">Background check</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Record where the check stands. Keep findings in your screening provider's report, not here.
      </p>
      <div className="mt-3">
        {canEdit ? (
          <Select
            value={status}
            disabled={mutation.isPending}
            onValueChange={(next) =>
              mutation.mutate(
                { applicationId, status: next as BackgroundCheckStatus },
                {
                  onSuccess: () =>
                    toast.success(
                      `Background check set to ${BACKGROUND_CHECK[next as BackgroundCheckStatus].label.toLowerCase()}.`,
                    ),
                  onError: (cause) =>
                    toast.error("The background check was not updated", {
                      description: describeApiError(cause),
                    }),
                },
              )
            }
          >
            <SelectTrigger aria-label="Background check status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(BACKGROUND_CHECK) as BackgroundCheckStatus[]).map((key) => (
                <SelectItem key={key} value={key}>
                  {BACKGROUND_CHECK[key].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <BackgroundCheckPill status={status} />
        )}
      </div>
      {updatedAt ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Updated {formatDate(updatedAt.slice(0, 10))}
          {updatedByName ? ` by ${updatedByName}` : ""}
        </p>
      ) : null}
    </div>
  );
}
