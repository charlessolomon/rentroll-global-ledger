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

export function daysUntil(iso: string, today = new Date()): number {
  const target = new Date(`${iso}T00:00:00Z`).getTime();
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((target - now) / 86_400_000);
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

export function formatDate(iso: string, jurisdictionDateFormat?: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  const day = String(date.getUTCDate()).padStart(2, "0");
  const month = date.toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  const year = date.getUTCFullYear();
  if (jurisdictionDateFormat?.startsWith("MM")) return `${month} ${day}, ${year}`;
  return `${day} ${month} ${year}`;
}
