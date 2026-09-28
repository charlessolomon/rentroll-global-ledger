import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ClipboardCheck, Plus } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { SubmissionStatusPill } from "@/components/inspections/SubmissionStatusPill";
import { EmptyState } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import {
  useInspectionCatalogue,
  useInspections,
  useProperties,
  useProperty,
  useTenancies,
  useStartInspection,
  type InspectionRow,
} from "@/lib/queries";
import { formatDate } from "@/lib/portfolio";

export const Route = createFileRoute("/app/inspections/")({
  head: () => ({
    meta: [
      { title: "Move-in/Move-out Inspections | Rentroll" },
      {
        name: "description",
        content:
          "Move-in, move-out and routine inspections with a photograph against every item — the evidence behind a deposit deduction.",
      },
    ],
  }),
  component: InspectionsPage,
});

function InspectionsPage() {
  const [status, setStatus] = useState<"open" | "completed" | "all">("all");
  const [scope, setScope] = useState<"condition" | "move_in" | "move_out" | "other" | "all">(
    "condition",
  );
  const { data, isLoading, error, refetch } = useInspections({ status });
  const inspections = (data?.inspections ?? []).filter((inspection) => {
    const condition = inspection.kind === "move_in" || inspection.kind === "move_out";
    if (scope === "all") return true;
    if (scope === "condition") return condition;
    if (scope === "other") return !condition;
    return inspection.kind === scope;
  });
  const overdue = inspections.filter((row) => row.submission?.status === "overdue").length;

  return (
    <AppShell
      title="Move-in/Move-out Inspections"
      subtitle={
        isLoading
          ? "Loading…"
          : `${inspections.length} shown${overdue > 0 ? ` · ${overdue} tenant form${overdue === 1 ? "" : "s"} overdue` : ""}`
      }
      actions={<StartInspectionDialog />}
    >
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Select value={scope} onValueChange={(value) => setScope(value as typeof scope)}>
          <SelectTrigger className="w-[15rem]" aria-label="Filter by kind">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="condition">Move-in and move-out</SelectItem>
            <SelectItem value="move_in">Move-in only</SelectItem>
            <SelectItem value="move_out">Move-out only</SelectItem>
            <SelectItem value="other">Routine, mid-term and safety</SelectItem>
            <SelectItem value="all">Every kind</SelectItem>
          </SelectContent>
        </Select>
        <Select value={status} onValueChange={(value) => setStatus(value as typeof status)}>
          <SelectTrigger className="w-[13rem]" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All inspections</SelectItem>
            <SelectItem value="open">In progress</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<TableSkeleton rows={5} />}
        isEmpty={inspections.length === 0}
        empty={
          <EmptyState
            icon={<ClipboardCheck className="h-6 w-6" />}
            title="No inspections yet"
            body="Record a move-in before a tenant collects the keys. It is the only thing that makes a move-out deduction defensible later."
            action={<StartInspectionDialog />}
          />
        }
      >
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-plate">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Kind</TableHead>
                  <TableHead>Where</TableHead>
                  <TableHead>Tenant</TableHead>
                  <TableHead>Tenant form due</TableHead>
                  <TableHead>Tenant submission</TableHead>
                  <TableHead>Inspector</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Progress</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {inspections.map((inspection) => (
                  <InspectionListRow key={inspection.id} inspection={inspection} />
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      </QueryState>
    </AppShell>
  );
}

function InspectionListRow({ inspection }: { inspection: InspectionRow }) {
  const complete = inspection.completedAt !== null;

  return (
    <TableRow className="cursor-pointer">
      <TableCell>
        <Link
          to="/app/inspections/$inspectionId"
          params={{ inspectionId: inspection.id }}
          className="focus-ringed font-medium hover:underline"
        >
          {inspection.kindLabel}
        </Link>
      </TableCell>
      <TableCell className="text-sm">
        {[inspection.unitLabel, inspection.propertyName].filter(Boolean).join(", ")}
      </TableCell>
      <TableCell className="text-sm">{inspection.tenantName ?? "—"}</TableCell>
      <TableCell className="tabular text-sm">
        {inspection.submission?.dueOn ? formatDate(inspection.submission.dueOn) : "—"}
      </TableCell>
      <TableCell>
        {inspection.submission && inspection.submission.status !== "not_applicable" ? (
          <SubmissionStatusPill status={inspection.submission.status} />
        ) : (
          <span className="text-xs text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell className="text-sm text-muted-foreground">
        {inspection.inspectorName ?? "—"}
      </TableCell>
      <TableCell className="tabular text-sm">
        {inspection.completedAt
          ? formatDate(inspection.completedAt.slice(0, 10))
          : inspection.scheduledFor
            ? formatDate(inspection.scheduledFor)
            : "—"}
      </TableCell>
      <TableCell className="text-sm">
        <span className="tabular">
          {inspection.answeredCount} / {inspection.itemCount}
        </span>
        {inspection.failedCount > 0 ? (
          <span className="ml-2 text-xs text-overdue">{inspection.failedCount} flagged</span>
        ) : null}
      </TableCell>
      <TableCell>
        {complete ? <Pill tone="paid">Completed</Pill> : <Pill tone="due">In progress</Pill>}
      </TableCell>
    </TableRow>
  );
}

/**
 * Starting an inspection.
 *
 * Property first, then unit, because a unit list is only meaningful once a
 * property is chosen. The checklist is not shown here — it is copied onto the
 * record from the catalogue and filled in on the next screen, one item at a
 * time, which is how it actually gets done on a phone.
 */
function StartInspectionDialog() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState("move_in");
  const [propertyId, setPropertyId] = useState("");
  const [unitId, setUnitId] = useState("");
  const [tenancyId, setTenancyId] = useState("");
  const { data: tenancyData } = useTenancies();
  const needsTenancy = kind === "move_in" || kind === "move_out";
  const tenancyOptions = (tenancyData?.tenancies ?? []).filter((row) =>
    kind === "move_in"
      ? row.status !== "ended" && row.status !== "cancelled"
      : row.status !== "cancelled",
  );
  const chosenTenancy = tenancyOptions.find((row) => row.id === tenancyId);

  const { data: catalogue } = useInspectionCatalogue();
  const { data: propertyData } = useProperties();
  const { data: propertyDetail } = useProperty(propertyId || undefined);
  const startInspection = useStartInspection();

  const properties = propertyData?.properties ?? [];
  const units = propertyDetail?.units ?? [];
  const kinds = catalogue?.checklists ?? [];
  const chosen = kinds.find((entry) => entry.kind === kind);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          Start an inspection
        </Button>
      </DialogTrigger>

      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Start an inspection</DialogTitle>
          <DialogDescription>
            The checklist is copied onto this record now, so what you completed stays what you were
            asked, even if the standard list changes later.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="inspection-kind">Kind</Label>
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger id="inspection-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kinds.map((entry) => (
                  <SelectItem key={entry.kind} value={entry.kind}>
                    {entry.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {chosen ? (
              <p className="text-xs text-muted-foreground">
                {chosen.items.length} items, including {chosen.items[0]?.label.toLowerCase()}.
              </p>
            ) : null}
          </div>

          {needsTenancy ? (
            <div className="space-y-1.5">
              <Label htmlFor="inspection-tenancy">Tenancy</Label>
              <Select value={tenancyId} onValueChange={setTenancyId}>
                <SelectTrigger id="inspection-tenancy">
                  <SelectValue placeholder="Choose the tenant" />
                </SelectTrigger>
                <SelectContent>
                  {tenancyOptions.map((row) => (
                    <SelectItem key={row.id} value={row.id}>
                      {row.tenantName} · {row.propertyName} {row.unitLabel}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                The tenant&apos;s condition form and photos are required. The deadline is set from
                the tenancy dates and your jurisdiction&apos;s rules.
              </p>
            </div>
          ) : null}

          {needsTenancy ? null : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="inspection-property">Property</Label>
                <Select
                  value={propertyId}
                  onValueChange={(value) => {
                    setPropertyId(value);
                    setUnitId("");
                  }}
                >
                  <SelectTrigger id="inspection-property">
                    <SelectValue placeholder="Choose a property" />
                  </SelectTrigger>
                  <SelectContent>
                    {properties.map((property) => (
                      <SelectItem key={property.id} value={property.id}>
                        {property.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="inspection-unit">Unit</Label>
                <Select value={unitId} onValueChange={setUnitId} disabled={!propertyId}>
                  <SelectTrigger id="inspection-unit">
                    <SelectValue
                      placeholder={propertyId ? "Whole property" : "Choose a property first"}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {units.map((unit) => (
                      <SelectItem key={unit.id} value={unit.id}>
                        {unit.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Leave empty for a whole-property inspection.
                </p>
              </div>
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            disabled={(needsTenancy ? !chosenTenancy : !propertyId) || startInspection.isPending}
            onClick={() =>
              startInspection.mutate(
                needsTenancy && chosenTenancy
                  ? {
                      kind,
                      propertyId: chosenTenancy.propertyId,
                      unitId: chosenTenancy.unitId,
                      tenancyId: chosenTenancy.id,
                    }
                  : {
                      kind,
                      propertyId,
                      ...(unitId ? { unitId } : {}),
                    },
                {
                  onSuccess: (result) => {
                    setOpen(false);
                    void navigate({
                      to: "/app/inspections/$inspectionId",
                      params: { inspectionId: result.id },
                    });
                  },
                  onError: (mutationError) => toast.error(mutationError.message),
                },
              )
            }
          >
            {startInspection.isPending ? "Starting…" : "Start"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
