import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Hammer,
  Loader2,
  MapPin,
  Phone,
  TriangleAlert,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { PhotoCapture } from "@/components/kit/PhotoCapture";
import { QueryState, CardGridSkeleton } from "@/components/kit/QueryState";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useFieldProperties,
  useJurisdictions,
  useWorkOrders,
  useWorkOrderStatus,
  type WorkOrderStatus,
} from "@/lib/queries";
import { formatDateTime } from "@/lib/portfolio";

export const Route = createFileRoute("/app/field")({
  head: () => ({
    meta: [
      { title: "My jobs | Rentroll" },
      {
        name: "description",
        content:
          "The field view: work orders assigned to your buildings, urgency, entry rules and photo proof. No money, ever.",
      },
      { property: "og:title", content: "My jobs | Rentroll" },
      {
        property: "og:description",
        content:
          "Jobs on your buildings with urgency, entry notice rules and photo proof of the work done.",
      },
    ],
  }),
  component: FieldPortal,
});

const URGENCY: Record<string, { label: string; tone: "muted" | "info" | "due" | "overdue" }> = {
  low: { label: "Low", tone: "muted" },
  normal: { label: "Normal", tone: "info" },
  high: { label: "High", tone: "due" },
  emergency: { label: "Emergency", tone: "overdue" },
};

const STATUS: Record<string, { label: string; tone: "muted" | "info" | "due" | "paid" }> = {
  open: { label: "Open", tone: "due" },
  assigned: { label: "Assigned", tone: "info" },
  in_progress: { label: "In progress", tone: "info" },
  on_hold: { label: "On hold", tone: "muted" },
  closed: { label: "Closed", tone: "paid" },
  cancelled: { label: "Cancelled", tone: "muted" },
};

interface FieldJob {
  id: string;
  title: string;
  description: string;
  category: string | null;
  urgency: string;
  status: WorkOrderStatus;
  reportedOn: string;
  propertyName: string;
  unitLabel: string | null;
  vendorName: string | null;
  vendorTrade: string | null;
}

/**
 * THE FIELD INTERFACE. Mobile-first, single column, 44px targets, no money.
 *
 * A caretaker's phone is the only device this screen is designed for, and the
 * only thing it must do well is: what is on today, open it, photograph it,
 * close it. There is no money anywhere on this screen — not a cost, not a rent,
 * not a balance — because the Field role holds no money permission and showing
 * a figure they cannot act on is noise at best.
 */
function FieldPortal() {
  const [filter, setFilter] = useState<"urgent" | "all">("all");
  const [closing, setClosing] = useState<FieldJob | null>(null);

  const { data, isLoading, error, refetch } = useWorkOrders();
  const { data: propertyData } = useFieldProperties();
  const { data: reference } = useJurisdictions();

  const orders = (data?.workOrders ?? []) as unknown as FieldJob[];
  const properties = propertyData?.properties ?? [];

  const open = orders.filter((order) => order.status !== "closed" && order.status !== "cancelled");
  const urgent = open.filter((order) => order.urgency === "high" || order.urgency === "emergency");
  const shown = filter === "urgent" ? urgent : orders;

  // One jurisdiction label per property, so an entry-notice line can be shown
  // without a lookup per card.
  const jurisdictionByProperty = new Map(
    properties.map((property) => [
      property.name,
      (reference?.jurisdictions ?? []).find((j) => j.code === property.jurisdictionCode),
    ]),
  );

  const unitCount = properties.reduce((total, property) => total + property.unitCount, 0);

  return (
    <AppShell
      title="My jobs"
      subtitle="Work on the buildings you look after. Money is never shown on this screen."
      actions={
        <>
          <Button
            size="sm"
            variant={filter === "all" ? "default" : "outline"}
            onClick={() => setFilter("all")}
            className="h-11"
          >
            All jobs
          </Button>
          <Button
            size="sm"
            variant={filter === "urgent" ? "default" : "outline"}
            onClick={() => setFilter("urgent")}
            className="h-11"
          >
            Urgent first
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Jobs still open" footnote="Not yet closed">
          <span className="tabular font-display font-semibold">{open.length}</span>
        </StatTile>
        <StatTile label="Urgent" footnote="High or emergency">
          <span className="tabular font-display font-semibold">{urgent.length}</span>
        </StatTile>
        <StatTile label="Buildings in your care" footnote={`${unitCount} units`}>
          <span className="tabular font-display font-semibold">{properties.length}</span>
        </StatTile>
      </div>

      <div className="mt-6">
        <SectionHeading
          title={filter === "urgent" ? "Urgent jobs" : "All jobs"}
          description="Open a job to record what you did and add photo proof"
        />
        <QueryState
          isLoading={isLoading}
          error={error}
          onRetry={() => void refetch()}
          skeleton={<CardGridSkeleton cards={4} />}
          isEmpty={shown.length === 0}
          empty={
            <EmptyState
              icon={<Hammer className="h-6 w-6" />}
              title="Nothing to do right now"
              body="New work orders raised on your buildings will land here."
            />
          }
        >
          <ul className="grid gap-3 md:grid-cols-2">
            {shown.map((order) => {
              const jurisdiction = jurisdictionByProperty.get(order.propertyName);
              const urgency = URGENCY[order.urgency] ?? {
                label: order.urgency,
                tone: "muted" as const,
              };
              const status = STATUS[order.status] ?? {
                label: order.status,
                tone: "muted" as const,
              };
              const done = order.status === "closed" || order.status === "cancelled";

              return (
                <li
                  key={order.id}
                  className="overflow-hidden rounded-xl border border-border bg-card shadow-plate"
                >
                  <div className="p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-sm font-semibold">{order.title}</h3>
                      <Pill tone={urgency.tone}>{urgency.label}</Pill>
                      <Pill tone={status.tone}>{status.label}</Pill>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{order.description}</p>

                    <div className="mt-3 space-y-1.5 text-xs text-muted-foreground">
                      <div className="flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5 shrink-0" />
                        {order.propertyName} · {order.unitLabel ?? "Common area"}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <ClipboardCheck className="h-3.5 w-3.5 shrink-0" />
                        Reported {formatDateTime(order.reportedOn, jurisdiction?.dateFormat)}
                        {order.category ? ` · ${order.category}` : ""}
                      </div>
                      {order.vendorName ? (
                        <div className="flex items-center gap-1.5">
                          <Phone className="h-3.5 w-3.5 shrink-0" />
                          {order.vendorName}
                          {order.vendorTrade ? `, ${order.vendorTrade}` : ""}
                        </div>
                      ) : null}
                      <div className="flex items-start gap-1.5">
                        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        {order.urgency === "emergency"
                          ? "Emergency — entry without notice is allowed to stop damage or danger."
                          : `Give the tenant notice before entry, as required in ${jurisdiction?.label ?? "this area"}.`}
                      </div>
                    </div>

                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button
                        className="h-11 flex-1"
                        onClick={() => setClosing(order)}
                        disabled={done}
                      >
                        <CheckCircle2 className="mr-1.5 h-4 w-4" />
                        {done ? "Closed" : "Photograph and close"}
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </QueryState>
      </div>

      <div className="mt-6 rounded-xl border border-border bg-card p-5 shadow-plate">
        <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
          <ClipboardCheck className="h-4 w-4" /> Inspections
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Record a move in, move out or routine inspection with photos of every room. Inspection
          notes feed the deposit decision at the end of a tenancy.
        </p>
        {/* Was disabled with no way forward. Inspections are now a real
            workflow, so this goes to it rather than sitting inert. */}
        <Button asChild size="sm" variant="outline" className="mt-3 h-11">
          <Link to="/app/inspections">Start an inspection</Link>
        </Button>
      </div>

      <CloseJobSheet job={closing} onClose={() => setClosing(null)} />
    </AppShell>
  );
}

/**
 * Closing a job from a phone.
 *
 * The photograph comes first in the layout because it is the required part —
 * the server refuses a close-out without one — and because it is what the
 * caretaker is standing there to do. The note is optional and second.
 */
function CloseJobSheet({ job, onClose }: { job: FieldJob | null; onClose: () => void }) {
  const [photos, setPhotos] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const mutation = useWorkOrderStatus();

  function reset() {
    setPhotos([]);
    setNote("");
    onClose();
  }

  return (
    <Dialog open={job !== null} onOpenChange={(open) => !open && reset()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{job?.title}</DialogTitle>
          <DialogDescription>
            Photograph the finished work. This is the proof the job was done and it protects you if
            it is questioned later.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <PhotoCapture
            kind="work-order"
            value={photos}
            onChange={setPhotos}
            label="Take a photograph"
          />

          <div className="space-y-2">
            <Label htmlFor="field-note">What did you do?</Label>
            <Textarea
              id="field-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              rows={3}
              placeholder="Replaced the tap washer and checked for leaks."
            />
          </div>

          {mutation.error ? (
            <p role="alert" className="text-sm text-overdue">
              {mutation.error.message}
            </p>
          ) : null}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={reset} className="h-11">
            Not yet
          </Button>
          <Button
            className="h-11"
            disabled={photos.length === 0 || mutation.isPending || !job}
            onClick={() =>
              job &&
              mutation.mutate(
                {
                  workOrderId: job.id,
                  status: "closed",
                  photos,
                  ...(note.trim() ? { note: note.trim() } : {}),
                },
                { onSuccess: reset },
              )
            }
          >
            {mutation.isPending ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Saving…
              </>
            ) : (
              <>
                <Camera className="mr-1.5 h-4 w-4" /> Close the job
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
