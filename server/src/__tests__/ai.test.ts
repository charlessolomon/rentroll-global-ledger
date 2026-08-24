import { describe, expect, it } from "vitest";
import {
  DECISION_DISCLAIMER,
  FEATURE_COLUMN,
  formatAmount,
  formatRent,
  parsePortfolioQuestion,
} from "../lib/ai.js";

/**
 * THE AI CONTRACT, tested where it is pure.
 *
 * Generation itself happens in the Edge Function and is not exercised here —
 * it needs a credential and a network call. What lives on this side of the
 * boundary is the part that must be right regardless of what any model says,
 * and it is all deterministic:
 *
 *   MONEY FORMATTING. Naira renders whole, dollars with cents, and rent never
 *   loses its cycle. "₦4,500,000" and "₦4,500,000 per year" mean very
 *   different things to a Lagos tenant.
 *
 *   THE QUESTION PARSER. Every condition it applies comes back carrying its own
 *   label, because the filters become both the chips on screen and the WHERE
 *   clause. A filter with no chip would be an invisible narrowing, which is the
 *   failure that makes a feature like this untrustworthy.
 *
 *   THE FEATURE MAP. Each feature's per-organisation switch column, which is
 *   what makes the AI settings screen an enforced switch rather than a hidden
 *   button.
 */

// --------------------------------------------------------------- money

describe("money in drafts", () => {
  it("renders naira whole and dollars with cents", () => {
    expect(formatAmount("4500000", "NGN")).toBe("₦4,500,000");
    expect(formatAmount("1850", "USD")).toBe("$1,850.00");
  });

  it("never renders a rent figure without its cycle", () => {
    expect(formatRent("4500000", "NGN", "annual")).toBe("₦4,500,000 per year");
    expect(formatRent("1850", "USD", "monthly")).toBe("$1,850.00 per month");
    expect(formatRent("2250000", "NGN", "biannual")).toBe("₦2,250,000 every six months");
    expect(formatRent("900", "USD", "quarterly")).toBe("$900.00 per quarter");
  });

  it("does not produce a number from a value it cannot parse", () => {
    // Better a visible em dash than a confident, wrong figure in a demand.
    for (const bad of ["", "abc", "1.2.3", "not-a-number"]) {
      expect(formatAmount(bad, "NGN")).toBe("₦—");
    }
  });
});

// --------------------------------------------------------------- the switch map

describe("the per-organisation switch", () => {
  it("maps every feature to a column, so none can silently bypass the toggle", () => {
    // A feature added to the union without a column here would read `undefined`
    // in the settings lookup and default to on for everyone.
    const features = Object.keys(FEATURE_COLUMN);
    expect(features).toHaveLength(7);
    for (const column of Object.values(FEATURE_COLUMN)) {
      expect(column).toMatch(/^[a-z_]+$/);
    }
  });

  it("keeps the standing decision line exact", () => {
    // Rendered under every application summary. Its wording is the product's
    // commitment that a person, not a model, decides.
    expect(DECISION_DISCLAIMER).toBe("A person decides. This is a summary, not a recommendation.");
  });
});

// --------------------------------------------------------------- question parsing

describe("portfolio question parsing", () => {
  it("parses the worked example into three visible filters", () => {
    const filters = parsePortfolioQuestion("which tenancies expire in 90 days with rent above ₦3m");
    const byField = Object.fromEntries(filters.map((filter) => [filter.field, filter.value]));

    expect(byField["expiring_within_days"]).toBe(90);
    expect(byField["rent_min"]).toBe(3_000_000);
    // The ₦ implies the currency; it becomes its own removable chip rather than
    // an invisible condition riding along with the amount.
    expect(byField["currency"]).toBe("NGN");
  });

  it("gives every filter a label, so nothing narrows invisibly", () => {
    const filters = parsePortfolioQuestion(
      "Lagos tenancies with money owed on annual rent under ₦5m",
    );

    expect(filters.length).toBeGreaterThan(0);
    for (const filter of filters) {
      expect(filter.label.trim().length).toBeGreaterThan(0);
    }
  });

  it("reads months as well as days, in digits or words", () => {
    for (const question of ["expiring within 3 months", "expiring within three months"]) {
      expect(parsePortfolioQuestion(question)).toContainEqual(
        expect.objectContaining({ field: "expiring_within_days", value: 90 }),
      );
    }
  });

  it("defaults an unqualified expiry question to the product's own 120-day horizon", () => {
    // The dashboard and the rent timeline both use 120 days, so an unqualified
    // question lands on the same horizon — and the chip says so.
    const filters = parsePortfolioQuestion("which tenancies are expiring");
    expect(filters).toContainEqual(
      expect.objectContaining({ field: "expiring_within_days", value: 120 }),
    );
  });

  it("recognises amounts written long, short and suffixed", () => {
    const cases: Array<[string, number]> = [
      ["rent above 3000000", 3_000_000],
      ["rent above ₦3m", 3_000_000],
      ["rent above 1.5 million", 1_500_000],
      ["rent above 250k", 250_000],
      ["rent above $2,500", 2_500],
    ];

    for (const [question, expected] of cases) {
      expect(parsePortfolioQuestion(question)).toContainEqual(
        expect.objectContaining({ field: "rent_min", value: expected }),
      );
    }
  });

  it("reads a maximum as well as a minimum", () => {
    expect(parsePortfolioQuestion("tenancies with rent under ₦2m")).toContainEqual(
      expect.objectContaining({ field: "rent_max", value: 2_000_000 }),
    );
  });

  it("recognises arrears phrasing", () => {
    for (const question of ["tenancies in arrears", "who owes us money", "anyone behind on rent"]) {
      expect(parsePortfolioQuestion(question)).toContainEqual(
        expect.objectContaining({ field: "arrears_only", value: true }),
      );
    }
  });

  it("maps place names to jurisdiction codes", () => {
    expect(parsePortfolioQuestion("lagos tenancies")).toContainEqual(
      expect.objectContaining({ field: "jurisdiction", value: "NG-LA" }),
    );
    expect(parsePortfolioQuestion("houston tenancies")).toContainEqual(
      expect.objectContaining({ field: "jurisdiction", value: "US-TX" }),
    );
  });

  it("returns nothing rather than guessing at a question it cannot parse", () => {
    // A broad table the reader can narrow beats a confidently wrong empty one.
    expect(parsePortfolioQuestion("hello")).toHaveLength(0);
    expect(parsePortfolioQuestion("how is the portfolio doing")).toHaveLength(0);
  });
});
