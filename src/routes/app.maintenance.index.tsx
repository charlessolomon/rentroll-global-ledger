import { Link, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Hammer, Wrench } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState, SectionHeading } from "@/components/kit/Layout";
import { Pill } from "@/components/kit/Pill";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { QueryState, TableSkeleton } from "@/components/kit/QueryState";
import { useVendors, useWorkOrders } from "@/lib/queries";
import { formatDate } from "@/lib/portfolio";
import { formatDecimal } from "@/lib/money";

export const Route = createFileRoute("/app/maintenance/")({
  head: () => ({
    meta: [
      { title: "Maintenance | Rentroll" },
      {
        name: "description",
        content: "Work orders by urgency, assigned vendors and close-out evidence.",
      },
    ],
  }),
  component: MaintenancePage,
});

const URGENCY_TONE: Record<string, "overdue" | "due" | "muted"> = {
  emergency: "overdue",
  high: "overdue",
  normal: "due",
  low: "muted",
};

function MaintenancePage() {
  const [status, setStatus] = useState("all");
  const { data, isLoading, error, refetch } = useWorkOrders(status === "all" ? undefined : status);
  const { data: vendorData } = useVendors();

  const workOrders = data?.workOrders ?? [];
  const vendors = vendorData?.vendors ?? [];

  return (
    <AppShell
      title="Maintenance"
      subtitle={isLoading ? "Loading…" : `${workOrders.length} work orders in your scope`}
      actions={
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[12rem]" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All work orders</SelectItem>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="assigned">Assigned</SelectItem>
            <SelectItem value="in_progress">In progress</SelectItem>
            <SelectItem value="closed">Closed</SelectItem>
          </SelectContent>
        </Select>
      }
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <QueryState
          isLoading={isLoading}
          error={error}
          onRetry={() => void refetch()}
          skeleton={<TableSkeleton rows={5} />}
          isEmpty={workOrders.length === 0}
          empty={
            <EmptyState
              icon={<Hammer className="h-7 w-7" />}
              title="Nothing open"
              body="Reported problems and scheduled work appear here, most urgent first."
            />
          }
        >
          <ul className="space-y-3">
            {workOrders.map((order) => (
              <li key={order["id"] as string}>
                <Link
                  to="/app/maintenance/$workOrderId"
                  params={{ workOrderId: order["id"] as string }}
                  className="focus-ringed block rounded-xl border border-border bg-card p-4 shadow-plate transition-shadow hover:shadow-lift"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs text-muted-foreground">
                          {order["reference"] as string}
                        </span>
                        <Pill tone={URGENCY_TONE[order["urgency"] as string] ?? "muted"}>
                          {order["urgency"] as string}
                        </Pill>
                      </div>
                      <h3 className="mt-1 truncate font-medium">{order["title"] as string}</h3>
                      <p className="truncate text-xs text-muted-foreground">
                        {order["propertyName"] as string}
                        {order["unitLabel"] ? ` · ${order["unitLabel"] as string}` : ""}
                        {order["reportedByName"]
                          ? ` · reported by ${order["reportedByName"] as string}`
                          : ""}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <Pill tone={order["status"] === "closed" ? "paid" : "due"}>
                        {String(order["status"]).replace(/_/g, " ")}
                      </Pill>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {formatDate(String(order["reportedOn"]).slice(0, 10))}
                      </div>
                    </div>
                  </div>

                  {order["vendorName"] ? (
                    <div className="mt-3 flex items-center gap-1.5 border-t border-border pt-2 text-xs text-muted-foreground">
                      <Wrench className="h-3 w-3" aria-hidden />
                      {order["vendorName"] as string}
                      <span>· {order["vendorTrade"] as string}</span>
                    </div>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        </QueryState>

        <section className="h-fit rounded-xl border border-border bg-card p-5 shadow-plate">
          <SectionHeading title="Vendors" description="Trade, rate and job history" />
          {vendors.length === 0 ? (
            <p className="text-sm text-muted-foreground">No vendors yet.</p>
          ) : (
            <ul className="space-y-3">
              {vendors.map((vendor) => {
                const rate = vendor["rate_amount"] as string | null;
                return (
                  <li
                    key={vendor["id"] as string}
                    className="flex items-start justify-between gap-3 border-b border-border pb-3 last:border-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{vendor["name"] as string}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {vendor["trade"] as string}
                        {vendor["phone"] ? ` · ${vendor["phone"] as string}` : ""}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      {rate ? (
                        <div className="tabular text-sm">
                          {formatDecimal(rate, vendor["rate_currency"] as "NGN" | "USD")}
                          <span className="block text-[0.7rem] text-muted-foreground">
                            {(vendor["rate_unit"] as string) ?? ""}
                          </span>
                        </div>
                      ) : null}
                      {/* Derived from work orders, never a stored counter. */}
                      <div className="text-[0.7rem] text-muted-foreground">
                        {vendor["jobs_completed"] as number} done · {vendor["jobs_open"] as number}{" "}
                        open
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}

/** Shared with the work-order detail route so both read the same. */
export const WO_STATUS: Record<string, { label: string; tone: "paid" | "due" | "muted" }> = {
  open: { label: "Open", tone: "due" },
  assigned: { label: "Assigned", tone: "due" },
  in_progress: { label: "In progress", tone: "due" },
  on_hold: { label: "On hold", tone: "muted" },
  closed: { label: "Closed", tone: "paid" },
  cancelled: { label: "Cancelled", tone: "muted" },
};

export const WO_URGENCY: Record<string, { label: string; tone: "overdue" | "due" | "muted" }> = {
  emergency: { label: "Emergency", tone: "overdue" },
  high: { label: "High", tone: "overdue" },
  normal: { label: "Normal", tone: "due" },
  low: { label: "Low", tone: "muted" },
};
