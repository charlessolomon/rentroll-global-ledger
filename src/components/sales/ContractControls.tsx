import { useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Pill } from "@/components/kit/Pill";
import { describeApiError } from "@/lib/form-errors";
import { useAddSaleMilestone, useUpdateSalesContract } from "@/lib/queries";

type ContractStatus = "draft" | "reserved" | "exchanged" | "completed" | "cancelled";

const STATUS_LABEL: Record<ContractStatus, string> = {
  draft: "Draft",
  reserved: "Reserved",
  exchanged: "Exchanged",
  completed: "Completed",
  cancelled: "Cancelled",
};

const STATUS_TONE: Record<ContractStatus, "muted" | "due" | "info" | "paid" | "overdue"> = {
  draft: "muted",
  reserved: "due",
  exchanged: "info",
  completed: "paid",
  cancelled: "overdue",
};

export function ContractControls({
  contractId,
  status,
  completionTarget,
  outstanding,
  canEdit,
}: {
  contractId: string;
  status: ContractStatus;
  completionTarget: string | null;
  outstanding: string;
  canEdit: boolean;
}) {
  const [nextStatus, setNextStatus] = useState<ContractStatus>(status);
  const [target, setTarget] = useState(completionTarget ?? "");
  const [notes, setNotes] = useState("");
  const update = useUpdateSalesContract(contractId);

  const settled = Number(outstanding) === 0;
  const dirty =
    nextStatus !== status || target !== (completionTarget ?? "") || notes.trim().length > 0;

  async function save(overrides?: { status?: ContractStatus }) {
    const chosen = overrides?.status ?? nextStatus;
    try {
      await update.mutateAsync({
        ...(chosen !== status ? { status: chosen } : {}),
        ...(target !== (completionTarget ?? "") ? { completionTarget: target || null } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      toast.success(
        chosen === "cancelled"
          ? "Contract cancelled."
          : `Contract saved as ${STATUS_LABEL[chosen]}.`,
      );
      setNotes("");
      if (overrides?.status) setNextStatus(overrides.status);
    } catch (cause) {
      toast.error("The contract was not updated", { description: describeApiError(cause) });
    }
  }

  if (!canEdit) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-sm text-muted-foreground">Status</span>
        <Pill tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Pill>
      </div>
    );
  }

  return (
    <section className="rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h3 className="font-display text-sm font-semibold">Contract</h3>
          <Pill tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Pill>
        </div>
        {status !== "cancelled" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={update.isPending}
            onClick={() => {
              if (
                window.confirm(
                  "Cancel this contract? Instalments already raised stay on the ledger as a record of what was agreed.",
                )
              ) {
                void save({ status: "cancelled" });
              }
            }}
          >
            Cancel contract
          </Button>
        ) : null}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="contract-status">Status</Label>
          <Select
            value={nextStatus}
            onValueChange={(value) => setNextStatus(value as ContractStatus)}
          >
            <SelectTrigger id="contract-status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="draft">Draft</SelectItem>
              <SelectItem value="reserved">Reserved</SelectItem>
              <SelectItem value="exchanged">Exchanged</SelectItem>
              <SelectItem value="completed" disabled={!settled}>
                Completed
              </SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
          {!settled ? (
            <p className="text-xs text-muted-foreground">
              Completion stays closed until the balance is nil.
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="contract-target">Completion target</Label>
          <Input
            id="contract-target"
            type="date"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
          />
        </div>
      </div>

      <div className="mt-3 space-y-1.5">
        <Label htmlFor="contract-notes">Add a note (optional)</Label>
        <Textarea
          id="contract-notes"
          rows={2}
          maxLength={2000}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          placeholder="What changed, and why."
        />
      </div>

      <div className="mt-3 flex justify-end">
        <Button size="sm" disabled={!dirty || update.isPending} onClick={() => void save()}>
          {update.isPending ? "Saving…" : "Save contract"}
        </Button>
      </div>
    </section>
  );
}

export function AddMilestoneForm({
  contractId,
  nextSequence,
}: {
  contractId: string;
  nextSequence: number;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [dueDate, setDueDate] = useState("");
  const add = useAddSaleMilestone(contractId);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    try {
      await add.mutateAsync({
        label: label.trim(),
        sequence: nextSequence,
        ...(dueDate ? { dueDate } : {}),
      });
      toast.success("Milestone added.");
      setLabel("");
      setDueDate("");
      setOpen(false);
    } catch (cause) {
      toast.error("The milestone was not added", { description: describeApiError(cause) });
    }
  }

  if (!open) {
    return (
      <Button size="sm" variant="outline" className="mt-3" onClick={() => setOpen(true)}>
        <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Add a milestone
      </Button>
    );
  }

  return (
    <form onSubmit={submit} className="mt-3 space-y-3 rounded-lg border border-border p-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_11rem]">
        <div className="space-y-1.5">
          <Label htmlFor="milestone-label">What is being built</Label>
          <Input
            id="milestone-label"
            required
            maxLength={200}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            placeholder="Roof on and watertight"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="milestone-due">Due (optional)</Label>
          <Input
            id="milestone-due"
            type="date"
            value={dueDate}
            onChange={(event) => setDueDate(event.target.value)}
          />
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!label.trim() || add.isPending}>
          {add.isPending ? "Adding…" : "Add milestone"}
        </Button>
      </div>
    </form>
  );
}
