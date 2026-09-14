/**
 * A CSV parser, in the browser, on purpose.
 *
 * The file is parsed here rather than uploaded and parsed on the server so that
 * the preview the user looks at is built from the very bytes they chose —
 * encodings, delimiters and Excel's quoting included. A second parser on the
 * server would be a second thing to keep in step with this one, and the two
 * disagreeing is exactly how a preview stops being trustworthy.
 *
 * Deliberately small. This handles what spreadsheet software actually emits —
 * quoted fields, embedded commas, doubled quotes, CRLF, a BOM, and semicolons
 * for the European locales that use them — and nothing more exotic.
 */

export interface ParsedCsv {
  headers: string[];
  rows: string[][];
  /** What the delimiter turned out to be, so the UI can say. */
  delimiter: string;
}

/**
 * Guesses the delimiter from the header line.
 *
 * Counts candidates OUTSIDE quotes: a header like `"Rent, annual";Tenant` has
 * more commas than semicolons but is plainly semicolon-delimited, and counting
 * naively gets it backwards.
 */
function detectDelimiter(line: string): string {
  const candidates = [",", ";", "\t", "|"];
  let best = ",";
  let bestCount = 0;

  for (const candidate of candidates) {
    let count = 0;
    let inQuotes = false;

    for (let i = 0; i < line.length; i += 1) {
      const char = line[i];
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === candidate && !inQuotes) {
        count += 1;
      }
    }

    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }

  return best;
}

/**
 * Splits the whole text into rows of fields.
 *
 * One pass, character by character, because a newline inside a quoted field is
 * a legitimate part of that field — splitting on newlines first and repairing
 * afterwards is where naive parsers break on an address column.
 */
function splitRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"') {
        // A doubled quote inside a quoted field is one literal quote.
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }

  // Whatever is left when the text ends is the last field of the last row —
  // files routinely lack a trailing newline.
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

export function parseCsv(text: string): ParsedCsv {
  // Excel writes a UTF-8 BOM. Left in place it becomes part of the first
  // header, and every column mapping against that header silently misses.
  const cleaned = text.replace(/^\uFEFF/, "");

  const firstLineEnd = cleaned.indexOf("\n");
  const headerLine = firstLineEnd === -1 ? cleaned : cleaned.slice(0, firstLineEnd);
  const delimiter = detectDelimiter(headerLine);

  const all = splitRows(cleaned, delimiter);
  const [headerRow, ...dataRows] = all;

  const headers = (headerRow ?? []).map((header) => header.trim());

  // A row of nothing but empty cells is what a stray trailing newline or a
  // spreadsheet's blank filler row produces. It is not data.
  const rows = dataRows.filter((row) => row.some((cell) => cell.trim() !== ""));

  return { headers, rows, delimiter };
}

/** The columns an import understands, and how to recognise them in a header. */
export const IMPORT_COLUMNS = [
  {
    key: "propertyName",
    label: "Property",
    required: true,
    aliases: ["property", "building", "propertyname", "property name"],
  },
  {
    key: "unitLabel",
    label: "Unit",
    required: true,
    aliases: ["unit", "flat", "apartment", "unitlabel", "unit label", "unit no", "unit number"],
  },
  {
    key: "tenantName",
    label: "Tenant name",
    required: true,
    aliases: ["tenant", "name", "tenantname", "tenant name", "occupier"],
  },
  {
    key: "tenantEmail",
    label: "Tenant email",
    required: false,
    aliases: ["email", "tenantemail", "tenant email", "e-mail"],
  },
  {
    key: "tenantPhone",
    label: "Tenant phone",
    required: false,
    aliases: ["phone", "mobile", "tenantphone", "tenant phone", "telephone", "msisdn"],
  },
  {
    key: "rentAmount",
    label: "Rent",
    required: true,
    aliases: ["rent", "rentamount", "rent amount", "amount"],
  },
  {
    key: "rentCurrency",
    label: "Currency",
    required: false,
    aliases: ["currency", "rentcurrency", "rent currency", "ccy"],
    /**
     * THE VALUES THIS COLUMN CAN BE SET TO FOR EVERY ROW AT ONCE.
     *
     * A spreadsheet exported from one agency's system usually holds one
     * currency and one rent cycle throughout, so the column recording them was
     * never written down — everybody involved already knew. The import then
     * refused the file for a required field it had no way to be told, and the
     * only route through was to pad the CSV with a column of sixty identical
     * cells. Offering the constant directly is the honest version of that
     * workaround.
     */
    fixedOptions: [
      { value: "NGN", label: "NGN — Nigerian naira" },
      { value: "USD", label: "USD — US dollar" },
    ],
  },
  {
    key: "rentCycle",
    label: "Rent cycle",
    required: true,
    aliases: ["cycle", "rentcycle", "rent cycle", "frequency", "period"],
    fixedOptions: [
      { value: "monthly", label: "Monthly" },
      { value: "quarterly", label: "Quarterly" },
      { value: "biannual", label: "Every six months" },
      { value: "annual", label: "Annually" },
    ],
  },
  {
    key: "startDate",
    label: "Start date",
    required: true,
    aliases: ["start", "startdate", "start date", "from", "commencement"],
  },
  {
    key: "endDate",
    label: "End date",
    required: true,
    aliases: ["end", "enddate", "end date", "to", "expiry", "expires"],
  },
] as const;

export type ImportColumnKey = (typeof IMPORT_COLUMNS)[number]["key"];

export type ColumnSource = { source: "column"; index: number } | { source: "fixed"; value: string };

export type ImportMapping = Partial<Record<ImportColumnKey, ColumnSource>>;

export function valueFor(source: ColumnSource | undefined, cells: readonly string[]): string {
  if (!source) return "";
  if (source.source === "fixed") return source.value.trim();
  return (cells[source.index] ?? "").trim();
}

export function fixedOptionsFor(
  key: ImportColumnKey,
): ReadonlyArray<{ value: string; label: string }> {
  const column = IMPORT_COLUMNS.find((entry) => entry.key === key);
  if (!column || !("fixedOptions" in column)) return [];
  return column.fixedOptions;
}

/**
 * Guesses which spreadsheet column is which.
 *
 * A first pass at the mapping, never the final word — the interface shows every
 * guess and lets each one be changed, because a column called "Amount" might be
 * the rent or might be the deposit and only the person with the file knows.
 */
export function guessMapping(headers: string[]): ImportMapping {
  const mapping: ImportMapping = {};
  const taken = new Set<number>();

  for (const column of IMPORT_COLUMNS) {
    const index = headers.findIndex((header, position) => {
      if (taken.has(position)) return false;
      const normalised = header.trim().toLowerCase();
      return (
        normalised === column.key.toLowerCase() || column.aliases.includes(normalised as never)
      );
    });

    if (index !== -1) {
      mapping[column.key] = { source: "column", index };
      taken.add(index);
    }
  }

  return mapping;
}
