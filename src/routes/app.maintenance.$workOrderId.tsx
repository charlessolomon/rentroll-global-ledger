import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, CheckCircle2, Loader2, Phone, Siren, UserRound, Wrench } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { SectionHeading } from "@/components/kit/Layout";
import { MoneyText } from "@/components/kit/Money";
import { Pill } from "@/components/kit/Pill";
import { PhotoGallery } from "@/components/kit/PhotoGallery";
import { PhotoCapture } from "@/components/kit/PhotoCapture";
import { QueryState } from "@/components/kit/QueryState";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useAssignVendor,
  useJurisdiction,
  useMaintenanceTriage,
  useNotifications,
  useSignedMedia,
  useVendors,
  useWorkOrder,
  useWorkOrderStatus,
} from "@/lib/queries";
import { AiDraft } from "@/components/ai/AiDraft";
import { CostPanel } from "@/components/operations/CostPanel";
import { ExpenseDialog } from "@/components/accounting/ExpenseDialog";
import { RecordThreads } from "@/components/messages/RecordThreads";
import { TenantCommunications } from "@/components/operations/TenantCommunications";
import { CompletionDate } from "@/components/operations/CompletionDate";
import { formatDateTime } from "@/lib/portfolio";
import { toMoney } from "@/lib/money";
import { useCan, useSession } from "@/lib/session-context";
import { INTAKE_LABEL, WO_STATUS, WO_URGENCY } from "./app.maintenance.index";

export const Route = createFileRoute("/app/maintenance/$workOrderId")({
  head: () => ({
    meta: [
      { title: "Work order | Rentroll" },
      {
        name: "description",
        content:
          "One repair in full: what was reported, the photographs, the vendor assigned, the cost recorded and the local rules on repair time.",
      },
      { property: "og:title", content: "Work order | Rentroll" },
      {
        property: "og:description",
        content: "Report, photographs, vendor, cost and local repair rules for a single job.",
      },
    ],
  }),
  component: WorkOrderDetail,
});

function WorkOrderDetail() {
  const { workOrderId } = Route.useParams();
  const canClose = useCan("workorder.close");
  const { membership } = useSession();
  const isStaff = membership?.userClass === "INTERNAL";
  const canUseAi = useCan("ai.use");
  const triage = useMaintenanceTriage();

  const { data, isLoading, error, refetch } = useWorkOrder(workOrderId);
  const workOrder = data?.workOrder;
  const events = data?.events ?? [];

  const { jurisdiction } = useJurisdiction(workOrder?.jurisdictionCode);
  const { resolve } = useSignedMedia(workOrder?.photos ?? []);

  const [closing, setClosing] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [recordingExpense, setRecordingExpense] = useState(false);

  const photos = (workOrder?.photos ?? [])
    .map((path) => resolve(path))
    .filter((url): url is string => url !== null);

  const urgency = workOrder
    ? (WO_URGENCY[workOrder.urgency] ?? { label: workOrder.urgency, tone: "muted" as const })
    : null;
  const status = workOrder
    ? (WO_STATUS[workOrder.status] ?? { label: workOrder.status, tone: "muted" as const })
    : null;

  return (
    <AppShell
      title={workOrder?.title ?? "Work order"}
      subtitle={
        workOrder
          ? `${workOrder.propertyName} · ${workOrder.unitLabel ?? "Whole building"}${
              workOrder.category ? ` · ${workOrder.category}` : ""
            }`
          : undefined
      }
      actions={
        <>
          <Button asChild variant="ghost" size="sm">
            <Link to="/app/maintenance">
              <ArrowLeft className="mr-1.5 h-4 w-4" /> All work orders
            </Link>
          </Button>
          {workOrder && canClose && workOrder.status !== "closed" ? (
            <>
              <Button size="sm" variant="outline" onClick={() => setAssigning(true)}>
                {workOrder.vendor ? "Change vendor" : "Assign a vendor"}
              </Button>
              <Button size="sm" onClick={() => setClosing(true)}>
                <CheckCircle2 className="mr-1.5 h-4 w-4" /> Close the job
              </Button>
            </>
          ) : null}
        </>
      }
    >
      <QueryState
        isLoading={isLoading}
        error={error}
        onRetry={() => void refetch()}
        skeleton={<Skeleton className="h-96 w-full rounded-xl" />}
      >
        {workOrder ? (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="space-y-6">
              <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <div className="flex flex-wrap items-center gap-2">
                  {urgency ? (
                    <Pill tone={urgency.tone}>
                      {workOrder.urgency === "emergency" ? <Siren className="h-3 w-3" /> : null}
                      {urgency.label}
                    </Pill>
                  ) : null}
                  {status ? <Pill tone={status.tone}>{status.label}</Pill> : null}
                  <span className="font-mono text-xs text-muted-foreground">
                    {workOrder.reference}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    Reported {formatDateTime(workOrder.reportedOn, jurisdiction?.dateFormat)}
                    {workOrder.reportedByName ? ` by ${workOrder.reportedByName}` : ""}
                    {` via ${INTAKE_LABEL[workOrder.intakeChannel] ?? "staff"}`}
                  </span>
                </div>
                <CompletionDate
                  workOrderId={workOrderId}
                  status={workOrder.status}
                  completedOn={workOrder.completedOn}
                  reportedOn={workOrder.reportedOn}
                  canEdit={canClose}
                  dateFormat={jurisdiction?.dateFormat}
                />
                <p className="mt-3 text-sm leading-relaxed">{workOrder.description}</p>
                {workOrder.closeNote ? (
                  <p className="mt-3 rounded-md bg-paid-soft px-3 py-2 text-sm text-paid">
                    <span className="font-medium">Closed:</span> {workOrder.closeNote}
                  </p>
                ) : null}
              </div>

              {/* TRIAGE. Suggests a category, urgency, trade and a fault
                  description a vendor can act on. It writes nothing to the job
                  — every field lands in an editable control the agent overrules
                  if it is wrong, because a model re-grading a job to emergency
                  and dispatching a vendor would be a model spending money. */}
              {canUseAi ? (
                <AiDraft
                  title="Triage this job"
                  description="Reads the report and the photographs, and suggests where to send it."
                  generateLabel="Suggest a triage"
                  output={triage.data?.output}
                  isPending={triage.isPending}
                  error={triage.error}
                  onGenerate={() => triage.mutate({ workOrderId })}
                  rows={5}
                  meta={
                    triage.data ? (
                      <dl className="flex flex-wrap gap-4 text-sm">
                        <div>
                          <dt className="text-xs text-muted-foreground">Category</dt>
                          <dd className="font-medium">{triage.data.category}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Urgency</dt>
                          <dd>
                            <Pill tone={WO_URGENCY[triage.data.urgency]?.tone ?? "muted"}>
                              {WO_URGENCY[triage.data.urgency]?.label ?? triage.data.urgency}
                            </Pill>
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Trade needed</dt>
                          <dd className="font-medium">{triage.data.trade}</dd>
                        </div>
                      </dl>
                    ) : null
                  }
                />
              ) : null}

              {photos.length > 0 ? (
                <div>
                  <SectionHeading
                    title="Photographs"
                    description="Sent with the report and at close-out, kept with the job for the record"
                  />
                  <div className="mt-3">
                    <PhotoGallery photos={photos} alt={workOrder.title} />
                  </div>
                </div>
              ) : null}

              <div>
                <SectionHeading
                  title="Progress"
                  description="Every step is written to the audit trail"
                />
                {events.length === 0 ? (
                  <p className="mt-3 text-sm text-muted-foreground">
                    Nothing has happened since the job was raised.
                  </p>
                ) : (
                  <ol className="mt-3 space-y-2">
                    {events.map((event) => (
                      <li
                        key={event.id}
                        className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-plate"
                      >
                        <span className="mt-0.5 rounded-full bg-paid-soft p-1.5 text-paid">
                          <CheckCircle2 className="h-4 w-4" aria-hidden />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium">
                            {WO_STATUS[event.toStatus]?.label ?? event.toStatus}
                            {event.fromStatus ? (
                              <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                                from {WO_STATUS[event.fromStatus]?.label ?? event.fromStatus}
                              </span>
                            ) : null}
                          </div>
                          {event.note ? (
                            <p className="text-xs text-muted-foreground">{event.note}</p>
                          ) : null}
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {formatDateTime(event.occurredAt, jurisdiction?.dateFormat)}
                            {event.actorName ? ` · ${event.actorName}` : ""}
                            {event.photos.length > 0
                              ? ` · ${event.photos.length} photograph${event.photos.length === 1 ? "" : "s"}`
                              : ""}
                          </p>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </div>

            <aside className="space-y-4">
              <RecordThreads
                kind="work_order"
                subjectId={workOrderId}
                defaultSubject={workOrder.title}
                description="The vendor and whoever reported it are added for you."
              />

              {isStaff ? (
                <TenantCommunications
                  workOrderId={workOrderId}
                  communications={data?.communications ?? []}
                  canLog={canClose}
                />
              ) : null}

              <CostPanel
                workOrderId={workOrderId}
                cost={workOrder.cost}
                fallbackCurrency={jurisdiction?.currency ?? "NGN"}
                expenseCount={workOrder.expenseCount}
                onAddExpense={() => setRecordingExpense(true)}
              />

              <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <h3 className="font-display text-sm font-semibold">Vendor</h3>
                {workOrder.vendor ? (
                  <>
                    <div className="mt-3 flex items-center gap-3">
                      <Avatar className="h-10 w-10">
                        {workOrder.vendor.avatarUrl ? (
                          <AvatarImage
                            src={workOrder.vendor.avatarUrl}
                            alt={workOrder.vendor.name}
                          />
                        ) : null}
                        <AvatarFallback>{workOrder.vendor.name.slice(0, 2)}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium">{workOrder.vendor.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {workOrder.vendor.trade}
                        </div>
                      </div>
                    </div>
                    {workOrder.vendor.phone ? (
                      <a
                        href={`tel:${workOrder.vendor.phone}`}
                        className="focus-ringed mt-3 flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
                      >
                        <Phone className="h-3.5 w-3.5" /> {workOrder.vendor.phone}
                      </a>
                    ) : null}
                    {workOrder.vendor.rate ? (
                      <div className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                        <Wrench className="h-3.5 w-3.5" />
                        <MoneyText value={toMoney(workOrder.vendor.rate)} />
                        <span>{workOrder.vendor.rateUnit ?? "call out"}</span>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <p className="mt-1 text-xs text-muted-foreground">
                      No trade assigned. Pick someone from the vendor list to get this moving.
                    </p>
                    {canClose ? (
                      <Button
                        size="sm"
                        variant="outline"
                        className="mt-3 w-full"
                        onClick={() => setAssigning(true)}
                      >
                        <UserRound className="mr-1.5 h-4 w-4" /> Choose a vendor
                      </Button>
                    ) : null}
                  </>
                )}
              </div>

              <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
                <h3 className="font-display text-sm font-semibold">Local rules</h3>
                <dl className="mt-3 space-y-2.5 text-sm">
                  <Row
                    label="Jurisdiction"
                    value={jurisdiction?.label ?? workOrder.jurisdictionCode}
                  />
                  <Row label="Building" value={workOrder.propertyName} />
                  <Row label="Unit" value={workOrder.unitLabel ?? "Whole building"} />
                  <Row
                    label="Entry notice"
                    value={
                      jurisdiction?.country === "US"
                        ? "Reasonable written notice before entry, except in an emergency"
                        : "Give the tenant notice before entry, except in an emergency"
                    }
                  />
                </dl>
                {workOrder.urgency === "emergency" ? (
                  <p className="mt-3 rounded-md bg-overdue-soft px-3 py-2 text-xs text-overdue">
                    An emergency repair needs attention today. Entry without notice is allowed to
                    stop damage or danger.
                  </p>
                ) : null}
              </div>
            </aside>
          </div>
        ) : null}
      </QueryState>

      {workOrder ? (
        <>
          <CloseOutDialog
            open={closing}
            onOpenChange={setClosing}
            workOrderId={workOrder.id}
            currency={workOrder.cost?.currency ?? jurisdiction?.currency ?? "NGN"}
          />
          <AssignVendorDialog
            open={assigning}
            onOpenChange={setAssigning}
            workOrderId={workOrder.id}
            currentVendorId={workOrder.vendor?.id ?? null}
          />
          {/* Raised from the job, so the expense carries the work order and the
              two figures stay in step by construction. */}
          <ExpenseDialog
            open={recordingExpense}
            onOpenChange={setRecordingExpense}
            defaultPropertyId={workOrder.propertyId}
            workOrderId={workOrder.id}
          />
        </>
      ) : null}
    </AppShell>
  );
}

/**
 * Closing a job.
 *
 * The photograph requirement is enforced by the server, not merely encouraged
 * here — the button stays disabled without one so the refusal never has to be
 * explained after the fact.
 */
function CloseOutDialog({
  open,
  onOpenChange,
  workOrderId,
  currency,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workOrderId: string;
  currency: "NGN" | "USD";
}) {
  const [note, setNote] = useState("");
  const [photos, setPhotos] = useState<string[]>([]);
  const [cost, setCost] = useState("");
  const [completedOn, setCompletedOn] = useState(() => localToday());

  const mutation = useWorkOrderStatus();

  function submit() {
    mutation.mutate(
      {
        workOrderId,
        status: "closed",
        photos,
        completedOn,
        // Spread rather than `note: undefined`. Under exactOptionalPropertyTypes
        // an explicitly-undefined property is not the same as an absent one.
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(cost.trim() ? { cost: { amount: cost.trim(), currency } } : {}),
      },
      {
        onSuccess: () => {
          onOpenChange(false);
          setNote("");
          setPhotos([]);
          setCost("");
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Close this job</DialogTitle>
          <DialogDescription>
            A photograph of the completed work is required. It is the evidence the job was done, and
            it protects you if the tenant disputes it later.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Photographs of the completed work</Label>
            <PhotoCapture
              kind="work-order"
              value={photos}
              onChange={setPhotos}
              label="Take a photograph"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="close-completed">Work completed on</Label>
            <input
              id="close-completed"
              type="date"
              required
              max={localToday()}
              value={completedOn}
              onChange={(event) => setCompletedOn(event.target.value)}
              className="tabular flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="close-note">What was done</Label>
            <Textarea
              id="close-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Replaced the pressure valve and tested the pump."
              rows={3}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="close-cost">Cost ({currency}), if known</Label>
            <input
              id="close-cost"
              inputMode="decimal"
              value={cost}
              onChange={(event) => setCost(event.target.value.replace(/[^\d.]/g, ""))}
              placeholder="0.00"
              className="tabular flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            />
          </div>

          {mutation.error ? (
            <p role="alert" className="text-sm text-overdue">
              {mutation.error.message}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={photos.length === 0 || mutation.isPending}>
            {mutation.isPending ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Closing…
              </>
            ) : (
              "Close the job"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AssignVendorDialog({
  open,
  onOpenChange,
  workOrderId,
  currentVendorId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workOrderId: string;
  currentVendorId: string | null;
}) {
  const { data } = useVendors();
  const vendors = data?.vendors ?? [];
  const [vendorId, setVendorId] = useState(currentVendorId ?? "");
  const mutation = useAssignVendor();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Assign a vendor</DialogTitle>
          <DialogDescription>
            Assigning a trade to an open job moves it to assigned and records the change.
          </DialogDescription>
        </DialogHeader>

        <Select value={vendorId} onValueChange={setVendorId}>
          <SelectTrigger aria-label="Vendor">
            <SelectValue placeholder="Choose a vendor" />
          </SelectTrigger>
          <SelectContent>
            {vendors.map((vendor) => (
              <SelectItem key={vendor.id} value={vendor.id}>
                {vendor.name} — {vendor.trade}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {mutation.error ? (
          <p role="alert" className="text-sm text-overdue">
            {mutation.error.message}
          </p>
        ) : null}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() =>
              mutation.mutate(
                { workOrderId, vendorId: vendorId || null },
                { onSuccess: () => onOpenChange(false) },
              )
            }
            disabled={!vendorId || mutation.isPending}
          >
            {mutation.isPending ? (
              <>
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> Assigning…
              </>
            ) : (
              "Assign"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

function localToday(): string {
  const now = new Date();
  now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  return now.toISOString().slice(0, 10);
}
