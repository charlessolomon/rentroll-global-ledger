import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
  Camera, CheckCircle2, ClipboardCheck, Hammer, MapPin, Phone, TriangleAlert,
} from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import { Button } from "@/components/ui/button";
import { getJurisdiction, listProperties, listUnits, listVendors, listWorkOrders } from "@/data";
import { formatDate } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";
import type { WorkOrder } from "@/types";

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
        content: "Jobs on your buildings with urgency, entry notice rules and photo proof of the work done.",
      },
    ],
  }),
  component: FieldPortal,
});

const URGENCY: Record<WorkOrder["urgency"], { label: string; tone: "muted" | "info" | "due" | "overdue" }> = {
  low: { label: "Low", tone: "muted" },
  normal: { label: "Normal", tone: "info" },
  high: { label: "High", tone: "due" },
  emergency: { label: "Emergency", tone: "overdue" },
};

const STATUS: Record<WorkOrder["status"], { label: string; tone: "muted" | "info" | "due" | "paid" }> = {
  open: { label: "Open", tone: "due" },
  assigned: { label: "Assigned", tone: "info" },
  in_progress: { label: "In progress", tone: "info" },
  closed: { label: "Closed", tone: "paid" },
};

function FieldPortal() {
  const { session } = useSession();
  const orders = listWorkOrders(session);
  const properties = listProperties(session);
  const units = listUnits(session);
  const vendors = listVendors(session);
  const [filter, setFilter] = useState<"today" | "all">("all");

  const open = orders.filter((o) => o.status !== "closed");
  const urgent = orders.filter((o) => o.urgency === "high" || o.urgency === "emergency");
  const shown = filter === "today" ? urgent : orders;

  return (
    <AppShell
      title="My jobs"
      subtitle="Work on the buildings you look after. Money is never shown on this screen."
      actions={
        <>
          <Button size="sm" variant={filter === "all" ? "default" : "outline"} onClick={() => setFilter("all")}>
            All jobs
          </Button>
          <Button size="sm" variant={filter === "today" ? "default" : "outline"} onClick={() => setFilter("today")}>
            Urgent first
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Jobs still open" footnote="Not yet closed">
          {open.length}
        </StatTile>
        <StatTile label="Urgent" footnote="High or emergency">
          {urgent.length}
        </StatTile>
        <StatTile label="Buildings in your care" footnote={`${units.length} units`}>
          {properties.length}
        </StatTile>
      </div>

      <div className="mt-6">
        <SectionHeading
          title={filter === "today" ? "Urgent jobs" : "All jobs"}
          description="Tap a job to record what you did and add photo proof"
        />
        {shown.length === 0 ? (
          <EmptyState
            icon={<Hammer className="h-6 w-6" />}
            title="Nothing to do right now"
            body="New work orders raised on your buildings will land here."
          />
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {shown.map((order) => {
              const property = properties.find((p) => p.id === order.propertyId);
              const unit = units.find((u) => u.id === order.unitId);
              const vendor = vendors.find((v) => v.id === order.vendorId);
              const jurisdiction = property ? getJurisdiction(property.jurisdictionCode) : undefined;
              return (
                <li key={order.id} className="overflow-hidden rounded-xl border border-border bg-card shadow-plate">
                  {order.photos[0] ? (
                    <img
                      src={order.photos[0]}
                      alt={`${order.title} reported photo`}
                      loading="lazy"
                      className="h-32 w-full object-cover"
                    />
                  ) : null}
                  <div className="p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-display text-sm font-semibold">{order.title}</h3>
                      <Pill tone={URGENCY[order.urgency].tone}>{URGENCY[order.urgency].label}</Pill>
                      <Pill tone={STATUS[order.status].tone}>{STATUS[order.status].label}</Pill>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{order.description}</p>
                    <div className="mt-3 space-y-1.5 text-xs text-muted-foreground">
                      <div className="flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5" />
                        {property?.name ?? "Property"} · {unit?.label ?? "Common area"}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <ClipboardCheck className="h-3.5 w-3.5" />
                        Reported {formatDate(order.reportedOn, jurisdiction?.dateFormat)} · {order.category}
                      </div>
                      {vendor ? (
                        <div className="flex items-center gap-1.5">
                          <Phone className="h-3.5 w-3.5" />
                          {vendor.name}, {vendor.trade} · {vendor.phone}
                        </div>
                      ) : null}
                      <div className="flex items-start gap-1.5">
                        <TriangleAlert className="mt-0.5 h-3.5 w-3.5" />
                        Give the tenant notice before entry, as required in {jurisdiction?.label ?? "this area"}.
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="outline">
                        <Camera className="mr-1.5 h-4 w-4" /> Add photo
                      </Button>
                      <Button size="sm" disabled={order.status === "closed"}>
                        <CheckCircle2 className="mr-1.5 h-4 w-4" /> Mark done
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="mt-6 rounded-xl border border-border bg-card p-5 shadow-plate">
        <h3 className="flex items-center gap-2 font-display text-sm font-semibold">
          <ClipboardCheck className="h-4 w-4" /> Inspections
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Record a move in, move out or routine inspection with photos of every room. Inspection notes feed the deposit
          decision at the end of a tenancy.
        </p>
        <Button size="sm" variant="outline" className="mt-3">
          Start an inspection
        </Button>
      </div>
    </AppShell>
  );
}
