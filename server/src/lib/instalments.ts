import type { Queryable } from "./db.js";

export const DISPLAY_SCALE: Record<string, number> = { NGN: 0, USD: 2 };

export function scaleFor(currency: string): number {
  return DISPLAY_SCALE[currency] ?? 2;
}

export function hasFinerPrecision(amount: string, currency: string): boolean {
  const fraction = amount.split(".")[1] ?? "";
  return fraction.replace(/0+$/, "").length > scaleFor(currency);
}

export function precisionMessage(label: string, currency: string): string {
  return currency === "NGN"
    ? `${label} must be in whole naira. Kobo are not shown anywhere in the product, so a figure carrying them would display differently from what is owed.`
    : `${label} can have at most 2 decimal places.`;
}

export interface InstalmentSplit {
  each: string;
  last: string;
}

export async function splitInstalments(
  client: Queryable,
  price: string,
  deposit: string,
  count: number,
  currency: string,
): Promise<InstalmentSplit> {
  const { rows } = await client.query<InstalmentSplit>(
    `select round(($2::numeric - $1::numeric) / $3::int, $4::int)::text as each,
            (($2::numeric - $1::numeric)
              - round(($2::numeric - $1::numeric) / $3::int, $4::int) * ($3::int - 1))::text as last`,
    [deposit, price, count, scaleFor(currency)],
  );
  const split = rows[0];
  if (!split) throw new Error("Could not compute the instalment split.");
  return split;
}
