import { describe, expect, it } from "vitest";
import { layout, type RentTimelineSegment } from "./RentTimeline";

/**
 * The rent timeline's geometry.
 *
 * This is tested rather than eyeballed because every failure mode here looks
 * plausible on screen: a segment 3% too wide, a "today" rule a few pixels off,
 * an overdue sliver rounded out of existence. None of those look like bugs in a
 * screenshot, and all of them misinform someone chasing rent.
 */

const NGN = "NGN" as const;

function segment(overrides: Partial<RentTimelineSegment> = {}): RentTimelineSegment {
  return {
    id: "c1",
    label: "Rent",
    periodStart: "2026-01-01",
    periodEnd: "2026-04-01",
    amount: { amount: "1000000", currency: NGN },
    outstanding: { amount: "0", currency: NGN },
    status: "paid",
    daysLate: 0,
    ...overrides,
  };
}

describe("layout", () => {
  const start = "2026-01-01";
  const end = "2027-01-01";

  it("places a segment at its proportional offset across the term", () => {
    const result = layout(start, end, [
      segment({ id: "q1", periodStart: "2026-01-01", periodEnd: "2026-04-01" }),
      segment({ id: "q2", periodStart: "2026-07-01", periodEnd: "2026-10-01" }),
    ]);

    expect(result.segments[0]!.left).toBeCloseTo(0, 1);
    // Jan–Apr is roughly a quarter of the year.
    expect(result.segments[0]!.width).toBeGreaterThan(24);
    expect(result.segments[0]!.width).toBeLessThan(26);

    // Jul is roughly half way through.
    expect(result.segments[1]!.left).toBeGreaterThan(49);
    expect(result.segments[1]!.left).toBeLessThan(51);
  });

  it("widens a sliver to stay visible at 200px", () => {
    // Two days out of a year is 0.5% — a sub-pixel sliver in a list row.
    const result = layout(start, end, [
      segment({ periodStart: "2026-06-01", periodEnd: "2026-06-03", status: "overdue" }),
    ]);

    expect(result.segments[0]!.width).toBeGreaterThanOrEqual(2.5);
  });

  it("keeps a widened segment inside the bar", () => {
    // A short period at the very end would otherwise overhang the right edge
    // once widened, which reads as a rendering fault rather than as data.
    const result = layout(start, end, [
      segment({ periodStart: "2026-12-30", periodEnd: "2027-01-01" }),
    ]);

    const only = result.segments[0]!;
    expect(only.left + only.width).toBeLessThanOrEqual(100.001);
  });

  it("marks today only when it falls inside the term", () => {
    const inside = layout(start, end, [], new Date("2026-07-01"));
    expect(inside.todayPercent).toBeGreaterThan(49);
    expect(inside.todayPercent).toBeLessThan(51);

    expect(layout(start, end, [], new Date("2025-01-01")).todayPercent).toBeNull();
    expect(layout(start, end, [], new Date("2028-01-01")).todayPercent).toBeNull();
  });

  it("computes the paid fraction of a part-paid period", () => {
    const result = layout(start, end, [
      segment({
        status: "part_paid",
        amount: { amount: "1000000", currency: NGN },
        outstanding: { amount: "250000", currency: NGN },
      }),
    ]);

    expect(result.segments[0]!.paidFraction).toBeCloseTo(0.75, 5);
  });

  it("clamps the paid fraction when a charge is overpaid or malformed", () => {
    const overpaid = layout(start, end, [
      segment({
        amount: { amount: "1000", currency: NGN },
        outstanding: { amount: "-500", currency: NGN },
      }),
    ]);
    expect(overpaid.segments[0]!.paidFraction).toBe(1);

    const malformed = layout(start, end, [
      segment({ amount: { amount: "not-a-number", currency: NGN } }),
    ]);
    expect(malformed.segments[0]!.paidFraction).toBe(0);
  });

  it("renders an empty track rather than dividing by zero on a bad term", () => {
    // A zero-length or inverted term must not produce Infinity widths. Bad data
    // should look empty, never broken.
    for (const [from, to] of [
      ["2026-01-01", "2026-01-01"],
      ["2027-01-01", "2026-01-01"],
      ["nonsense", "2026-01-01"],
    ]) {
      const result = layout(from!, to!, [segment()]);
      expect(result.segments).toEqual([]);
      expect(result.todayPercent).toBeNull();
    }
  });

  it("drops a segment with unparseable dates instead of misplacing it", () => {
    const result = layout(start, end, [
      segment({ id: "good" }),
      segment({ id: "bad", periodStart: "not-a-date", periodEnd: "also-not" }),
    ]);

    expect(result.segments.map((s) => s.id)).toEqual(["good"]);
  });

  it("clamps a period that starts before or ends after the term", () => {
    const result = layout(start, end, [
      segment({ periodStart: "2025-06-01", periodEnd: "2027-06-01" }),
    ]);

    expect(result.segments[0]!.left).toBe(0);
    expect(result.segments[0]!.width).toBeCloseTo(100, 1);
  });

  it("counts paid and overdue periods for the accessible summary", () => {
    const result = layout(start, end, [
      segment({ id: "a", status: "paid" }),
      segment({ id: "b", status: "paid", periodStart: "2026-04-01", periodEnd: "2026-07-01" }),
      segment({ id: "c", status: "overdue", periodStart: "2026-07-01", periodEnd: "2026-10-01" }),
      segment({ id: "d", status: "due", periodStart: "2026-10-01", periodEnd: "2027-01-01" }),
    ]);

    expect(result.paidCount).toBe(2);
    expect(result.overdueCount).toBe(1);
  });

  /**
   * The bug this guards: `paidFraction` was only drawn for status
   * `part_paid`, but charge_balances ranks `overdue` above `part_paid`, so a
   * charge that was both late and mostly settled rendered as 100% unpaid.
   * On an annual Lagos tenancy — one lump charge for the whole term — that
   * meant a tenant two thirds paid up showed a bar with nothing filled in.
   */
  it("reports a paid fraction for an overdue charge that is partly paid", () => {
    const result = layout(start, end, [
      segment({
        id: "annual",
        status: "overdue",
        periodStart: "2026-01-01",
        periodEnd: "2027-01-01",
        amount: { amount: "9000000", currency: NGN },
        outstanding: { amount: "3000000", currency: NGN },
        daysLate: 217,
      }),
    ]);

    expect(result.segments[0]!.paidFraction).toBeCloseTo(2 / 3, 5);
    expect(result.partPaidCount).toBe(1);
    expect(result.overdueCount).toBe(1);
  });

  it("reports no paid fraction when nothing has been received", () => {
    const result = layout(start, end, [
      segment({
        status: "overdue",
        amount: { amount: "1000000", currency: NGN },
        outstanding: { amount: "1000000", currency: NGN },
      }),
    ]);

    expect(result.segments[0]!.paidFraction).toBe(0);
    expect(result.partPaidCount).toBe(0);
  });

  it("does not count a fully settled charge as partly paid", () => {
    const result = layout(start, end, [segment({ status: "paid" })]);
    expect(result.partPaidCount).toBe(0);
    expect(result.paidCount).toBe(1);
  });

  it("reports days remaining from the given date", () => {
    const result = layout(start, end, [], new Date("2026-12-02T00:00:00Z"));
    expect(result.daysRemaining).toBe(30);
  });
});
