import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser, type Queryable } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission } from "../../lib/access.js";
import { unprocessable } from "../../lib/errors.js";
import { buildRentSchedule } from "../../lib/fees.js";

/**
 * BULK IMPORT.
 *
 * An agency arriving with 60 tenancies in a spreadsheet will not key them in
 * one at a time, and a product that makes them try is a product they abandon on
 * day one. This is the migration path.
 *
 * THE DESIGN RULE THAT MATTERS: PREVIEW IS A DRY RUN OF THE REAL THING.
 * `/preview` and `/commit` share one resolver, so what the preview reports —
 * every match, every warning, every refusal — is exactly what the commit will
 * do. A preview that validates differently from the write is worse than no
 * preview: it earns trust it has not got.
 *
 * NOTHING IS PARTIALLY IMPORTED. The commit runs inside one transaction, so a
 * file with a bad row on line 40 leaves the database untouched rather than
 * half-loaded. Recovering from a half-import means knowing which rows landed,
 * which is exactly what nobody has after an import goes wrong.
 *
 * ROWS ARE MATCHED, NOT DUPLICATED. A property named in twelve rows is
 * resolved once. A person who already exists is reused — the same `parties` row
 * an application would have created, because ONE PERSON RECORD THROUGHOUT is
 * not suspended just because the data arrived by spreadsheet.
 *
 * THE PARSER IS NOT HERE. The browser parses the file and posts rows as JSON.
 * Encoding, delimiters, BOMs and Excel's quoting are a client problem, and
 * solving them here would mean a second parser to keep in step with the one
 * that produced the preview the user actually looked at.
 */

const params = z.object({ organisationId: z.string().uuid() });

const RENT_CYCLES = ["annual", "biannual", "quarterly", "monthly"] as const;

/**
 * One row from the spreadsheet, already mapped to our column names.
 *
 * Everything is a string because that is what a CSV holds. Coercion and its
 * failures are part of what the preview reports.
 */
const importRow = z.object({
  /** The caller's own row number, echoed back so warnings can be located. */
  rowNumber: z.number().int().min(1),
  propertyName: z.string().max(200).optional(),
  addressLine: z.string().max(300).optional(),
  city: z.string().max(120).optional(),
  region: z.string().max(120).optional(),
  unitLabel: z.string().max(80).optional(),
  tenantName: z.string().max(200).optional(),
  tenantEmail: z.string().max(320).optional(),
  tenantPhone: z.string().max(40).optional(),
  rentAmount: z.string().max(40).optional(),
  rentCurrency: z.string().max(10).optional(),
  rentCycle: z.string().max(20).optional(),
  startDate: z.string().max(20).optional(),
  endDate: z.string().max(20).optional(),
  /** The PDF's filename as written in the spreadsheet, for matching. */
  agreementFile: z.string().max(300).optional(),
  /**
   * Storage path of the already-uploaded agreement.
   *
   * The browser uploads the PDFs before committing, so this service never
   * handles file bytes — the same split every other upload in the product
   * uses. Present only on commit; preview reports the match by filename.
   */
  agreementStoragePath: z.string().max(400).optional(),
});

type ImportRow = z.infer<typeof importRow>;

type Severity = "error" | "warning";

interface Issue {
  rowNumber: number;
  field: string;
  severity: Severity;
  message: string;
}

interface ResolvedRow {
  rowNumber: number;
  propertyId: string | null;
  propertyName: string;
  addressLine: string | null;
  city: string | null;
  region: string | null;
  unitId: string | null;
  unitLabel: string;
  partyId: string | null;
  tenantName: string;
  tenantEmail: string | null;
  tenantPhone: string | null;
  rentAmount: string;
  rentCurrency: "NGN" | "USD";
  rentCycle: (typeof RENT_CYCLES)[number];
  startDate: string;
  endDate: string;
  /** The agreement named by this row, if any, and whether a file matched it. */
  agreementFile: string | null;
  agreementMatched: boolean;
  /** What committing this row would do, per entity. */
  actions: {
    property: "match" | "create" | "blocked";
    unit: "match" | "create" | "blocked";
    party: "match" | "create" | "blocked";
    tenancy: "create" | "blocked";
  };
}

/** '₦4,500,000' / '4500000.00' -> '4500000.00'. Null when unparseable. */
function parseMoney(raw: string): string | null {
  const cleaned = raw.replace(/[₦$,\s]/g, "");
  if (!/^\d+(\.\d{1,4})?$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * Accepts the date shapes a spreadsheet actually produces.
 *
 * ISO is unambiguous. `dd/mm/yyyy` is assumed for slashed dates because both
 * markets this product serves write day-first — and getting that wrong silently
 * turns 03/04 into the wrong month, which is why an ambiguous value that could
 * be either is flagged rather than guessed.
 */
function parseDate(raw: string): { value: string | null; ambiguous: boolean } {
  const trimmed = raw.trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return { value: trimmed, ambiguous: false };

  const slashed = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (slashed) {
    const [, a, b, year] = slashed;
    const day = Number(a);
    const month = Number(b);
    if (day < 1 || day > 31 || month < 1 || month > 12) return { value: null, ambiguous: false };

    const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    // Both under 13 means dd/mm and mm/dd are both readable. Day-first is
    // assumed, and the reader is told so rather than left to find out.
    return { value: iso, ambiguous: day <= 12 && month <= 12 };
  }

  return { value: null, ambiguous: false };
}

function normaliseCurrency(raw: string | undefined): "NGN" | "USD" | null {
  const value = (raw ?? "").trim().toUpperCase();
  if (value === "NGN" || value === "₦" || value === "NAIRA") return "NGN";
  if (value === "USD" || value === "$" || value === "DOLLAR" || value === "DOLLARS") return "USD";
  return null;
}

function normaliseCycle(raw: string | undefined): (typeof RENT_CYCLES)[number] | null {
  const value = (raw ?? "").trim().toLowerCase().replace(/[\s-]/g, "");
  if (value === "annual" || value === "yearly" || value === "peryear") return "annual";
  if (value === "biannual" || value === "sixmonthly" || value === "halfyearly") return "biannual";
  if (value === "quarterly" || value === "perquarter") return "quarterly";
  if (value === "monthly" || value === "permonth") return "monthly";
  return null;
}

/**
 * Resolves every row against what is already in the database.
 *
 * THE ONE FUNCTION BOTH PREVIEW AND COMMIT USE. Preview reports what it found;
 * commit acts on it. They cannot disagree because there is nothing to keep in
 * step.
 */
async function resolveRows(
  client: Queryable,
  rows: ImportRow[],
  defaultJurisdiction: string | null,
): Promise<{ resolved: ResolvedRow[]; issues: Issue[] }> {
  const issues: Issue[] = [];
  const resolved: ResolvedRow[] = [];

  // Everything already on file, read once. Sixty rows each doing their own
  // lookups is sixty round trips for data that does not change mid-import.
  const { rows: properties } = await client.query<{
    id: string;
    name: string;
    jurisdiction_code: string;
  }>(`select id, name, jurisdiction_code from public.properties where archived_at is null`);

  const { rows: units } = await client.query<{
    id: string;
    property_id: string;
    label: string;
  }>(`select id, property_id, label from public.units where archived_at is null`);

  const { rows: parties } = await client.query<{
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
  }>(`select id, name, email::text as email, phone from public.parties`);

  const key = (value: string) => value.trim().toLowerCase();

  const propertyByName = new Map(properties.map((p) => [key(p.name), p]));
  const unitByKey = new Map(units.map((u) => [`${u.property_id}::${key(u.label)}`, u]));
  const partyByEmail = new Map(
    parties.filter((p) => p.email).map((p) => [key(p.email as string), p]),
  );
  const partyByPhone = new Map(
    parties.filter((p) => p.phone).map((p) => [(p.phone as string).replace(/\D/g, ""), p]),
  );

  // Names created earlier in this same file, so twelve rows naming one new
  // property produce one property rather than twelve.
  const pendingProperties = new Set<string>();
  const pendingUnits = new Set<string>();
  const pendingParties = new Set<string>();

  for (const row of rows) {
    const fail = (field: string, message: string) =>
      issues.push({ rowNumber: row.rowNumber, field, severity: "error", message });
    const warn = (field: string, message: string) =>
      issues.push({ rowNumber: row.rowNumber, field, severity: "warning", message });

    const propertyName = (row.propertyName ?? "").trim();
    const unitLabel = (row.unitLabel ?? "").trim();
    const tenantName = (row.tenantName ?? "").trim();
    const email = (row.tenantEmail ?? "").trim();
    const phone = (row.tenantPhone ?? "").trim();

    if (!propertyName) fail("propertyName", "A property name is required.");
    if (!unitLabel) fail("unitLabel", "A unit label is required.");
    if (!tenantName) fail("tenantName", "A tenant name is required.");
    if (!email && !phone) {
      fail(
        "tenantEmail",
        "An email address or a phone number is required — without one this person cannot be sent a receipt or a notice.",
      );
    }

    const amount = parseMoney(row.rentAmount ?? "");
    if (!amount) fail("rentAmount", `Could not read "${row.rentAmount ?? ""}" as an amount.`);

    const existingProperty = propertyByName.get(key(propertyName));

    // The currency follows the property's jurisdiction when the file omits it,
    // which is right far more often than any global default could be.
    let currency = normaliseCurrency(row.rentCurrency);
    if (!currency) {
      const jurisdiction = existingProperty?.jurisdiction_code ?? defaultJurisdiction;
      if (jurisdiction) {
        currency = jurisdiction.startsWith("NG") ? "NGN" : "USD";
        warn(
          "rentCurrency",
          `No currency given; assumed ${currency} from the property's jurisdiction.`,
        );
      } else {
        fail("rentCurrency", "No currency given and none could be inferred.");
      }
    }

    const cycle = normaliseCycle(row.rentCycle);
    if (!cycle) {
      fail(
        "rentCycle",
        `Could not read "${row.rentCycle ?? ""}" as a rent cycle. Use annual, biannual, quarterly or monthly.`,
      );
    }

    const start = parseDate(row.startDate ?? "");
    const end = parseDate(row.endDate ?? "");
    if (!start.value) fail("startDate", `Could not read "${row.startDate ?? ""}" as a date.`);
    if (!end.value) fail("endDate", `Could not read "${row.endDate ?? ""}" as a date.`);
    if (start.ambiguous || end.ambiguous) {
      warn("startDate", "Date read as day/month. Check it if your file is month-first.");
    }
    if (start.value && end.value && end.value <= start.value) {
      fail("endDate", "The tenancy ends on or before it starts.");
    }

    const addressLine = (row.addressLine ?? "").trim();
    const city = (row.city ?? "").trim();
    const region = (row.region ?? "").trim();

    if (propertyName && !existingProperty && !addressLine) {
      warn(
        "addressLine",
        `"${propertyName}" will be created without an address. Add one to the file, or fill it in afterwards — notices and agreements print it.`,
      );
    }

    // A property this import would create needs somewhere to put it.
    if (propertyName && !existingProperty && !defaultJurisdiction) {
      fail(
        "propertyName",
        `"${propertyName}" is not on file, and no jurisdiction was chosen for new properties.`,
      );
    }

    const existingUnit = existingProperty
      ? unitByKey.get(`${existingProperty.id}::${key(unitLabel)}`)
      : undefined;

    // Matching a person: email first, then phone. Never by name — two tenants
    // called Ade Bello are two people, and merging them would put one person's
    // rent on another's ledger.
    const existingParty =
      (email ? partyByEmail.get(key(email)) : undefined) ??
      (phone ? partyByPhone.get(phone.replace(/\D/g, "")) : undefined);

    if (!existingParty && !email && phone) {
      warn("tenantPhone", "Matched on phone only. Check this is not an existing tenant.");
    }

    // A unit that already exists and is already let is the one genuinely
    // dangerous case: importing over it would produce two live tenancies on one
    // unit, and the product would then disagree with itself about who lives
    // there.
    let unitBlocked = false;
    if (existingUnit) {
      const { rows: live } = await client.query<{ count: number }>(
        `
        select count(*)::int as count from public.tenancies
        where unit_id = $1 and status in ('active', 'expiring', 'pending_signature')
        `,
        [existingUnit.id],
      );
      if ((live[0]?.count ?? 0) > 0) {
        unitBlocked = true;
        fail(
          "unitLabel",
          `${unitLabel} at ${propertyName} already has a live tenancy. End it first, or remove this row.`,
        );
      }
    }

    const rowIssues = issues.filter((issue) => issue.rowNumber === row.rowNumber);
    const blocked = rowIssues.some((issue) => issue.severity === "error");

    const propertyKey = key(propertyName);
    const unitKeyed = `${propertyKey}::${key(unitLabel)}`;
    const partyKeyed = key(email || phone || tenantName);

    resolved.push({
      rowNumber: row.rowNumber,
      propertyId: existingProperty?.id ?? null,
      propertyName,
      addressLine: addressLine || null,
      city: city || null,
      region: region || null,
      unitId: existingUnit?.id ?? null,
      unitLabel,
      partyId: existingParty?.id ?? null,
      tenantName,
      tenantEmail: email || null,
      tenantPhone: phone || null,
      rentAmount: amount ?? "0",
      rentCurrency: currency ?? "NGN",
      rentCycle: cycle ?? "annual",
      startDate: start.value ?? "",
      endDate: end.value ?? "",
      agreementFile: (row.agreementFile ?? "").trim() || null,
      // On preview the browser has not uploaded anything yet, so a match is
      // reported from the filename alone; on commit the path proves it.
      agreementMatched: Boolean(row.agreementStoragePath),
      actions: {
        property: blocked
          ? "blocked"
          : existingProperty || pendingProperties.has(propertyKey)
            ? "match"
            : "create",
        unit:
          blocked || unitBlocked
            ? "blocked"
            : existingUnit || pendingUnits.has(unitKeyed)
              ? "match"
              : "create",
        party: blocked
          ? "blocked"
          : existingParty || pendingParties.has(partyKeyed)
            ? "match"
            : "create",
        tenancy: blocked ? "blocked" : "create",
      },
    });

    if (!blocked) {
      pendingProperties.add(propertyKey);
      pendingUnits.add(unitKeyed);
      pendingParties.add(partyKeyed);
    }
  }

  return { resolved, issues };
}

export async function importRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  const body = z.object({
    rows: z.array(importRow).min(1).max(1000),
    /** Where properties this import creates will live. */
    jurisdictionCode: z.string().max(10).optional(),
    /**
     * WHETHER RENT FOR ALREADY-ELAPSED PERIODS IS STILL OWED.
     *
     * An agency migrating in has, in the ordinary case, already collected the
     * rent for periods that have finished — through a bank account, a
     * spreadsheet, or the system they are leaving. Raising those periods as
     * live arrears would hand them a fabricated debt on day one and put a
     * number on the dashboard no tenant actually owes.
     *
     * So elapsed periods are raised and immediately written off as settled
     * before migration: the ledger is complete and auditable, and the arrears
     * figure is true. An agency that genuinely IS owed the history sets this,
     * and every elapsed period lands as an open balance instead.
     */
    elapsedRentOutstanding: z.boolean().optional().default(false),
  });

  /**
   * What would happen, without doing it.
   *
   * Read-only by construction — `readAsUser` marks the transaction read only,
   * so a stray write in this path fails loudly rather than committing.
   */
  app.post(
    "/organisations/:organisationId/import/tenancies/preview",
    {
      schema: {
        params,
        body,
        response: {
          200: z.object({
            rows: z.array(z.any()),
            issues: z.array(z.any()),
            summary: z.object({
              total: z.number(),
              ready: z.number(),
              blocked: z.number(),
              propertiesToCreate: z.number(),
              unitsToCreate: z.number(),
              peopleToCreate: z.number(),
              agreementsNamed: z.number(),
            }),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "tenancy.create");

        const { resolved, issues } = await resolveRows(
          client,
          input.rows,
          input.jurisdictionCode ?? null,
        );

        const ready = resolved.filter((row) => row.actions.tenancy !== "blocked");

        return {
          rows: resolved,
          issues,
          summary: {
            total: resolved.length,
            ready: ready.length,
            blocked: resolved.length - ready.length,
            propertiesToCreate: ready.filter((row) => row.actions.property === "create").length,
            unitsToCreate: ready.filter((row) => row.actions.unit === "create").length,
            peopleToCreate: ready.filter((row) => row.actions.party === "create").length,
            // How many rows name a PDF. The browser reports which of those it
            // actually found a file for; the server only knows what was asked.
            agreementsNamed: ready.filter((row) => row.agreementFile !== null).length,
          },
        };
      });
    },
  );

  /**
   * Does it.
   *
   * ALL OR NOTHING. One transaction: a failure on row 40 leaves nothing behind.
   * Recovering from a half-import means knowing which rows landed, and nobody
   * has that after an import goes wrong.
   *
   * Refused outright if ANY row is blocked, rather than importing the good ones
   * — an agency told "48 of 60 imported" now has to work out which twelve, from
   * a spreadsheet they have already stopped looking at.
   */
  app.post(
    "/organisations/:organisationId/import/tenancies/commit",
    {
      schema: {
        params,
        body,
        response: {
          200: z.object({
            created: z.object({
              properties: z.number(),
              units: z.number(),
              people: z.number(),
              tenancies: z.number(),
              agreements: z.number(),
              charges: z.number(),
              chargesSettledOnMigration: z.number(),
            }),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "tenancy.create");
        requirePermission(context, "property.create");

        // Resolved again inside the write transaction rather than trusting a
        // preview the browser is holding. Between the two calls somebody else
        // may have let one of these units.
        const { resolved, issues } = await resolveRows(
          client,
          input.rows,
          input.jurisdictionCode ?? null,
        );

        const errors = issues.filter((issue) => issue.severity === "error");
        if (errors.length > 0) {
          throw unprocessable(
            `${errors.length} row${errors.length === 1 ? "" : "s"} cannot be imported. Fix the file and preview it again.`,
            { issues: errors.slice(0, 20) },
          );
        }

        const created = {
          properties: 0,
          units: 0,
          people: 0,
          tenancies: 0,
          agreements: 0,
          charges: 0,
          chargesSettledOnMigration: 0,
        };

        /**
         * Today, ACCORDING TO POSTGRES.
         *
         * charge_balances decides overdue against `current_date`, so the cutoff
         * for "this period has already elapsed" must come from the same clock.
         * Taking it from the Node process instead would put the two a day out
         * whenever the API host and the database disagree about the date — and
         * a period settled on one side of midnight and judged on the other is
         * exactly the boundary an import lands on.
         */
        const { rows: clock } = await client.query<{ today: string }>(
          "select current_date::text as today",
        );
        const today = clock[0]?.today ?? new Date().toISOString().slice(0, 10);

        // Resolved within the loop as rows create things later rows reuse.
        const propertyIds = new Map<string, string>();
        const unitIds = new Map<string, string>();
        const partyIds = new Map<string, string>();
        const key = (value: string) => value.trim().toLowerCase();

        for (const row of resolved) {
          const propertyKey = key(row.propertyName);
          let propertyId = row.propertyId ?? propertyIds.get(propertyKey) ?? null;

          if (!propertyId) {
            const slug = `${
              propertyKey
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-+|-+$/g, "")
                .slice(0, 50) || "property"
            }-${Math.random().toString(36).slice(2, 7)}`;

            const { rows: inserted } = await client.query<{ id: string }>(
              `
              insert into public.properties
                (organisation_id, jurisdiction_code, name, address_line, city, region,
                 property_type, application_slug)
              values ($1, $2, $3, $4, $5, $6, 'apartment_block', $7)
              returning id
              `,
              [
                organisationId,
                input.jurisdictionCode,
                row.propertyName,
                // The columns are NOT NULL, so something has to go in. A
                // placeholder that reads as a placeholder is better than a
                // blank that looks like data — an agent scanning the property
                // list can see at a glance which imports still need finishing.
                row.addressLine ?? "Address not imported",
                row.city ?? "—",
                row.region ?? "—",
                slug,
              ],
            );
            propertyId = inserted[0]?.id as string;
            propertyIds.set(propertyKey, propertyId);
            created.properties += 1;
          }

          const unitKeyed = `${propertyId}::${key(row.unitLabel)}`;
          let unitId = row.unitId ?? unitIds.get(unitKeyed) ?? null;

          if (!unitId) {
            const { rows: inserted } = await client.query<{ id: string }>(
              `
              insert into public.units
                (organisation_id, property_id, label, market_rent_amount,
                 market_rent_currency, rent_cycle, status)
              values ($1, $2, $3, $4, $5::public.currency_code, $6::public.rent_cycle, 'occupied')
              returning id
              `,
              [
                organisationId,
                propertyId,
                row.unitLabel,
                row.rentAmount,
                row.rentCurrency,
                row.rentCycle,
              ],
            );
            unitId = inserted[0]?.id as string;
            unitIds.set(unitKeyed, unitId);
            created.units += 1;
          }

          const partyKeyed = key(row.tenantEmail || row.tenantPhone || row.tenantName);
          let partyId = row.partyId ?? partyIds.get(partyKeyed) ?? null;

          if (!partyId) {
            const { rows: inserted } = await client.query<{ id: string }>(
              `
              insert into public.parties
                (organisation_id, name, email, phone, stage)
              values ($1, $2, $3::extensions.citext, $4, 'tenant')
              returning id
              `,
              [organisationId, row.tenantName, row.tenantEmail, row.tenantPhone],
            );
            partyId = inserted[0]?.id as string;
            partyIds.set(partyKeyed, partyId);
            created.people += 1;
          }

          const { rows: tenancyRows } = await client.query<{ id: string }>(
            `
            insert into public.tenancies
              (organisation_id, property_id, unit_id, party_id,
               rent_amount, rent_currency, rent_cycle, start_date, end_date, status)
            values ($1, $2, $3, $4, $5, $6::public.currency_code, $7::public.rent_cycle,
                    $8::date, $9::date,
                    -- Imported history is not necessarily current. A term that
                    -- has already ended is imported as ended rather than
                    -- resurrected as active.
                    case when $9::date < current_date then 'ended'::public.tenancy_status
                         else 'active'::public.tenancy_status end)
            returning id
            `,
            [
              organisationId,
              propertyId,
              unitId,
              partyId,
              row.rentAmount,
              row.rentCurrency,
              row.rentCycle,
              row.startDate,
              row.endDate,
            ],
          );
          created.tenancies += 1;

          /**
           * THE RENT SCHEDULE. Without this an import produced tenancies with
           * an empty ledger.
           *
           * This was the single most consequential gap in the product: sixty
           * tenancies would import cleanly, and every dashboard would then
           * report nothing owed, nothing overdue, and nothing to collect
           * against any of them. Not an error anywhere — just an agency
           * confidently looking at a rent roll of zero. The interactive
           * `POST /tenancies` path has always raised the whole term's schedule
           * up front; the bulk path, which is the one an agency actually
           * arrives through, never did.
           *
           * Same generator as the interactive path, deliberately: an imported
           * tenancy and a keyed-in one must produce the same ledger, or the
           * migration route quietly becomes a second, subtly different product.
           */
          const schedule = buildRentSchedule({
            rent: row.rentAmount,
            cycle: row.rentCycle,
            startDate: row.startDate,
            endDate: row.endDate,
          });

          for (const period of schedule) {
            /**
             * ELAPSED means the period has FINISHED, not merely started.
             *
             * The period a tenancy is currently in is left open even though its
             * due date has passed — for advance rent it is due on day one and
             * may well be genuinely unpaid, and closing it would hide live
             * arrears. Only periods that have run their course are treated as
             * history handled elsewhere.
             */
            const elapsed = period.periodEnd < today;
            const settle = elapsed && !input.elapsedRentOutstanding;

            await client.query(
              `
              insert into public.charges
                (organisation_id, tenancy_id, kind, label, amount, currency,
                 due_date, period_start, period_end, refundable,
                 written_off_at, written_off_reason)
              values ($1, $2, 'rent', $3, $4::numeric, $5::public.currency_code,
                      $6::date, $7::date, $8::date, false,
                      case when $9 then now() else null end,
                      case when $9 then $10 else null end)
              `,
              [
                organisationId,
                tenancyRows[0]?.id,
                period.label,
                period.amount,
                row.rentCurrency,
                period.dueDate,
                period.periodStart,
                period.periodEnd,
                settle,
                // The reason is not decoration. A write-off can mean
                // "uncollectable" or "already collected", and an auditor
                // looking at this row a year from now must be able to tell
                // which — including which import did it and when.
                `Settled before migration: this period ended on ${period.periodEnd}, ` +
                  `before the tenancy was imported on ${today}. Rent for it was collected ` +
                  `outside Rentroll. Raised so the ledger is complete, written off so it ` +
                  `is not counted as arrears.`,
              ],
            );

            created.charges += 1;
            if (settle) created.chargesSettledOnMigration += 1;
          }

          /**
           * The scanned agreement, filed against its tenancy.
           *
           * SIGNED, not draft. A PDF an agency is migrating in is an executed
           * document — it was signed on paper years ago — so it lands the same
           * way a wet-ink scan does through the documents module, with
           * `executed_copy_storage_path` set and `signed_at` on the term's
           * start date rather than today.
           *
           * `e_signable` is still resolved from the jurisdiction rather than
           * assumed. Nothing may set that field from a request, and an import
           * is not an exception.
           */
          const uploaded = input.rows.find(
            (candidate) => candidate.rowNumber === row.rowNumber,
          )?.agreementStoragePath;

          if (uploaded) {
            const { rows: jurisdictionRows } = await client.query<{ code: string }>(
              `select jurisdiction_code as code from public.properties where id = $1`,
              [propertyId],
            );

            const { rows: permitted } = await client.query<{ ok: boolean }>(
              `
              select exists (
                select 1 from public.jurisdiction_esignable_documents e
                where e.document_type = 'tenancy_agreement'
                  and e.jurisdiction_rule_id = (
                    select r.id from public.jurisdiction_rules r
                    where r.jurisdiction_code = $1
                      and daterange(r.effective_from, r.effective_to, '[)') @> current_date
                    limit 1
                  )
              ) as ok
              `,
              [jurisdictionRows[0]?.code ?? null],
            );

            await client.query(
              `
              insert into public.documents
                (organisation_id, tenancy_id, property_id, party_id, document_type, title,
                 storage_path, executed_copy_storage_path, e_signable, signed_at, created_by)
              values ($1, $2, $3, $4, 'tenancy_agreement', $5, $6, $6, $7, $8::date, $9)
              `,
              [
                organisationId,
                tenancyRows[0]?.id,
                propertyId,
                partyId,
                `Tenancy agreement — ${row.unitLabel}, ${row.propertyName}`,
                uploaded,
                permitted[0]?.ok ?? false,
                row.startDate,
                auth.id,
              ],
            );
            created.agreements += 1;
          }
        }

        return { created };
      });
    },
  );
}
