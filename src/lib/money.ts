import type { CurrencyCode, Money, RentCycle } from "@/types";

const SYMBOLS: Record<CurrencyCode, string> = { NGN: "₦", USD: "$" };

/** Naira renders whole (₦2,400,000). Dollars render with cents ($2,400.00). */
export function formatMoney(money: Money | undefined | null): string {
  if (!money) return "-";
  return formatAmount(money.amount, money.currency);
}

/**
 * Formats a decimal STRING as it arrives from the API.
 *
 * Money crosses the API boundary as a string precisely so that no JS float
 * ever touches the ledger. Parsing here is safe and deliberate: this is the
 * last step before pixels, the value is displayed and then discarded, and
 * every figure in this product is far inside 2^53.
 *
 * THE LINE IS SUMMING. Never reduce these back into a total in the browser —
 * ask the server, which adds in numeric. A currency-grouped total from the API
 * is already correct; a `.reduce()` over parsed strings is how a rounding
 * error reaches a receipt.
 */
export function formatDecimal(value: string, currency: CurrencyCode): string {
  // Number("") is 0, not NaN — so without the empty check an absent amount
  // renders as "₦0" rather than as absent, and a tenant reads a figure that
  // was never in the ledger.
  const parsed = value.trim() === "" ? Number.NaN : Number(value);
  if (!Number.isFinite(parsed)) return "-";
  return formatAmount(parsed, currency);
}

/**
 * Lifts an API money object (decimal string) into the display `Money` the kit
 * components take.
 *
 * Same rule as `formatDecimal`: this is the presentation boundary. Parse here,
 * render, discard. Do not accumulate the results — a currency-grouped total
 * from the server is already correct and a `.reduce()` over these is not.
 */
export function toMoney(
  value: { amount: string; currency: CurrencyCode } | null | undefined,
): Money | null {
  if (!value) return null;
  const amount = Number(value.amount);
  if (!Number.isFinite(amount)) return null;
  return { amount, currency: value.currency };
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

export function money(
  amount: number,
  currency: CurrencyCode,
  fxRate?: number,
  fxDate?: string,
): Money {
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
