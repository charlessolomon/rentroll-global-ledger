/**
 * Portfolio arithmetic. Everything is currency-aware: totals are kept per
 * currency, never summed blind across NGN and USD.
 */
import type { Charge, CurrencyCode, Money, Property, Tenancy, Unit } from "@/types";
import { annualisedAmount } from "@/lib/money";

export interface CurrencyTotal {
  currency: CurrencyCode;
  amount: number;
}

export function totalsByCurrency(items: Money[]): CurrencyTotal[] {
  const map = new Map<CurrencyCode, number>();
  for (const item of items) map.set(item.currency, (map.get(item.currency) ?? 0) + item.amount);
  return [...map.entries()]
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((a, b) => (a.currency === "NGN" ? -1 : b.currency === "NGN" ? 1 : 0));
}

/** Annualised contracted rent across active tenancies, split by currency. */
export function rentRoll(tenancies: Tenancy[]): CurrencyTotal[] {
  return totalsByCurrency(
    tenancies
      .filter((t) => t.status === "active" || t.status === "expiring")
      .map((t) => annualisedAmount(t.rent, t.rentCycle)),
  );
}

export function outstanding(charges: Charge[]): CurrencyTotal[] {
  return totalsByCurrency(
    charges
      .filter((c) => c.status !== "paid")
      .map((c) => ({ amount: c.amount.amount - c.paidAmount, currency: c.amount.currency })),
  );
}

export function overdue(charges: Charge[]): CurrencyTotal[] {
  return totalsByCurrency(
    charges
      .filter((c) => c.status === "overdue")
      .map((c) => ({ amount: c.amount.amount - c.paidAmount, currency: c.amount.currency })),
  );
}

export interface Occupancy {
  total: number;
  occupied: number;
  vacant: number;
  notice: number;
  offline: number;
  rate: number; // 0..1
}

export function occupancy(units: Unit[]): Occupancy {
  const count = (status: Unit["status"]) => units.filter((u) => u.status === status).length;
  const total = units.length;
  const occupied = count("occupied");
  return {
    total,
    occupied,
    vacant: count("vacant"),
    notice: count("notice"),
    offline: count("offline"),
    rate: total === 0 ? 0 : occupied / total,
  };
}

export function daysUntil(iso: string | null | undefined, today = new Date()): number {
  const target = parseIsoDay(iso);
  if (!target) return Number.NaN;

  // BOTH SIDES TRUNCATED TO THEIR UTC DAY. `iso` may now carry a time — a
  // timestamptz column sends one — and comparing instants makes a work order
  // reported at 23:59 read as a whole day further away than one reported at
  // 00:01 on the same date. "Days until" is a question about the calendar.
  const targetDay = Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), target.getUTCDate());
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((targetDay - now) / 86_400_000);
}

export function expiringSoon(tenancies: Tenancy[], withinDays = 120): Tenancy[] {
  return tenancies
    .filter((t) => t.status === "active" || t.status === "expiring")
    .filter((t) => {
      const days = daysUntil(t.endDate);
      return days >= 0 && days <= withinDays;
    })
    .sort((a, b) => a.endDate.localeCompare(b.endDate));
}

export function propertySummary(property: Property, units: Unit[], tenancies: Tenancy[]) {
  const propertyUnits = units.filter((u) => u.propertyId === property.id);
  const propertyTenancies = tenancies.filter((t) => t.propertyId === property.id);
  return {
    units: propertyUnits,
    tenancies: propertyTenancies,
    occupancy: occupancy(propertyUnits),
    rentRoll: rentRoll(propertyTenancies),
  };
}

/**
 * PARSE A DATE THE API MIGHT SEND, IN ANY OF THE SHAPES IT SENDS IT.
 *
 * The API returns two different things and always has: `date` columns come back
 * as "2026-09-01", `timestamptz` columns as "2026-09-01T10:23:00.000Z". The old
 * formatter handled only the first, by concatenating a time onto it —
 * `new Date(`${iso}T00:00:00Z`)` — which turns any value that already carries a
 * time into "2026-09-01T10:23:00.000ZT00:00:00Z", an Invalid Date, and renders
 * as the literal string "NaN Invalid Date NaN".
 *
 * Call sites had been papering over it individually with `.slice(0, 10)`, which
 * works right up until somebody adds a call site and does not know to. Two of
 * them already had not: the application header and the work-order header, both
 * reading timestamptz columns. Normalising here fixes those and every future
 * one, and makes the `.slice(0, 10)` at the other call sites harmless.
 *
 * Returns null for anything unparseable, so callers render a dash rather than
 * arithmetic noise.
 */
export function parseIsoDay(iso: string | null | undefined): Date | null {
  if (typeof iso !== "string") return null;
  const trimmed = iso.trim();
  if (trimmed === "") return null;

  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.exec(trimmed);
  if (dateOnly) {
    const parsed = new Date(`${trimmed}T00:00:00Z`);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export const NO_DATE = "—";

export function formatDate(
  iso: string | null | undefined,
  jurisdictionDateFormat?: string,
): string {
  const date = parseIsoDay(iso);
  if (!date) return NO_DATE;

  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = date.toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  const year = date.getUTCFullYear();
  if (jurisdictionDateFormat?.startsWith("MM")) return `${month} ${day}, ${year}`;
  return `${day} ${month} ${year}`;
}

/**
 * A date with the time of day, for records where the hour is the point — when a
 * work order was reported, when an application arrived.
 */
export function formatDateTime(
  iso: string | null | undefined,
  jurisdictionDateFormat?: string,
): string {
  const date = parseIsoDay(iso);
  if (!date) return NO_DATE;

  const time = date.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  });
  return `${formatDate(iso, jurisdictionDateFormat)} at ${time}`;
}
