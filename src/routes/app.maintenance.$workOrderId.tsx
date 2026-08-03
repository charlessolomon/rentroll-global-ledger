import { Link, createFileRoute } from "@tanstack/react-router";
import { ArrowLeft, CheckCircle2, CircleSlash, Phone, Siren, UserRound, Wrench } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading } from "@/components/kit/Layout";
import { MoneyText } from "@/components/kit/Money";
import { Pill } from "@/components/kit/Pill";
import { PhotoGallery } from "@/components/kit/PhotoGallery";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { getJurisdiction, listParties, listProperties, listUnits, listVendors, listWorkOrders } from "@/data";
import { formatDate } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";
import { WO_STATUS, WO_URGENCY } from "./app.maintenance.index";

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
  const { session } = useSession();
  const workOrder = listWorkOrders(session).find((w) => w.id === workOrderId);

  if (!workOrder) {
    return (
      <AppShell title="Work order" subtitle="Not available">
        <EmptyState
          icon={<CircleSlash className="h-6 w-6" />}
          title="This work order is not in your scope"
          body="It may belong to another organisation or a building you cannot see."
          action={
            <Button asChild variant="outline">
              <Link to="/app/maintenance">Back to maintenance</Link>
            </Button>
          }
        />
      </AppShell>
    );
  }

  const property = listProperties(session).find((p) => p.id === workOrder.propertyId);
  const unit = listUnits(session).find((u) => u.id === workOrder.unitId);
  const vendor = listVendors(session).find((v) => v.id === workOrder.vendorId);
  const reporter = listParties(session).find((p) => p.id === workOrder.reportedByPartyId);
  const jurisdiction = property ? getJurisdiction(property.jurisdictionCode) : undefined;

  return (
    <AppShell
      title={workOrder.title}
      subtitle={`${property?.name ?? "Property"} · ${unit?.label ?? "Whole building"} · ${workOrder.category}`}
      actions={
        <>
          <Button asChild variant="ghost" size="sm">
            <Link to="/app/maintenance">
              <ArrowLeft className="mr-1.5 h-4 w-4" /> All work orders
            </Link>
          </Button>
          <Button size="sm" variant="outline">
            Assign a vendor
          </Button>
          <Button size="sm">
            <CheckCircle2 className="mr-1.5 h-4 w-4" /> Close the job
          </Button>
        </>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-6">
          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone={WO_URGENCY[workOrder.urgency].tone}>
                {workOrder.urgency === "emergency" ? <Siren className="h-3 w-3" /> : null}
                {WO_URGENCY[workOrder.urgency].label}
              </Pill>
              <Pill tone={WO_STATUS[workOrder.status].tone}>{WO_STATUS[workOrder.status].label}</Pill>
              <span className="text-xs text-muted-foreground">
                Reported{" "}
                {property ? formatDate(workOrder.reportedOn, property.jurisdictionCode) : workOrder.reportedOn}
                {reporter ? ` by ${reporter.name}` : ""}
              </span>
            </div>
            <p className="mt-3 text-sm leading-relaxed">{workOrder.description}</p>
          </div>

          {workOrder.photos.length > 0 ? (
            <div>
              <SectionHeading title="Photographs" description="Sent with the report, kept with the job for the record" />
              <div className="mt-3">
                <PhotoGallery photos={workOrder.photos} alt={workOrder.title} />
              </div>
            </div>
          ) : null}

          <div>
            <SectionHeading title="Progress" description="Every step is written to the audit trail" />
            <ul className="mt-3 space-y-2">
              <Step done title="Reported" detail={reporter ? `${reporter.name} raised the job` : "Raised by the team"} />
              <Step
                done={Boolean(vendor)}
                title="Vendor assigned"
                detail={vendor ? `${vendor.name}, ${vendor.trade}` : "Nobody assigned yet"}
              />
              <Step
                done={workOrder.status === "in_progress" || workOrder.status === "closed"}
                title="Work under way"
                detail="The vendor has been on site"
              />
              <Step
                done={workOrder.status === "closed"}
                title="Closed and costed"
                detail={workOrder.cost ? "Cost recorded against the building" : "No cost recorded yet"}
              />
            </ul>
          </div>
        </div>

        <aside className="space-y-4">
          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="font-display text-sm font-semibold">Cost</h3>
            <div className="mt-2 text-2xl">
              {workOrder.cost ? <MoneyText value={workOrder.cost} /> : <span className="text-muted-foreground">Not costed</span>}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Recorded in the currency the vendor was paid in, then billed to the owner statement.
            </p>
          </div>

          {vendor ? (
            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h3 className="font-display text-sm font-semibold">Vendor</h3>
              <div className="mt-3 flex items-center gap-3">
                <Avatar className="h-10 w-10">
                  <AvatarImage src={vendor.avatarUrl} alt={vendor.name} />
                  <AvatarFallback>{vendor.name.slice(0, 2)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{vendor.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {vendor.trade} · {vendor.jobsCompleted} jobs
                  </div>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-1.5 text-sm text-muted-foreground">
                <Phone className="h-3.5 w-3.5" /> {vendor.phone}
              </div>
              {vendor.rate ? (
                <div className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                  <Wrench className="h-3.5 w-3.5" /> <MoneyText value={vendor.rate} /> call out
                </div>
              ) : null}
            </div>
          ) : (
            <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
              <h3 className="font-display text-sm font-semibold">Vendor</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                No trade assigned. Pick someone from the vendor list to get this moving.
              </p>
              <Button size="sm" variant="outline" className="mt-3 w-full">
                <UserRound className="mr-1.5 h-4 w-4" /> Choose a vendor
              </Button>
            </div>
          )}

          <div className="rounded-xl border border-border bg-card p-5 shadow-plate">
            <h3 className="font-display text-sm font-semibold">Local rules</h3>
            <dl className="mt-3 space-y-2.5 text-sm">
              <Row label="Jurisdiction" value={jurisdiction?.label ?? "Unknown"} />
              <Row label="Building" value={property?.name ?? "Unknown"} />
              <Row label="Unit" value={unit?.label ?? "Whole building"} />
              <Row
                label="Entry notice"
                value={
                  property?.jurisdictionCode.startsWith("US")
                    ? "Reasonable written notice before entry, except in an emergency"
                    : "Give the tenant notice before entry, except in an emergency"
                }
              />
            </dl>
            {workOrder.urgency === "emergency" ? (
              <p className="mt-3 rounded-md bg-overdue-soft px-3 py-2 text-xs text-overdue">
                An emergency repair needs attention today. Entry without notice is allowed to stop damage or danger.
              </p>
            ) : null}
          </div>
        </aside>
      </div>
    </AppShell>
  );
}

function Step({ done, title, detail }: { done: boolean; title: string; detail: string }) {
  return (
    <li className="flex items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-plate">
      <span
        className={
          done
            ? "mt-0.5 rounded-full bg-paid-soft p-1.5 text-paid"
            : "mt-0.5 rounded-full bg-muted p-1.5 text-muted-foreground"
        }
      >
        <CheckCircle2 className="h-4 w-4" />
      </span>
      <div className="min-w-0">
        <div className="text-sm font-medium">{title}</div>
        <p className="text-xs text-muted-foreground">{detail}</p>
      </div>
      <Pill tone={done ? "paid" : "muted"} className="ml-auto shrink-0">
        {done ? "Done" : "Pending"}
      </Pill>
    </li>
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
