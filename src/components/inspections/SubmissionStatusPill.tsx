import { Pill } from "@/components/kit/Pill";
import type { SubmissionStatus } from "@/lib/queries";

export const SUBMISSION_STATUS: Record<
  SubmissionStatus,
  { label: string; tone: "paid" | "due" | "overdue" | "muted" | "info" }
> = {
  not_applicable: { label: "Not required", tone: "muted" },
  awaiting: { label: "Awaiting tenant", tone: "due" },
  overdue: { label: "Overdue", tone: "overdue" },
  on_time: { label: "Received on time", tone: "paid" },
  late: { label: "Received late", tone: "overdue" },
  received: { label: "Received", tone: "paid" },
};

export function SubmissionStatusPill({ status }: { status: SubmissionStatus }) {
  const meta = SUBMISSION_STATUS[status] ?? SUBMISSION_STATUS.awaiting;
  return <Pill tone={meta.tone}>{meta.label}</Pill>;
}
