import type { Queryable } from "./db.js";
import { unprocessable } from "./errors.js";

export const CONDITION_REPORT_KINDS = ["move_in", "move_out"] as const;

const DEADLINE_KEY: Record<(typeof CONDITION_REPORT_KINDS)[number], string> = {
  move_in: "move_in_condition_report",
  move_out: "move_out_condition_report",
};

export type SubmissionStatus =
  "not_applicable" | "awaiting" | "overdue" | "on_time" | "late" | "received";

export function isConditionReportKind(
  kind: string,
): kind is (typeof CONDITION_REPORT_KINDS)[number] {
  return (CONDITION_REPORT_KINDS as readonly string[]).includes(kind);
}

export async function conditionReportDueOn(
  client: Queryable,
  kind: string,
  tenancyId: string | null | undefined,
): Promise<string | null> {
  if (!tenancyId || !isConditionReportKind(kind)) return null;

  const { rows } = await client.query<{ due_on: string | null }>(
    `
    select (anchor_date + d.days)::text as due_on
      from public.tenancies t
      join public.properties p on p.id = t.property_id
      cross join lateral (
        select case when $2 = 'move_in' then t.start_date
                    else coalesce(t.ended_on, t.end_date) end as anchor_date
      ) a
      cross join lateral public.jurisdiction_rule_at(p.jurisdiction_code, a.anchor_date) r
      join public.jurisdiction_statutory_deadlines d
        on d.jurisdiction_rule_id = r.id and d.key = $3
     where t.id = $1
    `,
    [tenancyId, kind, DEADLINE_KEY[kind]],
  );
  return rows[0]?.due_on ?? null;
}

export function submissionStatus(input: {
  kind: string;
  dueOn: string | null;
  submittedAt: string | Date | null;
  today?: string;
}): SubmissionStatus {
  if (!isConditionReportKind(input.kind)) return "not_applicable";
  const today = input.today ?? new Date().toISOString().slice(0, 10);

  if (input.submittedAt) {
    if (!input.dueOn) return "received";
    const submittedOn = new Date(input.submittedAt).toISOString().slice(0, 10);
    return submittedOn <= input.dueOn ? "on_time" : "late";
  }

  if (input.dueOn && today > input.dueOn) return "overdue";
  return "awaiting";
}

export function assertInspectionPaths(
  organisationId: string,
  formPath: string,
  photoPaths: readonly string[],
): void {
  const prefix = `${organisationId}/inspection/`;
  const bad = [formPath, ...photoPaths].filter(
    (path) => !path.startsWith(prefix) || path.includes(".."),
  );
  if (bad.length > 0) {
    throw unprocessable("Upload the condition form and photos through this app before submitting.");
  }
  if (photoPaths.length === 0) {
    throw unprocessable("At least one photo is required with the condition form.");
  }
}
