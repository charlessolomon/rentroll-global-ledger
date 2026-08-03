import type { CurrencyCode, Money, RentCycle } from "@/types";

const SYMBOLS: Record<CurrencyCode, string> = { NGN: "₦", USD: "$" };

/** Naira renders whole (₦2,400,000). Dollars render with cents ($2,400.00). */
export function formatMoney(money: Money | undefined | null): string {
  if (!money) return "-";
  return formatAmount(money.amount, money.currency);
}

export function formatAmount(amount: number, currency: CurrencyCode): string {
  const fractionDigits = currency === "NGN" ? 0 : 2;
  return (
    SYMBOLS[currency] +
    amount.toLocaleString("en-US", {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    })
  );
}

export function money(amount: number, currency: CurrencyCode, fxRate?: number, fxDate?: string): Money {
  if (fxRate !== undefined && fxDate !== undefined) return { amount, currency, fxRate, fxDate };
  return { amount, currency };
}

/** Convert, always preserving the original so nothing is displayed rate-less. */
export function convert(source: Money, to: CurrencyCode, rate: number, rateDate: string): Money {
  if (source.currency === to) return source;
  const amount = source.currency === "NGN" ? source.amount / rate : source.amount * rate;
  return { amount: round(amount, to), currency: to, fxRate: rate, fxDate: rateDate };
}

function round(value: number, currency: CurrencyCode) {
  return currency === "NGN" ? Math.round(value) : Math.round(value * 100) / 100;
}

export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new Error("Cannot add across currencies without a rate");
  return { amount: a.amount + b.amount, currency: a.currency };
}

export function sumMoney(items: Money[], currency: CurrencyCode): Money {
  return {
    amount: items.filter((m) => m.currency === currency).reduce((total, m) => total + m.amount, 0),
    currency,
  };
}

export const CYCLE_LABEL: Record<RentCycle, string> = {
  annual: "per year",
  biannual: "per 6 months",
  quarterly: "per quarter",
  monthly: "per month",
};

export const CYCLE_MONTHS: Record<RentCycle, number> = {
  annual: 12,
  biannual: 6,
  quarterly: 3,
  monthly: 1,
};

/** Rent is ALWAYS an amount plus a cycle. Never assume monthly. */
export function formatRent(rent: Money, cycle: RentCycle): string {
  return `${formatMoney(rent)} ${CYCLE_LABEL[cycle]}`;
}

export function annualisedAmount(rent: Money, cycle: RentCycle): Money {
  return { amount: rent.amount * (12 / CYCLE_MONTHS[cycle]), currency: rent.currency };
}

export function formatFxLine(original: Money, converted: Money): string | null {
  if (!converted.fxRate || !converted.fxDate) return null;
  return `${formatMoney(original)} at ${converted.fxRate.toLocaleString("en-US")} / $1 on ${converted.fxDate}`;
}
