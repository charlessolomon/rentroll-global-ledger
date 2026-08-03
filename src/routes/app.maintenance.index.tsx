import { Link, createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Hammer, Search, Siren, Wrench } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading, StatTile } from "@/components/kit/Layout";
import { MoneyText } from "@/components/kit/Money";
import { Pill } from "@/components/kit/Pill";
import { Input } from "@/components/ui/input";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { listParties, listProperties, listUnits, listVendors, listWorkOrders } from "@/data";
import { formatDate } from "@/lib/portfolio";
import { useSession } from "@/lib/session-context";
import type { WorkOrder } from "@/types";

export const Route = createFileRoute("/app/maintenance/")({
  head: () => ({
    meta: [
      { title: "Maintenance | Rentroll" },
      {
        name: "description",
        content:
          "Work orders across Nigerian and American buildings, with urgency, assigned vendor, photographs and the cost recorded in the currency it was paid in.",
      },
      { property: "og:title", content: "Maintenance | Rentroll" },
      {
        property: "og:description",
        content: "Track repairs from report to close, with vendors, photographs and costs.",
      },
    ],
  }),
  component: MaintenanceIndex,
});

export const WO_STATUS: Record<
  WorkOrder["status"],
  { label: string; tone: "neutral" | "paid" | "due" | "overdue" | "info" | "muted" }
> = {
  open: { label: "Open", tone: "due" },
  assigned: { label: "Assigned", tone: "info" },
  in_progress: { label: "In progress", tone: "info" },
  closed: { label: "Closed", tone: "paid" },
};

export const WO_URGENCY: Record<
  WorkOrder["urgency"],
  { label: string; tone: "neutral" | "paid" | "due" | "overdue" | "info" | "muted" }
> = {
  low: { label: "Low", tone: "muted" },
  normal: { label: "Normal", tone: "neutral" },
  high: { label: "High", tone: "due" },
  emergency: { label: "Emergency", tone: "overdue" },
};

const STATUS_FILTERS = [
  { value: "all", label: "All work orders" },
  { value: "open", label: "Open" },
  { value: "assigned", label: "Assigned" },
  { value: "in_progress", label: "In progress" },
  { value: "closed", label: "Closed" },
];

function MaintenanceIndex() {
  const { session } = useSession();
  const workOrders = listWorkOrders(session);
  const properties = listProperties(session);
  const units = listUnits(session);
  const vendors = listVendors(session);
  const parties = listParties(session);

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return workOrders
      .filter((w) => (status === "all" ? true : w.status === status))
      .map((workOrder) => ({
        workOrder,
        property: properties.find((p) => p.id === workOrder.propertyId),
        unit: units.find((u) => u.id === workOrder.unitId),
        vendor: vendors.find((v) => v.id === workOrder.vendorId),
        reporter: parties.find((p) => p.id === workOrder.reportedByPartyId),
      }))
      .filter((row) =>
        needle
          ? [row.workOrder.title, row.workOrder.category, row.property?.name, row.unit?.label, row.vendor?.name]
              .filter(Boolean)
              .some((v) => v!.toLowerCase().includes(needle))
          : true,
      );
  }, [workOrders, properties, units, vendors, parties, query, status]);

  const openCount = workOrders.filter((w) => w.status !== "closed").length;
  const urgent = workOrders.filter((w) => w.urgency === "high" || w.urgency === "emergency").length;
  const unassigned = workOrders.filter((w) => !w.vendorId && w.status !== "closed").length;

  return (
    <AppShell
      title="Maintenance"
      subtitle="Repairs from the moment they are reported to the day they are signed off"
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Work orders open">{openCount}</StatTile>
        <StatTile label="Urgent" footnote="High urgency or emergency">
          {urgent}
        </StatTile>
        <StatTile label="Waiting on a vendor" footnote="Nobody assigned yet">
          {unassigned}
        </StatTile>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search job, building, unit or vendor"
            className="pl-9"
          />
        </div>
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_FILTERS.map((f) => (
              <SelectItem key={f.value} value={f.value}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {rows.length === 0 ? (
        <div className="mt-5 overflow-hidden rounded-xl border border-border bg-card shadow-plate">
          <EmptyState
            icon={<Hammer className="h-6 w-6" />}
            title="Nothing to repair right now"
            body="Work orders raised by a tenant or by your own team will appear here."
            className="border-0"
          />
        </div>
      ) : (
        <div className="mt-5 grid gap-3 lg:grid-cols-2">
          {rows.map(({ workOrder, property, unit, vendor, reporter }) => (
            <Link
              key={workOrder.id}
              to="/app/maintenance/$workOrderId"
              params={{ workOrderId: workOrder.id }}
              className="focus-ringed group flex gap-4 rounded-xl border border-border bg-card p-4 shadow-plate transition-colors hover:border-foreground/20"
            >
              {workOrder.photos[0] ? (
                <img
                  src={workOrder.photos[0]}
                  alt={`${workOrder.title} at ${property?.name ?? "the property"}`}
                  loading="lazy"
                  className="h-24 w-32 shrink-0 rounded-lg object-cover"
                />
              ) : (
                <div className="flex h-24 w-32 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Wrench className="h-5 w-5" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-sm font-semibold group-hover:underline">{workOrder.title}</h3>
                  <Pill tone={WO_URGENCY[workOrder.urgency].tone}>
                    {workOrder.urgency === "emergency" ? <Siren className="h-3 w-3" /> : null}
                    {WO_URGENCY[workOrder.urgency].label}
                  </Pill>
                  <Pill tone={WO_STATUS[workOrder.status].tone}>{WO_STATUS[workOrder.status].label}</Pill>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {property?.name ?? "Property"} · {unit?.label ?? "Whole building"} · {workOrder.category}
                </p>
                <p className="mt-1.5 line-clamp-2 text-sm text-muted-foreground">{workOrder.description}</p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    Reported {property ? formatDate(workOrder.reportedOn, property.jurisdictionCode) : workOrder.reportedOn}
                    {reporter ? ` by ${reporter.name}` : ""}
                  </span>
                  {workOrder.cost ? <MoneyText value={workOrder.cost} className="text-sm font-medium text-foreground" /> : null}
                </div>
                {vendor ? (
                  <div className="mt-2 flex items-center gap-2 text-xs">
                    <Avatar className="h-5 w-5">
                      <AvatarImage src={vendor.avatarUrl} alt={vendor.name} />
                      <AvatarFallback>{vendor.name.slice(0, 2)}</AvatarFallback>
                    </Avatar>
                    <span className="text-muted-foreground">{vendor.name}</span>
                  </div>
                ) : null}
              </div>
            </Link>
          ))}
        </div>
      )}

      <div className="mt-8">
        <SectionHeading title="Vendors" description="The trades your team calls, with their standard rate in local money" />
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {vendors.map((vendor) => (
            <div key={vendor.id} className="flex items-center gap-3 rounded-xl border border-border bg-card p-4 shadow-plate">
              <Avatar className="h-10 w-10">
                <AvatarImage src={vendor.avatarUrl} alt={vendor.name} />
                <AvatarFallback>{vendor.name.slice(0, 2)}</AvatarFallback>
              </Avatar>
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{vendor.name}</div>
                <div className="text-xs text-muted-foreground">
                  {vendor.trade} · {vendor.jobsCompleted} jobs
                </div>
                {vendor.rate ? (
                  <div className="text-xs text-muted-foreground">
                    <MoneyText value={vendor.rate} /> call out
                  </div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    </AppShell>
  );
}
