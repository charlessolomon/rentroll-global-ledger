import { describe, expect, it } from "vitest";
import { IMPORT_COLUMNS, fixedOptionsFor, guessMapping, parseCsv, valueFor } from "./csv";

/**
 * The parser is what stands between a spreadsheet and the ledger, and every
 * case below is one a real export actually produces. A quoting bug here does
 * not throw — it silently shifts a column, and a rent lands in a date field.
 */
describe("parseCsv", () => {
  it("reads a plain comma file", () => {
    const result = parseCsv("Property,Unit\nAshgrove,Flat 2\n");
    expect(result.headers).toEqual(["Property", "Unit"]);
    expect(result.rows).toEqual([["Ashgrove", "Flat 2"]]);
    expect(result.delimiter).toBe(",");
  });

  it("keeps commas inside quoted fields", () => {
    // The failure this guards: splitting naively turns one address into two
    // columns and shifts every field after it.
    const result = parseCsv('Property,Address\nAshgrove,"12 Bourdillon Road, Ikoyi"\n');
    expect(result.rows[0]).toEqual(["Ashgrove", "12 Bourdillon Road, Ikoyi"]);
  });

  it("unescapes doubled quotes", () => {
    const result = parseCsv('Name\n"The ""Old"" Mill"\n');
    expect(result.rows[0]).toEqual(['The "Old" Mill']);
  });

  it("keeps newlines inside quoted fields", () => {
    const result = parseCsv('Property,Note\nAshgrove,"Line one\nLine two"\n');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.[1]).toBe("Line one\nLine two");
  });

  it("handles CRLF", () => {
    const result = parseCsv("Property,Unit\r\nAshgrove,Flat 2\r\n");
    expect(result.headers).toEqual(["Property", "Unit"]);
    expect(result.rows).toEqual([["Ashgrove", "Flat 2"]]);
  });

  it("strips a UTF-8 BOM from the first header", () => {
    // Excel writes one. Left in place the first header never matches any
    // mapping, and the column silently goes unimported.
    const result = parseCsv("﻿Property,Unit\nAshgrove,Flat 2\n");
    expect(result.headers[0]).toBe("Property");
  });

  it("detects a semicolon delimiter", () => {
    const result = parseCsv("Property;Unit\nAshgrove;Flat 2\n");
    expect(result.delimiter).toBe(";");
    expect(result.rows[0]).toEqual(["Ashgrove", "Flat 2"]);
  });

  it("does not count delimiters inside quotes when detecting", () => {
    // Three commas inside one quoted header against two real semicolons: a
    // naive count picks the comma and the whole file parses as one column.
    const result = parseCsv('"Rent, fees, and charges";Tenant;Unit\na;b;c\n');
    expect(result.delimiter).toBe(";");
    expect(result.headers).toHaveLength(3);
  });

  it("keeps the final row when the file has no trailing newline", () => {
    const result = parseCsv("Property,Unit\nAshgrove,Flat 2");
    expect(result.rows).toEqual([["Ashgrove", "Flat 2"]]);
  });

  it("drops blank filler rows", () => {
    const result = parseCsv("Property,Unit\nAshgrove,Flat 2\n,\n\n");
    expect(result.rows).toEqual([["Ashgrove", "Flat 2"]]);
  });
});

describe("guessMapping", () => {
  it("matches headers by alias, case and spacing insensitively", () => {
    const mapping = guessMapping(["Property Name", "UNIT", "Tenant Name", "Rent Amount"]);
    expect(mapping.propertyName).toEqual({ source: "column", index: 0 });
    expect(mapping.unitLabel).toEqual({ source: "column", index: 1 });
    expect(mapping.tenantName).toEqual({ source: "column", index: 2 });
    expect(mapping.rentAmount).toEqual({ source: "column", index: 3 });
  });

  it("never assigns one column to two fields", () => {
    // 'Name' aliases to tenantName; nothing else may also claim column 0.
    const mapping = guessMapping(["Name", "Unit"]);
    const used = Object.values(mapping).map((source) =>
      source.source === "column" ? source.index : -1,
    );
    expect(new Set(used).size).toBe(used.length);
  });

  it("leaves unrecognised headers unmapped rather than guessing", () => {
    const mapping = guessMapping(["Ref", "Blob", "Xyz"]);
    expect(Object.keys(mapping)).toHaveLength(0);
  });

  it("covers every required column from a conventional export", () => {
    const headers = [
      "Property",
      "Unit",
      "Tenant",
      "Email",
      "Phone",
      "Rent",
      "Currency",
      "Cycle",
      "Start",
      "End",
    ];
    const mapping = guessMapping(headers);
    const required = IMPORT_COLUMNS.filter((column) => column.required);
    for (const column of required) {
      expect(mapping[column.key], `${column.label} should map`).toBeDefined();
    }
  });

  it("guesses nothing for a column the file does not have", () => {
    const mapping = guessMapping(["Property", "Unit", "Tenant", "Rent", "Start", "End"]);
    expect(mapping.rentCycle).toBeUndefined();
  });
});

describe("valueFor", () => {
  it("reads the mapped cell out of the row", () => {
    expect(valueFor({ source: "column", index: 1 }, ["a", " b ", "c"])).toBe("b");
  });

  it("returns the same constant whatever the row holds", () => {
    expect(valueFor({ source: "fixed", value: "monthly" }, ["a", "b"])).toBe("monthly");
    expect(valueFor({ source: "fixed", value: "monthly" }, [])).toBe("monthly");
  });

  it("is empty for an unmapped column, and for a cell past the end of a short row", () => {
    expect(valueFor(undefined, ["a"])).toBe("");
    expect(valueFor({ source: "column", index: 9 }, ["a"])).toBe("");
  });
});

describe("fixedOptionsFor", () => {
  it("offers the cycles for rent cycle, which is required and often absent", () => {
    const options = fixedOptionsFor("rentCycle").map((option) => option.value);
    expect(options).toEqual(["monthly", "quarterly", "biannual", "annual"]);
  });

  it("offers no constant for a column where one value across every row is wrong", () => {
    expect(fixedOptionsFor("tenantName")).toEqual([]);
    expect(fixedOptionsFor("unitLabel")).toEqual([]);
    expect(fixedOptionsFor("rentAmount")).toEqual([]);
  });
});
