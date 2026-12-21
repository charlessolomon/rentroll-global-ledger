import { Link } from "@tanstack/react-router";
import { Mail, Phone, ShieldCheck, Wrench } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Pill, WorkOrderStatusPill } from "@/components/kit/Pill";
import { StatTile } from "@/components/kit/Layout";
import { useCan } from "@/lib/session-context";
import { useOrderVendorScreening, useUpdateVendor, useVendor } from "@/lib/queries";
import { formatDecimal } from "@/lib/money";
import { formatDate } from "@/lib/portfolio";
import { describeApiError } from "@/lib/form-errors";

/**
 * ONE VENDOR, WITH THEIR HISTORY.
 *
 * The question this screen exists to answer is "have they done this before, and
 * what did it cost" — which is why the job list carries the property, the
 * outcome and the figure rather than being a count.
 *
 * BILLED TOTALS ARE PER CURRENCY. A vendor working Lagos and Houston has two
 * totals, never one. Adding them would need an exchange rate, and a rate
 * belongs to a statement where it can be stated with its date — not to a
 * summary card where it would silently pick one.
 *
 * DEACTIVATE, NEVER DELETE. Closed jobs point at the vendor who did them.
 * Removing the row would orphan that history; `active = false` takes them out
 * of the assignment picker and leaves the record intact.
 */
export function VendorSheet({
  vendorId,
  onClose,
}: {
  vendorId: string | null;
  onClose: () => void;
}) {
  const canEdit = useCan("workorder.close");
  const { data, isLoading } = useVendor(vendorId ?? undefined);
  const update = useUpdateVendor();
  const orderScreening = useOrderVendorScreening();
  const canScreen = useCan("workorder.close");

  const vendor = data?.vendor;
  const jobs = data?.jobs ?? [];

  return (
    <Sheet open={vendorId !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
        {isLoading || !vendor ? (
          <div className="space-y-4 pt-6">
            <Skeleton className="h-12 w-2/3" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : (
          <>
            <SheetHeader>
              <div className="flex items-center gap-3">
                <Avatar className="h-11 w-11">
                  {vendor.avatarUrl ? <AvatarImage src={vendor.avatarUrl} alt="" /> : null}
                  <AvatarFallback>{vendor.name.slice(0, 2)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <SheetTitle className="truncate">{vendor.name}</SheetTitle>
                  <SheetDescription>
                    {vendor.trade}
                    {!vendor.active ? " · no longer used" : ""}
                  </SheetDescription>
                </div>
              </div>
            </SheetHeader>

            <div className="mt-6 space-y-6">
              {/* Reaching them is the first thing anyone opening this needs. */}
              <div className="flex flex-wrap gap-2">
                {vendor.phone ? (
                  <Button asChild variant="outline" size="sm">
                    <a href={`tel:${vendor.phone}`}>
                      <Phone className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                      {vendor.phone}
                    </a>
                  </Button>
                ) : null}
                {vendor.email ? (
                  <Button asChild variant="outline" size="sm">
                    <a href={`mailto:${vendor.email}`}>
                      <Mail className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                      {vendor.email}
                    </a>
                  </Button>
                ) : null}
              </div>

              {canScreen && vendor.email ? (
                <div className="rounded-lg border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">Background check</div>
                      <p className="text-xs text-muted-foreground">
                        Checkr invites {vendor.name} directly. Employment purpose.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={orderScreening.isPending}
                      onClick={() =>
                        orderScreening.mutate(
                          { vendorId: vendor.id },
                          {
                            onSuccess: (result) =>
                              toast.success(`Background check ordered with ${result.provider}.`),
                            onError: (cause) =>
                              toast.error("The check was not ordered", {
                                description: describeApiError(cause),
                              }),
                          },
                        )
                      }
                    >
                      <ShieldCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                      {orderScreening.isPending ? "Ordering…" : "Run a check"}
                    </Button>
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-2 gap-3">
                <StatTile
                  label="Jobs completed"
                  footnote={vendor.openJobs > 0 ? `${vendor.openJobs} still open` : "None open"}
                >
                  <span className="tabular font-display font-semibold">{vendor.jobsCompleted}</span>
                </StatTile>

                <StatTile
                  label="Billed"
                  footnote={vendor.rateUnit ? `Rate per ${vendor.rateUnit}` : "Across all jobs"}
                >
                  {vendor.billed.length === 0 ? (
                    <span className="font-display font-semibold text-muted-foreground">—</span>
                  ) : (
                    <span className="block">
                      {vendor.billed.map((total) => (
                        <span
                          key={total.currency}
                          className="tabular block font-display font-semibold"
                        >
                          {formatDecimal(total.amount, total.currency)}
                        </span>
                      ))}
                    </span>
                  )}
                </StatTile>
              </div>

              <section>
                <h3 className="mb-2 font-display text-sm font-semibold">Job history</h3>

                {jobs.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No jobs yet. Assign one from a work order and it will appear here.
                  </p>
                ) : (
                  <ul className="divide-y divide-border">
                    {jobs.map((job) => (
                      <li key={job.id} className="py-3">
                        <Link
                          to="/app/maintenance/$workOrderId"
                          params={{ workOrderId: job.id }}
                          onClick={onClose}
                          className="focus-ringed -mx-2 block rounded-md px-2 py-1 transition-colors hover:bg-surface"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <span className="block truncate text-sm font-medium">
                                {job.title}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {job.reference} · {job.propertyName}
                                {job.unitLabel ? `, ${job.unitLabel}` : ""}
                              </span>
                            </div>
                            <div className="shrink-0 text-right">
                              <WorkOrderStatusPill status={job.status} />
                              {job.cost ? (
                                <span className="tabular mt-1 block text-xs">
                                  {formatDecimal(job.cost.amount, job.cost.currency)}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {job.closedAt
                              ? `Closed ${formatDate(job.closedAt.slice(0, 10))}`
                              : `Reported ${formatDate(job.reportedOn.slice(0, 10))}`}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {canEdit ? (
                <div className="border-t border-border pt-4">
                  {vendor.active ? (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={update.isPending}
                        onClick={() =>
                          update.mutate(
                            { vendorId: vendor.id, active: false },
                            {
                              onSuccess: () =>
                                toast.success(`${vendor.name} will not be offered for new jobs.`),
                              onError: (error) => toast.error(describeApiError(error)),
                            },
                          )
                        }
                      >
                        <Wrench className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                        Stop using this vendor
                      </Button>
                      <p className="mt-2 text-xs text-muted-foreground">
                        They stay on every job they have already done — this only takes them out of
                        the list you assign from.
                      </p>
                    </>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={update.isPending}
                      onClick={() =>
                        update.mutate(
                          { vendorId: vendor.id, active: true },
                          {
                            onSuccess: () => toast.success(`${vendor.name} is available again.`),
                            onError: (error) => toast.error(describeApiError(error)),
                          },
                        )
                      }
                    >
                      Use this vendor again
                    </Button>
                  )}
                </div>
              ) : null}

              {!vendor.active ? <Pill tone="muted">Not offered for new jobs</Pill> : null}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
