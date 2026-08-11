/**
 * The move-in fee stack.
 *
 * EVERY RULE THAT VARIES BY PLACE IS A ROW, NOT CODE. Nothing in this file
 * knows what an agency fee is, that Lagos charges one, or that Texas caps a
 * deposit at two months. It reads `fee_types` and `jurisdiction_rules` rows
 * that carry an `effective_from` date and applies whatever they say. Adding a
 * jurisdiction is a row; changing a cap is a row with a later date.
 *
 * DECIMAL ARITHMETIC IS DONE IN STRINGS, IN INTEGER MINOR UNITS. A fee stack is
 * money the tenant is actually asked for at the door — ₦4,500,000 rent with a
 * 10% agency fee and 5% legal fee — and `0.1 * 4500000` in IEEE doubles is not
 * reliably 450000. Every figure here is scaled to an integer number of
 * ten-thousandths (numeric(20,4), so four decimal places), added as BigInt, and
 * rendered back to a string. No float ever touches it.
 *
 * The client previews this stack, but the server recomputes it on create and
 * ignores what the client sent for anything rule-derived. A preview is a
 * courtesy; it is never the source of the numbers that get written.
 */

/** numeric(20,4) — four decimal places, matching public.money_amount. */
const SCALE = 4n;
const SCALE_FACTOR = 10n ** SCALE;

export type FeeBasis = "percent_of_rent" | "fixed" | "months_of_rent";
export type RentCycle = "annual" | "biannual" | "quarterly" | "monthly";

export const CYCLE_MONTHS: Record<RentCycle, number> = {
  annual: 12,
  biannual: 6,
  quarterly: 3,
  monthly: 1,
};

export interface FeeTypeRow {
  id: string;
  key: string;
  label: string;
  basis: FeeBasis;
  /** Decimal string. A percent basis is a whole percent: "10" means 10%. */
  value: string;
  refundable: boolean;
  payableBy: "tenant" | "owner";
  capBasis: FeeBasis | null;
  capValue: string | null;
  helpKey: string | null;
}

export interface ComputedFee {
  feeTypeId: string;
  key: string;
  label: string;
  helpKey: string | null;
  /** Decimal string, four places. */
  amount: string;
  refundable: boolean;
  payableBy: "tenant" | "owner";
  /** True when the jurisdiction's cap reduced this fee below its stated value. */
  capped: boolean;
  /** What it would have been without the cap. Present only when capped. */
  uncappedAmount: string | null;
  basis: FeeBasis;
  value: string;
}

/** Parses a decimal string into scaled integer minor units. */
export function toMinor(value: string): bigint {
  const trimmed = value.trim();
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Not a decimal number: ${value}`);
  }

  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [whole = "0", fraction = ""] = unsigned.split(".");

  // Pad or truncate to exactly SCALE places. Truncation rather than rounding:
  // a fee rule with more precision than the column can hold is a data problem,
  // and silently rounding it up would overcharge.
  const padded = (fraction + "0".repeat(Number(SCALE))).slice(0, Number(SCALE));
  const scaled = BigInt(whole) * SCALE_FACTOR + BigInt(padded || "0");

  return negative ? -scaled : scaled;
}

/** Renders scaled integer minor units back to a decimal string. */
export function toDecimal(minor: bigint): string {
  const negative = minor < 0n;
  const absolute = negative ? -minor : minor;

  const whole = absolute / SCALE_FACTOR;
  const fraction = absolute % SCALE_FACTOR;
  const fractionText = fraction.toString().padStart(Number(SCALE), "0").replace(/0+$/, "");

  const text = fractionText ? `${whole}.${fractionText}` : whole.toString();
  return negative ? `-${text}` : text;
}

/**
 * One fee's amount, before any cap.
 *
 * `months_of_rent` needs the MONTHLY equivalent, not the billed amount. A
 * two-months deposit on a tenancy whose rent is ₦4,500,000 per YEAR is
 * ₦750,000, not ₦9,000,000 — getting this backwards would ask a Lagos tenant
 * for twelve times the correct deposit.
 */
function applyBasis(basis: FeeBasis, value: string, rentMinor: bigint, cycle: RentCycle): bigint {
  switch (basis) {
    case "fixed":
      return toMinor(value);

    case "percent_of_rent": {
      // (rent * percent) / 100, all in scaled integers. Divide last.
      const percent = toMinor(value);
      return (rentMinor * percent) / (100n * SCALE_FACTOR);
    }

    case "months_of_rent": {
      const months = toMinor(value);
      const monthlyMinor = rentMinor / BigInt(CYCLE_MONTHS[cycle]);
      return (monthlyMinor * months) / SCALE_FACTOR;
    }
  }
}

/**
 * The full fee stack for a tenancy, with caps applied.
 *
 * Returns fees in the order given, each carrying whether a cap bit and what the
 * uncapped figure was — the wizard shows both, because "we reduced this because
 * Lagos caps it" is information the agent needs to explain to a landlord.
 */
export function computeFeeStack(
  feeTypes: readonly FeeTypeRow[],
  rent: string,
  cycle: RentCycle,
): ComputedFee[] {
  const rentMinor = toMinor(rent);

  return feeTypes.map((feeType) => {
    const raw = applyBasis(feeType.basis, feeType.value, rentMinor, cycle);

    let amount = raw;
    let capped = false;

    if (feeType.capBasis && feeType.capValue) {
      const capMinor = applyBasis(feeType.capBasis, feeType.capValue, rentMinor, cycle);
      if (raw > capMinor) {
        amount = capMinor;
        capped = true;
      }
    }

    return {
      feeTypeId: feeType.id,
      key: feeType.key,
      label: feeType.label,
      helpKey: feeType.helpKey,
      amount: toDecimal(amount),
      refundable: feeType.refundable,
      payableBy: feeType.payableBy,
      capped,
      uncappedAmount: capped ? toDecimal(raw) : null,
      basis: feeType.basis,
      value: feeType.value,
    };
  });
}

/**
 * Jurisdiction caps that apply to the TENANCY rather than to one fee.
 *
 * A deposit cap and an advance-rent cap limit what may be asked for in total,
 * regardless of how many separate rows add up to it. Returned as violations
 * rather than silently corrected: an agent who typed a deposit above the cap
 * should be told, not quietly overruled.
 */
export interface CapViolation {
  kind: "deposit" | "advance_rent";
  limit: string;
  requested: string;
  months: string;
  message: string;
}

export function checkCaps(input: {
  rent: string;
  cycle: RentCycle;
  depositAmount: string | null;
  advanceRentMonths: string | null;
  depositCapMonths: string | null;
  advanceRentCapMonths: string | null;
  currency: string;
}): CapViolation[] {
  const violations: CapViolation[] = [];
  const rentMinor = toMinor(input.rent);
  const monthlyMinor = rentMinor / BigInt(CYCLE_MONTHS[input.cycle]);

  if (input.depositAmount && input.depositCapMonths) {
    const capMinor = (monthlyMinor * toMinor(input.depositCapMonths)) / SCALE_FACTOR;
    const requested = toMinor(input.depositAmount);
    if (requested > capMinor) {
      violations.push({
        kind: "deposit",
        limit: toDecimal(capMinor),
        requested: toDecimal(requested),
        months: input.depositCapMonths,
        message:
          `The deposit may not exceed ${Number(input.depositCapMonths)} months' rent ` +
          `(${input.currency} ${toDecimal(capMinor)}) in this jurisdiction.`,
      });
    }
  }

  if (input.advanceRentMonths && input.advanceRentCapMonths) {
    const requested = toMinor(input.advanceRentMonths);
    const cap = toMinor(input.advanceRentCapMonths);
    if (requested > cap) {
      violations.push({
        kind: "advance_rent",
        limit: input.advanceRentCapMonths,
        requested: input.advanceRentMonths,
        months: input.advanceRentCapMonths,
        message:
          `Rent may not be collected more than ${Number(input.advanceRentCapMonths)} months ` +
          `in advance in this jurisdiction.`,
      });
    }
  }

  return violations;
}

/**
 * The rent payment schedule for a term.
 *
 * ANNUAL RENT PAID A YEAR IN ADVANCE IS NORMAL IN NIGERIA, so this generates
 * one charge per cycle from the start date — for an annual tenancy that is a
 * single charge due on day one, not twelve monthly ones. Assuming monthly here
 * would produce a schedule no Lagos agent recognises.
 */
export interface ScheduledCharge {
  label: string;
  amount: string;
  dueDate: string;
  periodStart: string;
  periodEnd: string;
}

export function buildRentSchedule(input: {
  rent: string;
  cycle: RentCycle;
  startDate: string;
  endDate: string;
}): ScheduledCharge[] {
  const months = CYCLE_MONTHS[input.cycle];
  const start = new Date(`${input.startDate}T00:00:00Z`);
  const end = new Date(`${input.endDate}T00:00:00Z`);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    return [];
  }

  const schedule: ScheduledCharge[] = [];
  let periodStart = new Date(start);
  let index = 0;

  // Guard against a pathological term producing an unbounded loop.
  while (periodStart < end && index < 600) {
    const periodEnd = new Date(periodStart);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + months);

    // The final period is clipped to the end of the term rather than running
    // past it, so the bar on the rent timeline ends where the tenancy does.
    const clippedEnd = periodEnd > end ? end : periodEnd;

    schedule.push({
      label:
        input.cycle === "annual"
          ? `Rent, year ${index + 1}`
          : `Rent, ${iso(periodStart)} to ${iso(clippedEnd)}`,
      amount: input.rent,
      // Rent is due at the START of the period it covers.
      dueDate: iso(periodStart),
      periodStart: iso(periodStart),
      periodEnd: iso(clippedEnd),
    });

    periodStart = periodEnd;
    index += 1;
  }

  return schedule;
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}
