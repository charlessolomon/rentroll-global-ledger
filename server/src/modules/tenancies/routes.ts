import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import {
  loadOrgContext,
  requireInternal,
  requirePermission,
  requireVisibility,
} from "../../lib/access.js";
import { notFound, unprocessable } from "../../lib/errors.js";
import {
  buildRentSchedule,
  checkCaps,
  computeFeeStack,
  type FeeTypeRow,
  type RentCycle,
} from "../../lib/fees.js";

/**
 * Tenancies and their ledgers.
 *
 * Balances ALWAYS come from public.charge_balances, never from a hand-written
 * sum. Status there is derived — "overdue" depends on today, so a stored value
 * is stale the next morning — and days_late counts only while money is still
 * outstanding.
 *
 * Totals are grouped BY CURRENCY and never added across them. A portfolio
 * holding ₦13,500,000 and $4,600 has two totals, not one; producing a single
 * number would require a rate, and a rate belongs to a statement, not to a
 * list header.
 */

const params = z.object({ organisationId: z.string().uuid() });

export async function tenancyRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/organisations/:organisationId/tenancies",
    {
      schema: {
        params,
        querystring: z.object({ propertyId: z.string().uuid().optional() }),
        response: { 200: z.object({ tenancies: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "tenancy.view");
        /**
         * STAFF ONLY, AND SAYING SO OUT LOUD.
         *
         * An owner holds tenancy.view and RLS grants them the tenancy rows on
         * property they own — but NOT the tenant's party row, which carries a
         * name, email, phone, employer and income. The join to public.parties
         * below is inner, so those rows were silently deleted from the result
         * and an owner with two let properties was told "0 in your scope. No
         * tenancies yet."
         *
         * That is the worst of the three possible answers. It is not a refusal,
         * so nothing suggests looking elsewhere; it is not the data, so nothing
         * is usable; and it is not true, so an owner reading it concludes their
         * agent has let nothing. A silent truncation across a privacy boundary
         * always reads as a fact about the world.
         *
         * Left-joining instead would trade the false empty state for a false
         * financial one: charge_balances is invisible to an owner too, so every
         * tenancy would report zero outstanding on a portfolio that is in
         * arrears. Wrong money is worse than no money.
         *
         * So this refuses, in the same words /app/money already uses for the
         * same reason, and the owner's real answer stays where it is correct
         * and complete: My portfolio, which is built from the owner endpoints
         * and does show their occupancy and their arrears.
         */
        requireInternal(context);

        const { rows } = await client.query(
          `
          select
            t.id, t.property_id, t.unit_id, t.party_id,
            t.rent_amount::text as rent_amount, t.rent_currency, t.rent_cycle,
            t.start_date, t.end_date, t.status,
            (t.end_date - current_date) as days_remaining,
            p.name as property_name, u.label as unit_label,
            pa.name as tenant_name, pa.avatar_url as tenant_avatar,
            reg.status as registration_status,
            coalesce((
              select sum(cb.outstanding_amount)
              from public.charge_balances cb
              where cb.tenancy_id = t.id
                and cb.status <> 'paid'
                -- Restricted to the rent currency because the caller labels
                -- this figure with it. A tenancy billed in two currencies would
                -- otherwise report their arithmetic sum under one symbol.
                and cb.currency = t.rent_currency
            ), 0)::text as outstanding_amount,
            coalesce((
              select count(*) from public.charge_balances cb
              where cb.tenancy_id = t.id and cb.status = 'overdue'
            ), 0)::int as overdue_count,
            -- The rent timeline's segments. Only 'rent' charges carry a period
            -- that means anything on a bar across the term; a deposit or agency
            -- fee is a point in time, not a span, and would render as a sliver.
            coalesce((
              select json_agg(json_build_object(
                'id',          cb.id,
                'label',       cb.label,
                'periodStart', cb.period_start,
                'periodEnd',   cb.period_end,
                'amount',      json_build_object('amount', cb.amount::text, 'currency', cb.currency),
                'outstanding', json_build_object('amount', cb.outstanding_amount::text, 'currency', cb.currency),
                'status',      cb.status,
                'daysLate',    cb.days_late
              ) order by cb.period_start)
              from public.charge_balances cb
              where cb.tenancy_id = t.id
                and cb.kind = 'rent'
                and cb.period_start is not null
                and cb.period_end is not null
            ), '[]'::json) as timeline
          from public.tenancies t
          join public.properties p on p.id = t.property_id
          join public.units u      on u.id = t.unit_id
          join public.parties pa   on pa.id = t.party_id
          left join public.tenancy_registrations reg on reg.tenancy_id = t.id
          where ($1::uuid is null or t.property_id = $1)
          order by t.end_date
          `,
          [request.query.propertyId ?? null],
        );

        return { tenancies: rows.map(toTenancy) };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/tenancies/:tenancyId",
    {
      schema: {
        params: params.extend({ tenancyId: z.string().uuid() }),
        response: {
          200: z.object({
            tenancy: z.any(),
            charges: z.array(z.any()),
            payments: z.array(z.any()),
            pendingPayments: z.array(z.any()),
            balances: z.array(z.any()),
            compliance: z.array(z.any()),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, tenancyId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "tenancy.view");

        const { rows } = await client.query(
          `
          select
            t.id, t.property_id, t.unit_id, t.party_id,
            t.rent_amount::text as rent_amount, t.rent_currency, t.rent_cycle,
            t.start_date, t.end_date, t.status, t.signed_on,
            t.deposit_held_amount::text as deposit_amount, t.deposit_held_currency,
            (t.end_date - current_date) as days_remaining,
            p.name as property_name, p.jurisdiction_code,
            u.label as unit_label,
            pa.name as tenant_name, pa.email as tenant_email,
            pa.phone as tenant_phone, pa.avatar_url as tenant_avatar,
            reg.status as registration_status, reg.reference as registration_reference,
            -- Computed, not hardcoded. These were literal zeroes, so a tenancy
            -- with real arrears reported "nothing outstanding" on its own detail
            -- page while the list beside it showed the true figure.
            coalesce((
              select count(*) from public.charge_balances cb
              where cb.tenancy_id = t.id and cb.status = 'overdue'
            ), 0)::int as overdue_count,
            coalesce((
              select sum(cb.outstanding_amount)
              from public.charge_balances cb
              where cb.tenancy_id = t.id
                and cb.status <> 'paid'
                and cb.currency = t.rent_currency
            ), 0)::text as outstanding_amount
          from public.tenancies t
          join public.properties p on p.id = t.property_id
          join public.units u      on u.id = t.unit_id
          join public.parties pa   on pa.id = t.party_id
          left join public.tenancy_registrations reg on reg.tenancy_id = t.id
          where t.id = $1
          `,
          [tenancyId],
        );

        const tenancy = rows[0];
        if (!tenancy) throw notFound("Tenancy");

        const charges = await client.query(
          `
          select cb.id, cb.kind, cb.label, cb.amount::text as amount, cb.currency,
                 cb.due_date, cb.period_start, cb.period_end, cb.refundable,
                 cb.allocated_amount::text as allocated_amount,
                 cb.outstanding_amount::text as outstanding_amount,
                 cb.status, cb.days_late
          from public.charge_balances cb
          where cb.tenancy_id = $1
          order by cb.due_date desc, cb.label
          `,
          [tenancyId],
        );

        const payments = await client.query(
          `
          select p.id, p.amount::text as amount, p.currency, p.received_on, p.method,
                 p.reference, p.note, p.voided_at, p.void_reason,
                 u.name as recorded_by_name,
                 coalesce((
                   select json_agg(json_build_object(
                     'chargeId', a.charge_id,
                     'label',    c.label,
                     'amount',   a.amount::text
                   ) order by c.due_date)
                   from public.allocations a
                   join public.charges c on c.id = a.charge_id
                   where a.payment_id = p.id
                 ), '[]'::json) as allocations
          from public.payments p
          left join public.users u on u.id = p.recorded_by
          where p.tenancy_id = $1
          order by p.received_on desc
          `,
          [tenancyId],
        );

        const pendingPayments = await client.query(
          `
          select pi.id, pi.amount_minor::text as amount_minor, pi.currency, pi.gateway,
                 pi.reference, pi.created_at
            from public.payment_intents pi
           where pi.tenancy_id = $1
             and pi.state = 'created'
             and pi.created_at > now() - interval '7 days'
           order by pi.created_at desc
          `,
          [tenancyId],
        );

        // Per currency, never summed across. See the note at the top.
        const balances = await client.query(
          `
          select cb.currency,
                 sum(cb.amount)::text            as billed,
                 sum(cb.allocated_amount)::text  as received,
                 sum(cb.outstanding_amount)::text as outstanding
          from public.charge_balances cb
          where cb.tenancy_id = $1
          group by cb.currency
          `,
          [tenancyId],
        );

        const compliance = await client.query(
          `
          select ct.id, ct.key, ct.label, ct.help_key, ct.status, ct.due_date,
                 case when ct.status in ('done','waived') then false
                      when ct.due_date is null then false
                      else ct.due_date < current_date end as overdue
          from public.compliance_tasks ct
          where ct.tenancy_id = $1
          order by ct.due_date nulls last
          `,
          [tenancyId],
        );

        return {
          tenancy: {
            ...toTenancy(tenancy),
            signedOn: tenancy.signed_on,
            jurisdictionCode: tenancy.jurisdiction_code,
            tenantEmail: tenancy.tenant_email,
            tenantPhone: tenancy.tenant_phone,
            depositHeld: tenancy.deposit_amount
              ? { amount: tenancy.deposit_amount, currency: tenancy.deposit_held_currency }
              : null,
            registrationReference: tenancy.registration_reference,
          },
          charges: charges.rows.map((c) => ({
            id: c.id,
            kind: c.kind,
            label: c.label,
            amount: { amount: c.amount, currency: c.currency },
            dueDate: c.due_date,
            periodStart: c.period_start,
            periodEnd: c.period_end,
            refundable: c.refundable,
            allocatedAmount: c.allocated_amount,
            outstanding: { amount: c.outstanding_amount, currency: c.currency },
            status: c.status,
            daysLate: c.days_late,
          })),
          payments: payments.rows.map((p) => ({
            id: p.id,
            amount: { amount: p.amount, currency: p.currency },
            receivedOn: p.received_on,
            method: p.method,
            reference: p.reference,
            note: p.note,
            voided: p.voided_at !== null,
            voidReason: p.void_reason,
            recordedByName: p.recorded_by_name,
            allocations: p.allocations,
          })),
          pendingPayments: pendingPayments.rows.map((intent) => {
            const digits = String(intent.amount_minor).padStart(3, "0");
            return {
              id: intent.id,
              amount: {
                amount: `${digits.slice(0, -2)}.${digits.slice(-2)}`,
                currency: intent.currency,
              },
              gateway: intent.gateway,
              reference: intent.reference,
              startedAt: new Date(intent.created_at).toISOString(),
            };
          }),
          balances: balances.rows,
          compliance: compliance.rows,
        };
      });
    },
  );
}

const quoteBody = z.object({
  unitId: z.string().uuid(),
  rent: z.string().regex(/^\d+(\.\d{1,4})?$/, "Money must be a decimal string."),
  rentCycle: z.enum(["annual", "biannual", "quarterly", "monthly"]),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  depositAmount: z
    .string()
    .regex(/^\d+(\.\d{1,4})?$/)
    .nullable()
    .optional(),
});

export async function tenancyWriteRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  /**
   * THE FEE STEP OF THE NEW TENANCY WIZARD.
   *
   * The system reads the jurisdiction and returns the applicable fee stack
   * already calculated, each row marked refundable or not and flagged where a
   * cap reduced it. The wizard renders exactly this; it never computes a fee
   * itself, because a figure computed in the browser is a figure that can
   * disagree with the one that gets billed.
   */
  app.post(
    "/organisations/:organisationId/tenancies/quote",
    {
      schema: {
        params,
        body: quoteBody,
        response: { 200: z.any() },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "tenancy.view");

        return quoteTenancy(client, {
          organisationId,
          unitId: request.body.unitId,
          rent: request.body.rent,
          rentCycle: request.body.rentCycle,
          startDate: request.body.startDate,
          endDate: request.body.endDate,
          depositAmount: request.body.depositAmount ?? null,
        });
      });
    },
  );

  /**
   * Create the tenancy and its whole charge schedule in ONE transaction.
   *
   * A tenancy that exists without its charges is worse than no tenancy: it
   * shows as active, bills nothing, and nobody notices until the rent is late.
   *
   * THE SERVER RECOMPUTES EVERY RULE-DERIVED FIGURE. The client may remove a
   * fee or override an amount — the wizard allows both, deliberately — but it
   * cannot invent a fee that no rule produced, and it cannot exceed a cap. What
   * it sends is treated as an instruction about which fees to raise, never as
   * the source of what they cost.
   */
  app.post(
    "/organisations/:organisationId/tenancies",
    {
      schema: {
        params,
        body: quoteBody.extend({
          partyId: z.string().uuid(),
          // Keys from the quoted stack to actually raise. Omitted means all of
          // them. A key that was not quoted is rejected rather than invented.
          feeKeys: z.array(z.string().max(80)).optional(),
          // Per-key overrides, for the "editable or removable" requirement.
          feeOverrides: z.record(z.string(), z.string().regex(/^\d+(\.\d{1,4})?$/)).optional(),
          customFees: z
            .array(
              z.object({
                label: z.string().min(1).max(200),
                amount: z.string().regex(/^\d+(\.\d{1,4})?$/),
                refundable: z.boolean().default(false),
              }),
            )
            .max(10)
            .optional(),
          status: z.enum(["draft", "pending_signature", "active"]).default("draft"),
        }),
        response: {
          201: z.object({
            id: z.string().uuid(),
            chargesCreated: z.number().int(),
          }),
        },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "tenancy.create");

        const quote = await quoteTenancy(client, {
          organisationId,
          unitId: body.unitId,
          rent: body.rent,
          rentCycle: body.rentCycle,
          startDate: body.startDate,
          endDate: body.endDate,
          depositAmount: body.depositAmount ?? null,
        });

        // CAPS ARE ENFORCED HERE, not merely displayed in the wizard. A client
        // that skipped the preview must not be able to write a deposit the
        // jurisdiction forbids.
        if (quote.violations.length > 0) {
          throw unprocessable(quote.violations.map((v) => v.message).join(" "), {
            violations: quote.violations,
          });
        }

        const party = await client.query("select id from public.parties where id = $1", [
          body.partyId,
        ]);
        if (party.rows.length === 0) throw notFound("Person");

        const tenancyRows = await client.query<{ id: string }>(
          `
          insert into public.tenancies
            (organisation_id, property_id, unit_id, party_id,
             rent_amount, rent_currency, rent_cycle, start_date, end_date, status,
             deposit_held_amount, deposit_held_currency, jurisdiction_rule_id, created_by)
          values ($1, $2, $3, $4, $5::numeric, $6, $7::public.rent_cycle,
                  $8::date, $9::date, $10::public.tenancy_status,
                  $11::numeric, $12::public.currency_code, $13, $14)
          returning id
          `,
          [
            organisationId,
            quote.propertyId,
            body.unitId,
            body.partyId,
            body.rent,
            quote.currency,
            body.rentCycle,
            body.startDate,
            body.endDate,
            body.status,
            body.depositAmount ?? null,
            body.depositAmount ? quote.currency : null,
            quote.jurisdictionRuleId,
            auth.id,
          ],
        );

        const tenancy = tenancyRows.rows[0];
        if (!tenancy) throw unprocessable("The tenancy could not be created.");

        // ---- charges: rent schedule first, then the move-in fees

        let chargesCreated = 0;

        for (const period of quote.schedule) {
          await client.query(
            `
            insert into public.charges
              (organisation_id, tenancy_id, kind, label, amount, currency,
               due_date, period_start, period_end, refundable)
            values ($1, $2, 'rent', $3, $4::numeric, $5, $6::date, $7::date, $8::date, false)
            `,
            [
              organisationId,
              tenancy.id,
              period.label,
              period.amount,
              quote.currency,
              period.dueDate,
              period.periodStart,
              period.periodEnd,
            ],
          );
          chargesCreated += 1;
        }

        const wanted = body.feeKeys ?? quote.fees.map((f) => f.key);

        for (const key of wanted) {
          const quoted = quote.fees.find((f) => f.key === key);
          // A fee key that no rule produced is refused rather than invented.
          if (!quoted) {
            throw unprocessable(`No fee rule named "${key}" is in force for this jurisdiction.`);
          }

          // Owner-payable fees are not charged to the tenant's ledger. They
          // belong on the owner statement as a cost.
          if (quoted.payableBy !== "tenant") continue;

          const override = body.feeOverrides?.[key];
          const amount = override ?? quoted.amount;

          // An override may reduce a fee but never exceed what the rule and its
          // cap allow — otherwise "editable" would be a way around the cap.
          if (override && Number(override) > Number(quoted.amount)) {
            throw unprocessable(
              `${quoted.label} may not exceed ${quote.currency} ${quoted.amount} under the rules in force.`,
            );
          }

          if (Number(amount) <= 0) continue;

          await client.query(
            `
            insert into public.charges
              (organisation_id, tenancy_id, kind, fee_type_id, label, amount, currency,
               due_date, refundable)
            values ($1, $2, $3::public.charge_kind, $4, $5, $6::numeric, $7, $8::date, $9)
            `,
            [
              organisationId,
              tenancy.id,
              quoted.refundable ? "deposit" : "fee",
              // The EXACT fee version this charge came from, so editing the rule
              // later cannot re-describe a charge already raised.
              quoted.feeTypeId,
              quoted.label,
              amount,
              quote.currency,
              body.startDate,
              quoted.refundable,
            ],
          );
          chargesCreated += 1;
        }

        for (const custom of body.customFees ?? []) {
          await client.query(
            `
            insert into public.charges
              (organisation_id, tenancy_id, kind, label, amount, currency, due_date, refundable)
            values ($1, $2, 'other', $3, $4::numeric, $5, $6::date, $7)
            `,
            [
              organisationId,
              tenancy.id,
              custom.label,
              custom.amount,
              quote.currency,
              body.startDate,
              custom.refundable,
            ],
          );
          chargesCreated += 1;
        }

        // The unit is no longer available once a tenancy is live on it.
        if (body.status === "active") {
          await client.query("update public.units set status = 'occupied' where id = $1", [
            body.unitId,
          ]);
        }

        return { id: tenancy.id, chargesCreated };
      });

      reply.code(201);
      return result;
    },
  );
}

/**
 * Loads the fee stack and the jurisdiction caps in force for a unit, and
 * computes what a tenancy on it would cost to move into.
 *
 * Shared by the preview and the create endpoint SO THAT THEY CANNOT DISAGREE.
 * If the wizard previewed one figure and creation wrote another, the tenant
 * would be quoted one number at the desk and billed a different one.
 */
async function quoteTenancy(
  client: Parameters<Parameters<typeof readAsUser>[1]>[0],
  input: {
    organisationId: string;
    unitId: string;
    rent: string;
    rentCycle: RentCycle;
    startDate: string;
    endDate: string;
    depositAmount: string | null;
  },
) {
  const unitRows = await client.query(
    `select u.id, u.property_id, u.market_rent_currency, p.jurisdiction_code
       from public.units u
       join public.properties p on p.id = u.property_id
      where u.id = $1`,
    [input.unitId],
  );
  const unit = unitRows.rows[0];
  // RLS filtered it: a unit outside scope is not found, not refused.
  if (!unit) throw notFound("Unit");

  const currency = unit.market_rent_currency as "NGN" | "USD";

  // fee_types_at, never a plain select — a plain select returns both the
  // platform default and the organisation's override for the same key, and a
  // tenancy built from that double-charges.
  const feeRows = await client.query(
    `select * from public.fee_types_at($1, $2, current_date) order by key`,
    [unit.jurisdiction_code, input.organisationId],
  );

  const feeTypes: FeeTypeRow[] = feeRows.rows.map((row) => ({
    id: row.id,
    key: row.key,
    label: row.label,
    basis: row.basis,
    value: String(row.value),
    refundable: row.refundable,
    payableBy: row.payable_by,
    capBasis: row.cap_basis,
    capValue: row.cap_value === null ? null : String(row.cap_value),
    helpKey: row.help_key,
  }));

  const ruleRows = await client.query(
    `select id, deposit_cap_months::text as deposit_cap_months,
            advance_rent_cap_months::text as advance_rent_cap_months
       from public.jurisdiction_rule_at($1, current_date)`,
    [unit.jurisdiction_code],
  );
  const rule = ruleRows.rows[0] ?? null;

  const fees = computeFeeStack(feeTypes, input.rent, input.rentCycle);
  const schedule = buildRentSchedule({
    rent: input.rent,
    cycle: input.rentCycle,
    startDate: input.startDate,
    endDate: input.endDate,
  });

  const violations = checkCaps({
    rent: input.rent,
    cycle: input.rentCycle,
    depositAmount: input.depositAmount,
    advanceRentMonths: null,
    depositCapMonths: rule?.deposit_cap_months ?? null,
    advanceRentCapMonths: rule?.advance_rent_cap_months ?? null,
    currency,
  });

  return {
    propertyId: unit.property_id as string,
    jurisdictionCode: unit.jurisdiction_code as string,
    jurisdictionRuleId: (rule?.id as string | undefined) ?? null,
    currency,
    fees,
    schedule,
    violations,
    caps: {
      depositCapMonths: rule?.deposit_cap_months ?? null,
      advanceRentCapMonths: rule?.advance_rent_cap_months ?? null,
    },
  };
}

function toTenancy(row: Record<string, unknown>) {
  return {
    id: row["id"] as string,
    propertyId: row["property_id"] as string,
    unitId: row["unit_id"] as string,
    partyId: row["party_id"] as string,
    rent: { amount: row["rent_amount"] as string, currency: row["rent_currency"] as string },
    rentCycle: row["rent_cycle"] as string,
    startDate: row["start_date"] as string,
    endDate: row["end_date"] as string,
    status: row["status"] as string,
    daysRemaining: row["days_remaining"] as number,
    propertyName: row["property_name"] as string,
    unitLabel: row["unit_label"] as string,
    tenantName: row["tenant_name"] as string,
    tenantAvatar: (row["tenant_avatar"] as string | null) ?? null,
    registrationStatus: (row["registration_status"] as string | null) ?? null,
    outstanding: {
      amount: row["outstanding_amount"] as string,
      currency: row["rent_currency"] as string,
    },
    overdueCount: row["overdue_count"] as number,
    // Absent on the detail query, which returns the full charge list instead
    // and lets the client build a richer bar from it.
    timeline: (row["timeline"] ?? []) as RentTimelineSegment[],
  };
}

interface RentTimelineSegment {
  id: string;
  label: string;
  periodStart: string;
  periodEnd: string;
  amount: { amount: string; currency: string };
  outstanding: { amount: string; currency: string };
  status: "due" | "part_paid" | "paid" | "overdue";
  daysLate: number;
}
