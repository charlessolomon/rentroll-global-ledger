import { useId, useMemo } from "react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { formatDecimal } from "@/lib/money";
import { formatDate } from "@/lib/portfolio";
import { cn } from "@/lib/utils";

/**
 * THE RENT TIMELINE.
 *
 * A horizontal bar across the tenancy period. Paid portions are filled,
 * outstanding portions are hollow, overdue portions are marked, today is a
 * vertical rule, and an expiry inside 120 days is called out.
 *
 * Three placements, one component, and the hard requirement is that it reads
 * correctly at BOTH 800px and 200px. Those are not the same picture scaled:
 *
 *   - Geometry is percentage-based, so the bar is resolution-independent and
 *     needs no measurement, no ResizeObserver and no layout pass. It is correct
 *     on first paint at any width, which matters because it renders inside
 *     table rows that the browser sizes after we have already committed.
 *
 *   - What is DROPPED changes with density, not what is scaled. At `compact`
 *     the date rail, labels and the expiry note are gone — at 200px they would
 *     collide into unreadable mush — leaving the one thing the row is asking:
 *     how much of this term is paid, and is any of it late. The segments,
 *     today's rule and the tooltips survive at every size, so no information is
 *     available only at large sizes.
 *
 *   - Segments below `MIN_VISIBLE_PERCENT` are widened to it. A one-week charge
 *     on an annual tenancy is 2% of the bar — a sub-pixel sliver at 200px, and
 *     an overdue sliver that cannot be seen is worse than useless. Widening
 *     distorts the geometry slightly and is the right trade: the bar is a
 *     status display, not a chart to measure with.
 *
 * A tenancy with no rent charges renders an empty track rather than nothing, so
 * the row keeps its height and the table does not jump as data arrives.
 */

export interface RentTimelineSegment {
  id: string;
  label: string;
  periodStart: string;
  periodEnd: string;
  amount: { amount: string; currency: "NGN" | "USD" };
  outstanding: { amount: string; currency: "NGN" | "USD" };
  status: "due" | "part_paid" | "paid" | "overdue";
  daysLate: number;
}

/** Below this, a segment is invisible at 200px. See the note above. */
const MIN_VISIBLE_PERCENT = 2.5;

/** The spec's threshold for calling out an expiry. */
export const EXPIRY_WARNING_DAYS = 120;

const STATUS_FILL: Record<RentTimelineSegment["status"], string> = {
  // Filled — this period is settled.
  paid: "bg-paid",
  // Hollow — billed, not yet due for concern.
  due: "bg-due-soft",
  // Half-filled, drawn below with an inner bar.
  part_paid: "bg-due-soft",
  // Marked — hatched so it is distinguishable without relying on colour.
  overdue: "bg-overdue",
};

const STATUS_LABEL: Record<RentTimelineSegment["status"], string> = {
  paid: "Paid",
  due: "Due",
  part_paid: "Part paid",
  overdue: "Overdue",
};

export function RentTimeline({
  startDate,
  endDate,
  segments,
  dateFormat,
  density = "full",
  today = new Date(),
  className,
  label,
}: {
  startDate: string;
  endDate: string;
  segments: RentTimelineSegment[];
  dateFormat?: string | undefined;
  /** `full` on tenancy detail, `compact` in list rows and on the dashboard. */
  density?: "full" | "compact";
  today?: Date;
  className?: string;
  /** Names the bar for screen readers when there is no visible heading. */
  label?: string;
}) {
  const hatchId = useId();

  const geometry = useMemo(
    () => layout(startDate, endDate, segments, today),
    [startDate, endDate, segments, today],
  );

  const compact = density === "compact";
  const daysRemaining = geometry.daysRemaining;
  const expiringSoon = daysRemaining <= EXPIRY_WARNING_DAYS && daysRemaining >= 0;

  return (
    <div className={cn("w-full", className)}>
      {/* One SVG definition per instance supplies the overdue hatch. Colour
          alone must not be the only carrier of "overdue". */}
      <svg aria-hidden className="pointer-events-none absolute h-0 w-0">
        <defs>
          <pattern
            id={hatchId}
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <rect width="6" height="6" fill="transparent" />
            <line
              x1="0"
              y1="0"
              x2="0"
              y2="6"
              stroke="currentColor"
              strokeWidth="2"
              opacity="0.35"
            />
          </pattern>
        </defs>
      </svg>

      <TooltipProvider delayDuration={120}>
        <div
          className={cn(
            "relative w-full overflow-hidden rounded-full bg-muted",
            compact ? "h-2" : "h-4",
          )}
          role="img"
          aria-label={
            label ??
            `Rent timeline from ${formatDate(startDate, dateFormat)} to ${formatDate(endDate, dateFormat)}. ` +
              `${geometry.paidCount} of ${segments.length} periods paid` +
              (geometry.partPaidCount > 0 ? `, ${geometry.partPaidCount} partly paid` : "") +
              (geometry.overdueCount > 0 ? `, ${geometry.overdueCount} overdue.` : ".")
          }
        >
          {geometry.segments.map((segment) => (
            <Tooltip key={segment.id}>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  // Sits inside a link on list rows; without this the row
                  // navigates when someone reaches for the tooltip.
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }}
                  className={cn(
                    "focus-ringed absolute inset-y-0 border-r border-background/60 last:border-r-0",
                    STATUS_FILL[segment.status],
                  )}
                  style={{ left: `${segment.left}%`, width: `${segment.width}%` }}
                  aria-label={`${segment.label}: ${STATUS_LABEL[segment.status]}`}
                >
                  {/* THE PROPORTION SETTLED, drawn for any segment that has
                      one — not only for `part_paid`.

                      charge_balances ranks `overdue` ABOVE `part_paid` on
                      purpose: a charge that is both late and partly paid is
                      still late, and an arrears list that hides it is worse
                      than useless. But that precedence used to reach this bar
                      as well, so a charge with money against it that happened
                      to be late lost its paid portion entirely and drew as
                      100% hatched. An annual Lagos tenancy two thirds paid
                      rendered as though nothing had been received against it —
                      the single most common arrears state in the product,
                      shown as the worst possible one.

                      Keying off the fraction rather than the status keeps the
                      bar's own promise: filled is paid, and it is paid whether
                      or not the remainder is late. */}
                  {segment.paidFraction > 0 && segment.status !== "paid" ? (
                    <span
                      className="absolute inset-y-0 left-0 z-[1] bg-paid"
                      style={{ width: `${segment.paidFraction * 100}%` }}
                      aria-hidden
                    />
                  ) : null}
                  {segment.status === "overdue" ? (
                    <svg
                      className="absolute inset-y-0 right-0 h-full text-background"
                      style={{ width: `${(1 - segment.paidFraction) * 100}%` }}
                    >
                      <rect width="100%" height="100%" fill={`url(#${hatchId})`} />
                    </svg>
                  ) : null}
                </button>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-[16rem]">
                <p className="font-medium">{segment.label}</p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(segment.periodStart, dateFormat)} –{" "}
                  {formatDate(segment.periodEnd, dateFormat)}
                </p>
                <p className="tabular mt-1 text-xs">
                  {formatDecimal(segment.amount.amount, segment.amount.currency)}
                  <span className="ml-1.5 text-muted-foreground">
                    {STATUS_LABEL[segment.status]}
                  </span>
                </p>
                {Number(segment.outstanding.amount) > 0 ? (
                  <p className="tabular text-xs text-overdue">
                    {formatDecimal(segment.outstanding.amount, segment.outstanding.currency)}{" "}
                    outstanding
                    {segment.daysLate > 0 ? ` · ${segment.daysLate} days late` : ""}
                  </p>
                ) : null}
              </TooltipContent>
            </Tooltip>
          ))}

          {/* Today. Drawn last so it is never covered by a segment, and only
              when it actually falls inside the term. */}
          {geometry.todayPercent !== null ? (
            <span
              className="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 bg-foreground"
              style={{ left: `${geometry.todayPercent}%` }}
              aria-hidden
            />
          ) : null}
        </div>

        {!compact ? (
          <div className="mt-1.5 flex items-baseline justify-between gap-3 text-[0.7rem] text-muted-foreground">
            <span className="tabular">{formatDate(startDate, dateFormat)}</span>
            {expiringSoon ? (
              <span
                className={cn("font-medium", daysRemaining <= 30 ? "text-overdue" : "text-due")}
              >
                {daysRemaining === 0
                  ? "Expires today"
                  : daysRemaining < 0
                    ? "Expired"
                    : `${daysRemaining} days remaining`}
              </span>
            ) : null}
            <span className="tabular">{formatDate(endDate, dateFormat)}</span>
          </div>
        ) : null}
      </TooltipProvider>
    </div>
  );
}

interface PositionedSegment extends RentTimelineSegment {
  left: number;
  width: number;
  paidFraction: number;
}

interface Geometry {
  segments: PositionedSegment[];
  todayPercent: number | null;
  daysRemaining: number;
  paidCount: number;
  /** Segments carrying money that are not fully settled — late ones included. */
  partPaidCount: number;
  overdueCount: number;
}

/**
 * Places each charge on the bar as a percentage of the term.
 *
 * Exported for tests: the geometry is the part that can be wrong in a way that
 * looks plausible, and it is far easier to assert on numbers than on pixels.
 */
export function layout(
  startDate: string,
  endDate: string,
  segments: RentTimelineSegment[],
  today: Date = new Date(),
): Geometry {
  const start = Date.parse(startDate);
  const end = Date.parse(endDate);
  const span = end - start;

  // A zero or inverted term would divide by zero and produce Infinity widths.
  // Bad data must render an empty track, never a broken layout.
  if (!Number.isFinite(span) || span <= 0) {
    return {
      segments: [],
      todayPercent: null,
      daysRemaining: 0,
      paidCount: 0,
      partPaidCount: 0,
      overdueCount: 0,
    };
  }

  const percent = (time: number) => ((time - start) / span) * 100;
  const clamp = (value: number) => Math.min(100, Math.max(0, value));

  const positioned = segments
    .map((segment) => {
      const from = Date.parse(segment.periodStart);
      const to = Date.parse(segment.periodEnd);
      if (!Number.isFinite(from) || !Number.isFinite(to)) return null;

      const left = clamp(percent(from));
      const rawWidth = clamp(percent(to)) - left;
      const width = Math.max(rawWidth, MIN_VISIBLE_PERCENT);

      const total = Number(segment.amount.amount);
      const outstanding = Number(segment.outstanding.amount);
      const paidFraction =
        Number.isFinite(total) && total > 0 && Number.isFinite(outstanding)
          ? Math.min(1, Math.max(0, (total - outstanding) / total))
          : 0;

      return {
        ...segment,
        // Keep the widened segment on the bar rather than letting it overhang
        // the right edge, which reads as a rendering fault.
        left: Math.min(left, 100 - width),
        width,
        paidFraction,
      };
    })
    .filter((segment): segment is PositionedSegment => segment !== null);

  const now = today.getTime();
  const todayPercent = now >= start && now <= end ? percent(now) : null;

  return {
    segments: positioned,
    todayPercent,
    daysRemaining: Math.ceil((end - now) / 86_400_000),
    paidCount: positioned.filter((s) => s.status === "paid").length,
    partPaidCount: positioned.filter((s) => s.status !== "paid" && s.paidFraction > 0).length,
    overdueCount: positioned.filter((s) => s.status === "overdue").length,
  };
}
