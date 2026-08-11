import { describe, expect, it } from "vitest";
import {
  buildRentSchedule,
  checkCaps,
  computeFeeStack,
  toDecimal,
  toMinor,
  type FeeTypeRow,
} from "../lib/fees.js";

/**
 * The move-in fee stack.
 *
 * This is the figure a tenant is asked for at the door — in Lagos, often a
 * year's rent plus an agency fee, a legal fee and a caution deposit in one
 * payment. Getting it wrong by a rounding error is a dispute; getting the
 * `months_of_rent` basis backwards on an annual tenancy is a demand for twelve
 * times the correct deposit.
 */

function fee(overrides: Partial<FeeTypeRow> = {}): FeeTypeRow {
  return {
    id: "f1",
    key: "agency_fee",
    label: "Agency fee",
    basis: "percent_of_rent",
    value: "10",
    refundable: false,
    payableBy: "tenant",
    capBasis: null,
    capValue: null,
    helpKey: null,
    ...overrides,
  };
}

describe("decimal conversion", () => {
  it("round-trips values without floating point drift", () => {
    for (const value of ["0", "1", "4500000", "0.0001", "1234.5678", "9000000.25"]) {
      expect(toDecimal(toMinor(value))).toBe(value);
    }
  });

  it("keeps precision a float would lose", () => {
    // 0.1 + 0.2 !== 0.3 in IEEE doubles. In scaled integers it is exact.
    expect(toDecimal(toMinor("0.1") + toMinor("0.2"))).toBe("0.3");
  });

  it("rejects anything that is not a decimal number", () => {
    for (const bad of ["", "abc", "1.2.3", "1e5", "₦100"]) {
      expect(() => toMinor(bad)).toThrow();
    }
  });
});

describe("computeFeeStack", () => {
  const rent = "4500000"; // ₦4,500,000 per year — the Lagos seed figure.

  it("takes a percentage of the billed rent", () => {
    const [agency] = computeFeeStack([fee({ value: "10" })], rent, "annual");
    expect(agency!.amount).toBe("450000");
  });

  it("computes a percentage exactly where a float would not", () => {
    // 4,500,000 * 0.175 is 787,500. In doubles this is 787499.9999999999.
    const [legal] = computeFeeStack([fee({ key: "legal_fee", value: "17.5" })], rent, "annual");
    expect(legal!.amount).toBe("787500");
  });

  it("passes a fixed fee through unchanged", () => {
    const [stamp] = computeFeeStack(
      [fee({ key: "stamp_duty", basis: "fixed", value: "25000" })],
      rent,
      "annual",
    );
    expect(stamp!.amount).toBe("25000");
  });

  it("reads months_of_rent as MONTHLY rent, not the billed amount", () => {
    // THE BUG THIS GUARDS. Rent is ₦4,500,000 per YEAR, so one month is
    // ₦375,000 and a two-month deposit is ₦750,000. Treating the billed figure
    // as monthly would demand ₦9,000,000.
    const [deposit] = computeFeeStack(
      [fee({ key: "caution_deposit", basis: "months_of_rent", value: "2", refundable: true })],
      rent,
      "annual",
    );
    expect(deposit!.amount).toBe("750000");
  });

  it("reads months_of_rent correctly on a monthly tenancy too", () => {
    const [deposit] = computeFeeStack(
      [fee({ key: "security_deposit", basis: "months_of_rent", value: "2" })],
      "1850",
      "monthly",
    );
    expect(deposit!.amount).toBe("3700");
  });

  it("applies a jurisdiction cap and reports what it would have been", () => {
    const [agency] = computeFeeStack(
      [fee({ value: "15", capBasis: "percent_of_rent", capValue: "10" })],
      rent,
      "annual",
    );
    expect(agency!.amount).toBe("450000");
    expect(agency!.capped).toBe(true);
    expect(agency!.uncappedAmount).toBe("675000");
  });

  it("leaves a fee below its cap untouched", () => {
    const [agency] = computeFeeStack(
      [fee({ value: "5", capBasis: "percent_of_rent", capValue: "10" })],
      rent,
      "annual",
    );
    expect(agency!.amount).toBe("225000");
    expect(agency!.capped).toBe(false);
    expect(agency!.uncappedAmount).toBeNull();
  });

  it("carries refundability through, because a deposit is a liability", () => {
    const stack = computeFeeStack(
      [
        fee({ key: "agency_fee", refundable: false }),
        fee({
          id: "f2",
          key: "caution_deposit",
          basis: "months_of_rent",
          value: "2",
          refundable: true,
        }),
      ],
      rent,
      "annual",
    );
    expect(stack.map((f) => f.refundable)).toEqual([false, true]);
  });

  it("builds the whole Nigerian stack correctly", () => {
    const stack = computeFeeStack(
      [
        fee({ id: "a", key: "agency_fee", label: "Agency fee", value: "10" }),
        fee({ id: "b", key: "legal_fee", label: "Legal fee", value: "5" }),
        fee({
          id: "c",
          key: "caution_deposit",
          label: "Caution deposit",
          basis: "months_of_rent",
          value: "1",
          refundable: true,
        }),
        fee({
          id: "d",
          key: "service_charge",
          label: "Service charge",
          basis: "fixed",
          value: "300000",
        }),
      ],
      rent,
      "annual",
    );

    expect(stack.map((f) => f.amount)).toEqual(["450000", "225000", "375000", "300000"]);
  });
});

describe("checkCaps", () => {
  const base = {
    rent: "4500000",
    cycle: "annual" as const,
    currency: "NGN",
    depositAmount: null,
    advanceRentMonths: null,
    depositCapMonths: null,
    advanceRentCapMonths: null,
  };

  it("flags a deposit above the jurisdiction cap", () => {
    const violations = checkCaps({
      ...base,
      depositAmount: "1500000", // 4 months
      depositCapMonths: "2",
    });

    expect(violations).toHaveLength(1);
    expect(violations[0]!.kind).toBe("deposit");
    expect(violations[0]!.limit).toBe("750000");
  });

  it("allows a deposit exactly at the cap", () => {
    expect(checkCaps({ ...base, depositAmount: "750000", depositCapMonths: "2" })).toHaveLength(0);
  });

  it("flags advance rent beyond the permitted months", () => {
    const violations = checkCaps({ ...base, advanceRentMonths: "12", advanceRentCapMonths: "6" });
    expect(violations).toHaveLength(1);
    expect(violations[0]!.kind).toBe("advance_rent");
  });

  it("has nothing to say when the jurisdiction sets no cap", () => {
    // A jurisdiction with no rule row must not silently gain a cap of zero.
    expect(checkCaps({ ...base, depositAmount: "9000000" })).toHaveLength(0);
  });
});

describe("buildRentSchedule", () => {
  it("raises ONE charge for an annual tenancy, due at the start", () => {
    // Annual rent paid a year in advance is normal in Nigeria. Twelve monthly
    // charges would be a schedule no Lagos agent recognises.
    const schedule = buildRentSchedule({
      rent: "4500000",
      cycle: "annual",
      startDate: "2026-01-01",
      endDate: "2027-01-01",
    });

    expect(schedule).toHaveLength(1);
    expect(schedule[0]!.dueDate).toBe("2026-01-01");
    expect(schedule[0]!.amount).toBe("4500000");
    expect(schedule[0]!.periodEnd).toBe("2027-01-01");
  });

  it("raises twelve charges for a monthly tenancy", () => {
    const schedule = buildRentSchedule({
      rent: "1850",
      cycle: "monthly",
      startDate: "2026-01-01",
      endDate: "2027-01-01",
    });

    expect(schedule).toHaveLength(12);
    expect(schedule[0]!.dueDate).toBe("2026-01-01");
    expect(schedule[11]!.dueDate).toBe("2026-12-01");
  });

  it("raises four charges for a quarterly tenancy", () => {
    expect(
      buildRentSchedule({
        rent: "1000",
        cycle: "quarterly",
        startDate: "2026-01-01",
        endDate: "2027-01-01",
      }),
    ).toHaveLength(4);
  });

  it("clips the final period to the end of the term", () => {
    // An 18-month term on an annual cycle: the second year would otherwise run
    // six months past the end, and the rent timeline would draw past its own bar.
    const schedule = buildRentSchedule({
      rent: "4500000",
      cycle: "annual",
      startDate: "2026-01-01",
      endDate: "2027-07-01",
    });

    expect(schedule).toHaveLength(2);
    expect(schedule[1]!.periodEnd).toBe("2027-07-01");
  });

  it("returns nothing for an inverted or zero-length term", () => {
    for (const [start, end] of [
      ["2027-01-01", "2026-01-01"],
      ["2026-01-01", "2026-01-01"],
    ]) {
      expect(
        buildRentSchedule({ rent: "1", cycle: "monthly", startDate: start!, endDate: end! }),
      ).toEqual([]);
    }
  });
});
