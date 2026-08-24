/**
 * THE AI CONTRACT.
 *
 * This module holds no provider and makes no network call. It is the shared
 * vocabulary between the routes that gather facts and the Edge Function that
 * turns them into prose: the feature list, the per-organisation switch column
 * map, the fact shapes, and the two pieces of pure logic that must stay on this
 * side of the boundary.
 *
 * IT IMPORTS NOTHING, deliberately. Everything here is pure, so the money
 * formatting and the question parser can be unit-tested without a database, a
 * credential or a network — see __tests__/ai.test.ts.
 *
 * Three product rules are expressed as types rather than as guidance:
 *
 *   THE SUMMARY MUST NOT SCORE. `ApplicationSummaryFacts` carries what the
 *   summary may describe, and there is no field on it — or a column in
 *   `ai_drafts` — in which a rating, rank or recommendation could be put.
 *
 *   RENT IS AN AMOUNT PLUS A CYCLE. `formatRent` takes both and there is no
 *   overload that omits the cycle.
 *
 *   A PARSED FILTER IS ALWAYS A VISIBLE CHIP. `PortfolioFilter` carries its own
 *   `label`, so a condition applied to a query cannot exist without something
 *   on screen the reader can see and remove.
 */

export type AiFeature =
  | "draft_message"
  | "application_summary"
  | "maintenance_triage"
  | "explain_clause"
  | "portfolio_query"
  | "statement_notes"
  | "listing_description";

/** The column on `ai_settings` that switches each feature off per organisation. */
export const FEATURE_COLUMN: Record<AiFeature, string> = {
  draft_message: "draft_message",
  application_summary: "application_summary",
  maintenance_triage: "maintenance_triage",
  explain_clause: "explain_clause",
  portfolio_query: "portfolio_query",
  statement_notes: "statement_notes",
  listing_description: "listing_description",
};

export const DECISION_DISCLAIMER = "A person decides. This is a summary, not a recommendation.";

export type Currency = "NGN" | "USD";
export type RentCycle = "annual" | "biannual" | "quarterly" | "monthly";
export type Tone = "friendly" | "firm" | "final";
export type Language = "english" | "pidgin";
export type MessageChannel = "email" | "sms" | "whatsapp";

export interface AiResult {
  output: string;
  model: string;
  promptVersion: string;
  /** Set only by portfolio_query, which returns a filter set rather than prose. */
  filters?: PortfolioFilter[];
}

// --------------------------------------------------------------- money

const SYMBOL: Record<Currency, string> = { NGN: "₦", USD: "$" };

/**
 * Formats a decimal STRING for prose.
 *
 * The same boundary rule as the frontend's money.ts: parse at the point of
 * display, render, discard. Nothing here is summed — every total in a draft
 * arrives already added in `numeric` by the query that produced it.
 */
export function formatAmount(amount: string, currency: Currency): string {
  // The empty-string check is load-bearing, not defensive noise: Number("") is
  // 0, not NaN, so without it an absent amount renders as "₦0" — a confident,
  // wrong figure in a demand for money. An em dash is the honest answer.
  const parsed = amount.trim() === "" ? Number.NaN : Number(amount);
  if (!Number.isFinite(parsed)) return `${SYMBOL[currency]}—`;
  const digits = currency === "NGN" ? 0 : 2;
  return (
    SYMBOL[currency] +
    parsed.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
  );
}

const CYCLE_PHRASE: Record<RentCycle, string> = {
  annual: "per year",
  biannual: "every six months",
  quarterly: "per quarter",
  monthly: "per month",
};

/** Rent is an amount PLUS a cycle. A draft that says "your rent of ₦4,500,000"
 *  without saying "per year" is the single most misleading sentence this
 *  product could send a Lagos tenant. */
export function formatRent(amount: string, currency: Currency, cycle: RentCycle): string {
  return `${formatAmount(amount, currency)} ${CYCLE_PHRASE[cycle]}`;
}

// --------------------------------------------------------------- fact shapes

export interface ArrearsLine {
  label: string;
  dueOn: string | null;
  amount: string;
  outstanding: string;
  currency: Currency;
  daysLate: number;
}

export interface DraftMessageFacts {
  tenantName: string;
  organisationName: string;
  propertyName: string;
  unitLabel: string | null;
  rentAmount: string;
  rentCurrency: Currency;
  rentCycle: RentCycle;
  outstandingTotal: string;
  outstandingCurrency: Currency;
  lines: ArrearsLine[];
  /** Longest overdue line, in days. 0 when nothing is past its date yet. */
  worstDaysLate: number;
  agentName: string;
  payInstruction: string | null;
}

export interface ApplicationSummaryFacts {
  applicantName: string;
  propertyName: string;
  unitLabel: string | null;
  jurisdictionCode: string;
  rentAmount: string | null;
  rentCurrency: Currency | null;
  rentCycle: RentCycle | null;
  /** As stated by the applicant, always monthly, in their own currency. */
  monthlyIncome: string | null;
  incomeCurrency: Currency | null;
  employer: string | null;
  employmentYears: number | null;
  householdSize: number | null;
  identityOutcome: "pending" | "verified" | "not_verified" | "unavailable" | null;
  identityMatchedFields: string[];
  identityProvider: string | null;
  referenceGiven: boolean;
  referenceContact: string | null;
  coApplicants: string[];
  feeStatus: "not_required" | "pending" | "paid" | "waived";
  missingAnswers: string[];
  submittedOn: string | null;
}

export interface MaintenanceTriageFacts {
  title: string;
  reportedDescription: string;
  propertyName: string;
  unitLabel: string | null;
  photoCount: number;
  reportedByName: string | null;
  jurisdictionCode: string;
}

export interface TriageSuggestion {
  category: string;
  urgency: "low" | "normal" | "high" | "emergency";
  trade: string;
  faultDescription: string;
}

export interface ExplainClauseFacts {
  clause: string;
  documentTitle: string | null;
  jurisdictionCode: string | null;
}

export interface StatementNotesFacts {
  ownerName: string;
  propertyName: string | null;
  periodStart: string;
  periodEnd: string;
  income: string;
  expenses: string;
  managementFee: string;
  netDue: string;
  currency: Currency;
  reportingCurrency: Currency | null;
  reportingNetDue: string | null;
  fxRate: string | null;
  fxDate: string | null;
  workOrderCount: number;
  arrearsTotal: string | null;
  vacantUnits: number;
}

export interface ListingDescriptionFacts {
  propertyName: string;
  city: string | null;
  unitLabel: string;
  bedrooms: number | null;
  bathrooms: number | null;
  sizeSqm: number | null;
  amenities: string[];
  rentAmount: string | null;
  rentCurrency: Currency | null;
  rentCycle: RentCycle | null;
  jurisdictionCode: string;
  photoCount: number;
}

// --------------------------------------------------------------- portfolio query

/**
 * A parsed filter, returned to the browser as a removable chip AND used to
 * build the SQL. Both sides read the same object, so what the table shows can
 * never drift from what the chips claim it was filtered by.
 */
export interface PortfolioFilter {
  field:
    | "expiring_within_days"
    | "rent_min"
    | "rent_max"
    | "currency"
    | "rent_cycle"
    | "status"
    | "arrears_only"
    | "property_name"
    | "jurisdiction";
  label: string;
  value: string | number | boolean;
}

// --------------------------------------------------------------- provider

export type AiRequest =
  | {
      feature: "draft_message";
      facts: DraftMessageFacts;
      tone: Tone;
      language: Language;
      channel: MessageChannel;
    }
  | { feature: "application_summary"; facts: ApplicationSummaryFacts }
  | { feature: "maintenance_triage"; facts: MaintenanceTriageFacts }
  | { feature: "explain_clause"; facts: ExplainClauseFacts }
  | { feature: "statement_notes"; facts: StatementNotesFacts }
  | { feature: "listing_description"; facts: ListingDescriptionFacts }
  | { feature: "portfolio_query"; question: string };

export interface AiProvider {
  readonly name: string;
  generate(request: AiRequest): Promise<AiResult>;
  /** Exposed separately because triage returns fields, not prose. */
  triage(facts: MaintenanceTriageFacts): Promise<TriageSuggestion & { model: string }>;
}

/** Spelled-out counts the expiry parser accepts alongside digits. */
const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
};

function capitalise(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Turns a plain-language question into filters.
 *
 * PARSED HERE, NOT BY THE MODEL, and that is the point: the filters become both
 * the removable chips on screen and the WHERE clause, from one object, so what
 * the table contains can never drift from what the chips claim it was filtered
 * by. The parse is deliberately conservative — anything it does not recognise
 * is simply not filtered on, so an odd question returns a broad table rather
 * than an empty one narrowed by an invisible condition.
 */
export function parsePortfolioQuestion(question: string): PortfolioFilter[] {
  const text = question.toLowerCase();
  const filters: PortfolioFilter[] = [];

  // Expiry window: "expire in 90 days", "expiring within 3 months",
  // "up for renewal next month".
  const dayMatch = /(?:expir\w*|renew\w*|end\w*)[^.]{0,24}?(\d{1,4})\s*days?/.exec(text);
  const monthMatch =
    /(?:expir\w*|renew\w*|end\w*)[^.]{0,24}?(\d{1,2}|one|two|three|four|six|twelve)\s*months?/.exec(
      text,
    );

  if (dayMatch?.[1]) {
    const days = Number(dayMatch[1]);
    filters.push({
      field: "expiring_within_days",
      label: `Expiring within ${days} days`,
      value: days,
    });
  } else if (monthMatch?.[1]) {
    const raw = monthMatch[1];
    const months = NUMBER_WORDS[raw] ?? Number(raw);
    if (Number.isFinite(months)) {
      const days = months * 30;
      filters.push({
        field: "expiring_within_days",
        label: `Expiring within ${months} month${months === 1 ? "" : "s"}`,
        value: days,
      });
    }
  } else if (/\bexpir\w*|renew\w*\b/.test(text)) {
    // Asked about expiry without a window. 120 days is the product's own
    // horizon — the dashboard and the rent timeline both use it — so it is the
    // honest default, and it is labelled so the reader can remove it.
    filters.push({ field: "expiring_within_days", label: "Expiring within 120 days", value: 120 });
  }

  // Rent thresholds. "above ₦3m", "over 3 million naira", "more than $2,500",
  // "under ₦1.5m".
  for (const [pattern, field, word] of [
    [
      /(?:above|over|more than|greater than|\bfrom\b|at least|>)\s*([₦$]?\s*[\d.,]+\s*(?:m|million|k|thousand)?)/g,
      "rent_min",
      "above",
    ],
    [
      /(?:below|under|less than|at most|cheaper than|<)\s*([₦$]?\s*[\d.,]+\s*(?:m|million|k|thousand)?)/g,
      "rent_max",
      "below",
    ],
  ] as const) {
    for (const match of text.matchAll(pattern)) {
      const raw = match[1];
      if (!raw) continue;
      const amount = parseAmount(raw);
      if (amount === null) continue;
      const currency: Currency | null = raw.includes("₦")
        ? "NGN"
        : raw.includes("$")
          ? "USD"
          : null;
      filters.push({
        field,
        label: `Rent ${word} ${currency ? formatAmount(String(amount), currency) : amount.toLocaleString("en-US")}`,
        value: amount,
      });
      if (currency && !filters.some((filter) => filter.field === "currency")) {
        filters.push({ field: "currency", label: `In ${currency}`, value: currency });
      }
      break; // one threshold per direction
    }
  }

  // Currency named without a figure.
  if (!filters.some((filter) => filter.field === "currency")) {
    if (/\bnaira|ngn|₦\b/.test(text)) {
      filters.push({ field: "currency", label: "In NGN", value: "NGN" });
    } else if (/\bdollars?|usd\b/.test(text)) {
      filters.push({ field: "currency", label: "In USD", value: "USD" });
    }
  }

  // Rent cycle.
  for (const [pattern, cycle] of [
    [/\bannual(ly)?|per year|yearly\b/, "annual"],
    [/\bbiannual|six.month|6.month\b/, "biannual"],
    [/\bquarterly|per quarter\b/, "quarterly"],
    [/\bmonthly|per month\b/, "monthly"],
  ] as const) {
    if (pattern.test(text)) {
      filters.push({ field: "rent_cycle", label: `${capitalise(cycle)} rent`, value: cycle });
      break;
    }
  }

  // Arrears.
  if (/\b(arrears|owing|owe|owes|behind|unpaid|overdue|late)\b/.test(text)) {
    filters.push({ field: "arrears_only", label: "With money owed", value: true });
  }

  // Status.
  if (/\bactive\b/.test(text)) {
    filters.push({ field: "status", label: "Active tenancies", value: "active" });
  } else if (/\bended|expired|past\b/.test(text)) {
    filters.push({ field: "status", label: "Ended tenancies", value: "ended" });
  }

  // Jurisdiction by common name.
  for (const [pattern, code, label] of [
    [/\blagos\b/, "NG-LA", "Lagos"],
    [/\babuja|fct\b/, "NG-FCT", "Abuja (FCT)"],
    [/\btexas|houston|dallas|austin\b/, "US-TX", "Texas"],
    [/\bflorida|miami|orlando|tampa\b/, "US-FL", "Florida"],
    [/\bcalifornia|los angeles|san francisco\b/, "US-CA", "California"],
  ] as const) {
    if (pattern.test(text)) {
      filters.push({ field: "jurisdiction", label, value: code });
      break;
    }
  }

  return filters;
}

/** "₦3m" -> 3000000, "2,500" -> 2500, "1.5 million" -> 1500000. */
function parseAmount(raw: string): number | null {
  const cleaned = raw.replace(/[₦$,\s]/g, "").toLowerCase();
  const match = /^([\d.]+)(m|million|k|thousand)?$/.exec(cleaned);
  if (!match?.[1]) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;
  const suffix = match[2];
  if (suffix === "m" || suffix === "million") return base * 1_000_000;
  if (suffix === "k" || suffix === "thousand") return base * 1_000;
  return base;
}
