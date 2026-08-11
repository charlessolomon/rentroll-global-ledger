/**
 * Tenancy ledger arithmetic. A charge is what is owed, a payment is money
 * received, an allocation ties the two together. Balances stay per currency.
 */
import type { Allocation, Charge, Money, Payment, Tenancy } from "@/types";
import { daysUntil } from "@/lib/portfolio";
import { totalsByCurrency, type CurrencyTotal } from "@/lib/portfolio";

export function outstandingOf(charge: Charge): Money {
  return {
    amount: Math.max(charge.amount.amount - charge.paidAmount, 0),
    currency: charge.amount.currency,
  };
}

export function balanceOf(charges: Charge[]): CurrencyTotal[] {
  return totalsByCurrency(charges.filter((c) => c.status !== "paid").map(outstandingOf));
}

export function billedTotal(charges: Charge[]): CurrencyTotal[] {
  return totalsByCurrency(charges.map((c) => c.amount));
}

export function receivedTotal(payments: Payment[]): CurrencyTotal[] {
  return totalsByCurrency(payments.filter((p) => !p.voided).map((p) => p.amount));
}

/** Negative days until the due date means the charge is late. */
export function daysLate(charge: Charge, today = new Date()): number {
  const days = daysUntil(charge.dueDate, today);
  return days < 0 ? Math.abs(days) : 0;
}

export type AgeBucket = "current" | "1-30" | "31-60" | "61-90" | "90+";

export const AGE_BUCKETS: AgeBucket[] = ["current", "1-30", "31-60", "61-90", "90+"];

export function bucketOf(charge: Charge, today = new Date()): AgeBucket {
  const late = daysLate(charge, today);
  if (late === 0) return "current";
  if (late <= 30) return "1-30";
  if (late <= 60) return "31-60";
  if (late <= 90) return "61-90";
  return "90+";
}

export function ageing(charges: Charge[], today = new Date()): Record<AgeBucket, CurrencyTotal[]> {
  const open = charges.filter((c) => c.status !== "paid");
  const result = {} as Record<AgeBucket, CurrencyTotal[]>;
  for (const bucket of AGE_BUCKETS) {
    result[bucket] = totalsByCurrency(
      open.filter((c) => bucketOf(c, today) === bucket).map(outstandingOf),
    );
  }
  return result;
}

export interface LedgerRow {
  id: string;
  date: string;
  label: string;
  kind: "charge" | "payment";
  charge?: Charge;
  payment?: Payment;
  amount: Money;
}

/** One chronological list: charges debit, payments credit. Newest first. */
export function ledgerRows(charges: Charge[], payments: Payment[]): LedgerRow[] {
  const rows: LedgerRow[] = [
    ...charges.map((c) => ({
      id: c.id,
      date: c.dueDate,
      label: c.label,
      kind: "charge" as const,
      charge: c,
      amount: c.amount,
    })),
    ...payments.map((p) => ({
      id: p.id,
      date: p.receivedOn,
      label: `Payment received · ${p.reference}`,
      kind: "payment" as const,
      payment: p,
      amount: p.amount,
    })),
  ];
  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

export function allocationsForPayment(allocations: Allocation[], paymentId: string): Allocation[] {
  return allocations.filter((a) => a.paymentId === paymentId);
}

/** Money received but not yet tied to a charge. Shows up as unapplied credit. */
export function unappliedCredit(payments: Payment[], allocations: Allocation[]): CurrencyTotal[] {
  const applied = new Map<string, number>();
  for (const allocation of allocations) {
    applied.set(allocation.paymentId, (applied.get(allocation.paymentId) ?? 0) + allocation.amount);
  }
  return totalsByCurrency(
    payments
      .filter((p) => !p.voided)
      .map((p) => ({
        amount: Math.max(p.amount.amount - (applied.get(p.id) ?? 0), 0),
        currency: p.amount.currency,
      }))
      .filter((m) => m.amount > 0),
  );
}

export const PAYMENT_METHOD_LABEL: Record<Payment["method"], string> = {
  card: "Card",
  transfer: "Bank transfer",
  cash: "Cash",
  ussd: "USSD",
  pos: "POS",
  ach: "ACH",
};

export const CHARGE_KIND_LABEL: Record<Charge["kind"], string> = {
  rent: "Rent",
  fee: "Fee",
  deposit: "Deposit",
  service_charge: "Service charge",
  other: "Other",
};

export const REGISTRATION_STATUS_LABEL: Record<
  NonNullable<Tenancy["registration"]>["status"],
  string
> = {
  not_started: "Not started",
  pack_ready: "Pack ready",
  submitted: "Submitted",
  registered: "Registered",
  rejected: "Rejected",
};
