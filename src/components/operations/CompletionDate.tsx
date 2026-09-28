import { useState } from "react";
import { CalendarCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { describeApiError } from "@/lib/form-errors";
import { formatDate } from "@/lib/portfolio";
import { useSetWorkOrderCompletedOn, type WorkOrderStatus } from "@/lib/queries";

function localToday(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 10);
}

export function CompletionDate({
  workOrderId,
  status,
  completedOn,
  reportedOn,
  canEdit,
  dateFormat,
}: {
  workOrderId: string;
  status: WorkOrderStatus;
  completedOn: string | null;
  reportedOn: string;
  canEdit: boolean;
  dateFormat?: string | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(completedOn ?? localToday());
  const mutation = useSetWorkOrderCompletedOn();
  const editable = canEdit && (status === "closed" || status === "in_progress");

  if (!completedOn && !editable) return null;

  async function save() {
    try {
      await mutation.mutateAsync({ workOrderId, completedOn: value });
      toast.success("Completion date saved.");
      setEditing(false);
    } catch (cause) {
      toast.error("The completion date was not saved", { description: describeApiError(cause) });
    }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-3 py-2 text-sm">
      <CalendarCheck className="h-4 w-4 text-muted-foreground" aria-hidden />
      {editing ? (
        <>
          <label htmlFor="completed-on" className="text-muted-foreground">
            Work completed on
          </label>
          <input
            id="completed-on"
            type="date"
            min={reportedOn.slice(0, 10)}
            max={localToday()}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            className="tabular h-9 rounded-md border border-input bg-background px-2 text-sm"
          />
          <Button size="sm" onClick={() => void save()} disabled={!value || mutation.isPending}>
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          <span>
            {completedOn ? (
              <>
                Work completed on{" "}
                <span className="font-medium">{formatDate(completedOn, dateFormat)}</span>
              </>
            ) : (
              <span className="text-muted-foreground">No completion date recorded yet</span>
            )}
          </span>
          {editable ? (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              {completedOn ? "Change" : "Record date"}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
