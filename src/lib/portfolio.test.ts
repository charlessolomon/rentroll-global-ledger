import { describe, expect, it } from "vitest";
import { daysUntil, formatDate, formatDateTime, parseIsoDay, NO_DATE } from "./portfolio";

/**
 * These exist because of a live bug: the app rendered the literal string
 * "NaN Invalid Date NaN" in two modules at once. Both were reading a
 * `timestamptz` column through a formatter that only understood a bare `date`,
 * and the formatter built its Date by string concatenation, so a value that
 * already carried a time became nonsense rather than throwing.
 */

describe("parseIsoDay", () => {
  it("reads a bare calendar date as UTC midnight", () => {
    // Not local midnight: a due date must render as the same day in Lagos and
    // in Houston.
    expect(parseIsoDay("2026-09-01")?.toISOString()).toBe("2026-09-01T00:00:00.000Z");
  });

  it("reads a full timestamp, which is what timestamptz columns send", () => {
    expect(parseIsoDay("2026-09-01T10:23:00.000Z")?.toISOString()).toBe("2026-09-01T10:23:00.000Z");
  });

  it("returns null rather than an Invalid Date for junk", () => {
    expect(parseIsoDay("not a date")).toBeNull();
    expect(parseIsoDay("")).toBeNull();
    expect(parseIsoDay(null)).toBeNull();
    expect(parseIsoDay(undefined)).toBeNull();
  });
});

describe("formatDate", () => {
  it("formats a bare date", () => {
    expect(formatDate("2026-09-01")).toBe("01 Sept 2026");
  });

  it("formats a timestamp without producing NaN — the reported bug", () => {
    // applications.submitted_on and work_orders.reported_on are both
    // timestamptz. Before the fix this returned "NaN Invalid Date NaN".
    const result = formatDate("2026-09-01T10:23:00.000Z");
    expect(result).toBe("01 Sept 2026");
    expect(result).not.toContain("NaN");
    expect(result).not.toContain("Invalid");
  });

  it("honours a US jurisdiction date format", () => {
    expect(formatDate("2026-09-01", "MM/DD/YYYY")).toBe("Sept 01, 2026");
  });

  it("shows a dash for a missing date instead of arithmetic noise", () => {
    expect(formatDate(null)).toBe(NO_DATE);
    expect(formatDate("")).toBe(NO_DATE);
    expect(formatDate("nonsense")).toBe(NO_DATE);
  });
});

describe("formatDateTime", () => {
  it("keeps the hour, which is the point for a reported-at", () => {
    expect(formatDateTime("2026-09-01T10:23:00.000Z")).toBe("01 Sept 2026 at 10:23");
  });

  it("degrades to a dash rather than an invalid time", () => {
    expect(formatDateTime(null)).toBe(NO_DATE);
  });
});

describe("daysUntil", () => {
  const today = new Date("2026-09-06T12:00:00.000Z");

  it("counts forward to a future date", () => {
    expect(daysUntil("2026-09-16", today)).toBe(10);
  });

  it("counts negative for a past date", () => {
    expect(daysUntil("2026-08-27", today)).toBe(-10);
  });

  it("handles a timestamp, not only a bare date", () => {
    expect(daysUntil("2026-09-16T23:59:00.000Z", today)).toBe(10);
  });

  it("counts calendar days, so the time of day cannot shift the answer", () => {
    // Both are the 16th. A charge due at one minute to midnight is not a day
    // further away than one due at one minute past.
    expect(daysUntil("2026-09-16T00:01:00.000Z", today)).toBe(10);
    expect(daysUntil("2026-09-16T23:59:00.000Z", today)).toBe(10);
  });

  it("is NaN for an unparseable date, so range filters exclude it", () => {
    const days = daysUntil("nonsense", today);
    expect(Number.isNaN(days)).toBe(true);
    // The property of NaN the callers rely on: it fails every comparison, so a
    // broken date never sneaks into an "expiring soon" list.
    expect(days >= 0 && days <= 120).toBe(false);
  });
});
