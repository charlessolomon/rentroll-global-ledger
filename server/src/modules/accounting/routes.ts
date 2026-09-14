import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser, type Queryable } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import {
  loadOrgContext,
  requireInScope,
  requireInternal,
  requirePermission,
  requireVisibility,
} from "../../lib/access.js";
import { notFound, unprocessable } from "../../lib/errors.js";

/**
 * EXPENSES, BUDGETS AND REPORTS.
 *
 * The other half of the ledger. Charges and payments recorded what came in;
 * nothing recorded what went out, so an owner statement's expenses figure had
 * no source and the only cost the product knew about was a work order's.
 *
 * Three rules run through every route here:
 *
 *   TOTALS ARE GROUPED BY CURRENCY, ALWAYS. Not one of these endpoints returns
 *   a single total. A portfolio holding ₦13,500,000 and $4,600 has two totals,
 *   and collapsing them would need a rate — which belongs to a statement, where
 *   it can be shown with its date, not to a report header.
 *
 *   SUMS HAPPEN IN POSTGRES. Every figure is added in `numeric` and crosses
 *   this boundary as a decimal string. A `.reduce()` over parsed floats is how
 *   a rounding error reaches an owner's remittance.
 *
 *   AN EXPENSE AND ITS WORK ORDER MUST AGREE. When an expense names a job, the
 *   job's own cost is kept in step. Two screens quoting different figures for
 *   the same repair is the fastest way to lose an owner's trust in both.
 */

const params = z.object({ organisationId: z.string().uuid() });

/** Money in, as a decimal string. Never a JS number — see lib/db.ts. */
const decimal = z.string().regex(/^\d+(\.\d{1,4})?$/, "Money must be a decimal string.");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD.");

export async function accountingRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  // ------------------------------------------------------------- categories

  /**
   * The chart of accounts: platform defaults plus this organisation's own.
   *
   * Both are returned together and marked, rather than the organisation's
   * shadowing the defaults, because these are additions rather than overrides —
   * an agency that adds "Borehole servicing" still wants "Repairs".
   */
  app.get(
    "/organisations/:organisationId/expense-categories",
    {
      schema: { params, response: { 200: z.object({ categories: z.array(z.any()) }) } },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireInternal(context);
        requireVisibility(context, "payment.view");

        const { rows } = await client.query(
          `
          select id, organisation_id, key, label, billable_default, sort_order,
                 (organisation_id is not null) as is_custom
          from public.expense_categories
          where active and (organisation_id = $1 or organisation_id is null)
          order by sort_order, label
          `,
          [organisationId],
        );

        return {
          categories: rows.map((row) => ({
            id: row.id,
            key: row.key,
            label: row.label,
            /** Whose cost this usually is. A hint on the form, never a rule. */
            billableDefault: row.billable_default,
            isCustom: row.is_custom,
          })),
        };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/expense-categories",
    {
      schema: {
        params,
        body: z.object({
          key: z
            .string()
            .regex(/^[a-z][a-z0-9_]{1,60}$/, "Lowercase letters, digits and underscores only."),
          label: z.string().min(1).max(120),
          billableDefault: z.boolean().default(true),
          sortOrder: z.number().int().min(0).max(9999).default(500),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "org.settings");

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.expense_categories
            (organisation_id, key, label, billable_default, sort_order)
          values ($1, $2, $3, $4, $5)
          returning id
          `,
          [organisationId, input.key, input.label, input.billableDefault, input.sortOrder],
        );

        const row = rows[0];
        if (!row) throw notFound("Category");
        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------------- expenses

  app.get(
    "/organisations/:organisationId/expenses",
    {
      schema: {
        params,
        querystring: z.object({
          propertyId: z.string().uuid().optional(),
          categoryId: z.string().uuid().optional(),
          workOrderId: z.string().uuid().optional(),
          from: isoDate.optional(),
          to: isoDate.optional(),
          /** Only what the agency has not yet settled. */
          unpaidOnly: z.coerce.boolean().default(false),
          limit: z.coerce.number().int().min(1).max(500).default(100),
        }),
        response: {
          200: z.object({
            expenses: z.array(z.any()),
            totals: z.array(z.any()),
            outstanding: z.array(z.any()),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const query = request.query;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireInternal(context);
        requireVisibility(context, "payment.view");

        // RLS does the filtering. The predicates here are the caller's own
        // narrowing, not the security boundary.
        const filters = `
          ($1::uuid is null or e.property_id = $1)
          and ($2::uuid is null or e.category_id = $2)
          and ($3::uuid is null or e.work_order_id = $3)
          and ($4::date is null or e.incurred_on >= $4)
          and ($5::date is null or e.incurred_on <= $5)
          and (not $6::boolean or e.paid_on is null)
        `;

        const values = [
          query.propertyId ?? null,
          query.categoryId ?? null,
          query.workOrderId ?? null,
          query.from ?? null,
          query.to ?? null,
          query.unpaidOnly,
        ];

        const { rows } = await client.query(
          `
          select e.*
          from public.expense_detail e
          where ${filters}
          order by e.incurred_on desc, e.created_at desc
          limit $7
          `,
          [...values, query.limit],
        );

        // Two separate currency-grouped totals: everything matching the filter,
        // and the unpaid subset. An agency needs "what did this cost" and "what
        // do we still owe" side by side, and they are different questions.
        const { rows: totals } = await client.query(
          `
          select e.currency, sum(e.amount)::text as amount, count(*)::int as count
          from public.expense_detail e
          where ${filters}
          group by e.currency
          order by e.currency
          `,
          values,
        );

        const { rows: outstanding } = await client.query(
          `
          select e.currency, sum(e.amount)::text as amount, count(*)::int as count
          from public.expense_detail e
          where ${filters} and e.paid_on is null
          group by e.currency
          order by e.currency
          `,
          values,
        );

        return {
          expenses: rows.map(toExpense),
          totals: totals.map((row) => ({
            currency: row.currency,
            amount: row.amount,
            count: row.count,
          })),
          outstanding: outstanding.map((row) => ({
            currency: row.currency,
            amount: row.amount,
            count: row.count,
          })),
        };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/expenses",
    {
      schema: {
        params,
        body: z.object({
          propertyId: z.string().uuid(),
          unitId: z.string().uuid().optional(),
          categoryId: z.string().uuid(),
          workOrderId: z.string().uuid().optional(),
          vendorId: z.string().uuid().optional(),
          amount: decimal,
          currency: z.enum(["NGN", "USD"]),
          description: z.string().min(1).max(300),
          reference: z.string().max(120).optional(),
          incurredOn: isoDate,
          paidOn: isoDate.optional(),
          billableToOwner: z.boolean().optional(),
          receiptStoragePath: z.string().max(400).optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      if (input.paidOn && input.paidOn < input.incurredOn) {
        throw unprocessable("An expense cannot be paid before it was incurred.");
      }

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "payment.record");
        requireInScope(context, input.propertyId);

        // Where the caller did not decide, the category's own default applies.
        // Repairs are the owner's; the agency's marketing spend is not.
        let billable = input.billableToOwner;
        if (billable === undefined) {
          const { rows } = await client.query<{ billable_default: boolean }>(
            `select billable_default from public.expense_categories where id = $1`,
            [input.categoryId],
          );
          billable = rows[0]?.billable_default ?? true;
        }

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.expenses
            (organisation_id, property_id, unit_id, category_id, work_order_id, vendor_id,
             amount, currency, description, reference, incurred_on, paid_on,
             billable_to_owner, receipt_storage_path, created_by)
          values ($1, $2, $3, $4, $5, $6, $7, $8::public.currency_code, $9, $10,
                  $11::date, $12::date, $13, $14, $15)
          returning id
          `,
          [
            organisationId,
            input.propertyId,
            input.unitId ?? null,
            input.categoryId,
            input.workOrderId ?? null,
            input.vendorId ?? null,
            input.amount,
            input.currency,
            input.description,
            input.reference ?? null,
            input.incurredOn,
            input.paidOn ?? null,
            billable,
            input.receiptStoragePath ?? null,
            auth.id,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Expense");

        await syncWorkOrderCost(client, input.workOrderId ?? null);

        return { id: row.id };
      });
    },
  );

  app.patch(
    "/organisations/:organisationId/expenses/:expenseId",
    {
      schema: {
        params: params.extend({ expenseId: z.string().uuid() }),
        body: z.object({
          categoryId: z.string().uuid().optional(),
          amount: decimal.optional(),
          description: z.string().min(1).max(300).optional(),
          reference: z.string().max(120).nullable().optional(),
          incurredOn: isoDate.optional(),
          paidOn: isoDate.nullable().optional(),
          billableToOwner: z.boolean().optional(),
          receiptStoragePath: z.string().max(400).nullable().optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, expenseId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "payment.record");

        const { rows: currentRows } = await client.query<{
          property_id: string;
          work_order_id: string | null;
        }>(`select property_id, work_order_id from public.expenses where id = $1`, [expenseId]);

        const current = currentRows[0];
        if (!current) throw notFound("Expense");
        requireInScope(context, current.property_id);

        // The currency is deliberately not editable. Changing it would silently
        // reinterpret the amount — ₦450,000 becoming $450,000 — and every
        // total that already included it. Void and re-enter instead.
        const { rows } = await client.query<{ id: string }>(
          `
          update public.expenses
             set category_id       = coalesce($2, category_id),
                 amount            = coalesce($3, amount),
                 description       = coalesce($4, description),
                 reference         = case when $5::boolean then $6::text else reference end,
                 incurred_on       = coalesce($7::date, incurred_on),
                 paid_on           = case when $8::boolean then $9::date else paid_on end,
                 billable_to_owner = coalesce($10, billable_to_owner),
                 receipt_storage_path =
                   case when $11::boolean then $12::text else receipt_storage_path end
           where id = $1
           returning id
          `,
          [
            expenseId,
            input.categoryId ?? null,
            input.amount ?? null,
            input.description ?? null,
            input.reference !== undefined,
            input.reference ?? null,
            input.incurredOn ?? null,
            input.paidOn !== undefined,
            input.paidOn ?? null,
            input.billableToOwner ?? null,
            input.receiptStoragePath !== undefined,
            input.receiptStoragePath ?? null,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Expense");

        await syncWorkOrderCost(client, current.work_order_id);

        return { id: row.id };
      });
    },
  );

  /**
   * Deletes an expense.
   *
   * Behind `payment.void`, not `payment.record`. Removing a cost changes what an
   * owner is paid, exactly as voiding a payment changes what a tenant owes — so
   * the person who can enter an invoice is deliberately not the person who can
   * make one disappear.
   */
  app.delete(
    "/organisations/:organisationId/expenses/:expenseId",
    {
      schema: {
        params: params.extend({ expenseId: z.string().uuid() }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, expenseId } = request.params;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "payment.void");

        const { rows: currentRows } = await client.query<{ work_order_id: string | null }>(
          `select work_order_id from public.expenses where id = $1`,
          [expenseId],
        );
        const workOrderId = currentRows[0]?.work_order_id ?? null;

        const { rows } = await client.query<{ id: string }>(
          `delete from public.expenses where id = $1 returning id`,
          [expenseId],
        );

        const row = rows[0];
        if (!row) throw notFound("Expense");

        await syncWorkOrderCost(client, workOrderId);

        return { id: row.id };
      });
    },
  );

  // ------------------------------------------------------------- reports

  /**
   * The income statement for a period.
   *
   * Income is what was RECEIVED, not what was billed — an invoice nobody paid
   * is not income, and an owner reading a statement wants to know what actually
   * arrived. Expenses are what was INCURRED in the period, whether or not the
   * agency has settled them yet, because a cost belongs to the period that
   * caused it.
   *
   * That asymmetry is deliberate and is the one thing to understand about this
   * report. It is stated in the response so no screen has to explain it twice.
   */
  app.get(
    "/organisations/:organisationId/reports/income-statement",
    {
      schema: {
        params,
        querystring: z.object({
          from: isoDate,
          to: isoDate,
          propertyId: z.string().uuid().optional(),
        }),
        response: {
          200: z.object({
            period: z.object({ from: z.string(), to: z.string() }),
            income: z.array(z.any()),
            expenses: z.array(z.any()),
            expensesByCategory: z.array(z.any()),
            basis: z.string(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { from, to, propertyId } = request.query;

      if (to < from) throw unprocessable("The end of the period is before its start.");

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireInternal(context);
        requireVisibility(context, "payment.view");

        // Received, via allocations, so a part payment counts for exactly what
        // it settled rather than its full face value.
        const { rows: income } = await client.query(
          `
          select p.currency, sum(a.amount)::text as amount
          from public.allocations a
          join public.payments p on p.id = a.payment_id
          join public.charges c  on c.id = a.charge_id
          join public.tenancies t on t.id = c.tenancy_id
          where p.received_on between $1::date and $2::date
            and p.voided_at is null
            and ($3::uuid is null or t.property_id = $3)
          group by p.currency
          order by p.currency
          `,
          [from, to, propertyId ?? null],
        );

        const { rows: expenses } = await client.query(
          `
          select e.currency,
                 sum(e.amount)::text as amount,
                 sum(e.amount) filter (where e.billable_to_owner)::text as billable_amount
          from public.expense_detail e
          where e.incurred_on between $1::date and $2::date
            and ($3::uuid is null or e.property_id = $3)
          group by e.currency
          order by e.currency
          `,
          [from, to, propertyId ?? null],
        );

        const { rows: byCategory } = await client.query(
          `
          select e.category_key, e.category_label, e.currency,
                 sum(e.amount)::text as amount, count(*)::int as count
          from public.expense_detail e
          where e.incurred_on between $1::date and $2::date
            and ($3::uuid is null or e.property_id = $3)
          group by e.category_key, e.category_label, e.currency
          order by sum(e.amount) desc
          `,
          [from, to, propertyId ?? null],
        );

        return {
          period: { from, to },
          income: income.map((row) => ({ currency: row.currency, amount: row.amount })),
          expenses: expenses.map((row) => ({
            currency: row.currency,
            amount: row.amount,
            /** The share that reaches an owner statement. */
            billableAmount: row.billable_amount ?? "0",
          })),
          expensesByCategory: byCategory.map((row) => ({
            categoryKey: row.category_key,
            categoryLabel: row.category_label,
            currency: row.currency,
            amount: row.amount,
            count: row.count,
          })),
          basis:
            "Income is what was received AND APPLIED to a charge in the period: a payment " +
            "counts for the part of it that settled something, not its face value. Expenses " +
            "are what was incurred in the period, whether or not they have been paid yet. " +
            "Figures are never added across currencies. The Dashboard and Money pages report " +
            "cash received instead, which is the same figure plus any unapplied credit — they " +
            "show the split so the two reconcile.",
        };
      });
    },
  );

  /**
   * The rent roll: contracted income, annualised, per property.
   *
   * Annualising in SQL because the multiplier depends on the rent cycle, and
   * annual rent paid a year in advance is normal in this market — a report that
   * assumed monthly would understate a Lagos portfolio twelvefold.
   */
  app.get(
    "/organisations/:organisationId/reports/rent-roll",
    {
      schema: {
        params,
        response: {
          200: z.object({ rows: z.array(z.any()), totals: z.array(z.any()) }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireInternal(context);
        requireVisibility(context, "tenancy.view");

        const { rows } = await client.query(
          `
          select
            p.id as property_id, p.name as property_name,
            u.id as unit_id, u.label as unit_label, u.status as unit_status,
            t.id as tenancy_id, pa.name as tenant_name,
            t.rent_amount::text as rent_amount, t.rent_currency, t.rent_cycle,
            (t.rent_amount * (12.0 / case t.rent_cycle
               when 'annual' then 12 when 'biannual' then 6
               when 'quarterly' then 3 else 1 end))::text as annualised_amount,
            t.start_date, t.end_date,
            (t.end_date - current_date) as days_remaining,
            coalesce((
              select sum(cb.outstanding_amount)
              from public.charge_balances cb
              where cb.tenancy_id = t.id
                and cb.status <> 'paid'
                and cb.currency = t.rent_currency
            ), 0)::text as outstanding_amount
          from public.units u
          join public.properties p on p.id = u.property_id
          left join public.tenancies t
                 on t.unit_id = u.id and t.status in ('active', 'expiring')
          left join public.parties pa on pa.id = t.party_id
          where u.archived_at is null and p.archived_at is null
          order by p.name, u.label
          `,
        );

        const { rows: totals } = await client.query(
          `
          select t.rent_currency as currency,
                 sum(t.rent_amount * (12.0 / case t.rent_cycle
                   when 'annual' then 12 when 'biannual' then 6
                   when 'quarterly' then 3 else 1 end))::text as annualised_amount,
                 count(*)::int as tenancy_count
          from public.tenancies t
          where t.status in ('active', 'expiring')
          group by t.rent_currency
          order by t.rent_currency
          `,
        );

        return {
          rows: rows.map((row) => ({
            propertyId: row.property_id,
            propertyName: row.property_name,
            unitId: row.unit_id,
            unitLabel: row.unit_label,
            unitStatus: row.unit_status,
            tenancyId: row.tenancy_id,
            tenantName: row.tenant_name,
            rent: row.rent_amount ? { amount: row.rent_amount, currency: row.rent_currency } : null,
            rentCycle: row.rent_cycle,
            annualised: row.annualised_amount
              ? { amount: row.annualised_amount, currency: row.rent_currency }
              : null,
            startDate: row.start_date,
            endDate: row.end_date,
            daysRemaining: row.days_remaining,
            outstanding: row.outstanding_amount
              ? { amount: row.outstanding_amount, currency: row.rent_currency }
              : null,
          })),
          totals: totals.map((row) => ({
            currency: row.currency,
            annualised: row.annualised_amount,
            tenancyCount: row.tenancy_count,
          })),
        };
      });
    },
  );

  // ------------------------------------------------------------- budgets

  app.get(
    "/organisations/:organisationId/budgets",
    {
      schema: {
        params,
        querystring: z.object({
          year: z.coerce.number().int().min(2000).max(2100),
          propertyId: z.string().uuid().optional(),
        }),
        response: { 200: z.object({ budgets: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { year, propertyId } = request.query;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireInternal(context);
        requireVisibility(context, "payment.view");

        // The planned figure and the actual, side by side. Computed together
        // because a budget on its own answers nothing — the question is always
        // "how are we doing against it".
        const { rows } = await client.query(
          `
          select b.id, b.property_id, b.category_id, b.period_year, b.period_month,
                 b.amount::text as amount, b.currency, b.note,
                 p.name as property_name,
                 c.label as category_label,
                 coalesce((
                   select sum(e.amount)
                   from public.expenses e
                   where e.organisation_id = b.organisation_id
                     and (b.property_id is null or e.property_id = b.property_id)
                     and (b.category_id is null or e.category_id = b.category_id)
                     and e.currency = b.currency
                     and extract(year from e.incurred_on) = b.period_year
                     and (b.period_month is null
                          or extract(month from e.incurred_on) = b.period_month)
                 ), 0)::text as actual_amount
          from public.budgets b
          left join public.properties p on p.id = b.property_id
          left join public.expense_categories c on c.id = b.category_id
          where b.period_year = $1
            and ($2::uuid is null or b.property_id = $2)
          order by p.name nulls first, c.sort_order nulls first, b.period_month nulls first
          `,
          [year, propertyId ?? null],
        );

        return {
          budgets: rows.map((row) => ({
            id: row.id,
            propertyId: row.property_id,
            propertyName: row.property_name ?? "All properties",
            categoryId: row.category_id,
            categoryLabel: row.category_label ?? "All categories",
            periodYear: row.period_year,
            periodMonth: row.period_month,
            budgeted: { amount: row.amount, currency: row.currency },
            actual: { amount: row.actual_amount, currency: row.currency },
          })),
        };
      });
    },
  );

  app.put(
    "/organisations/:organisationId/budgets",
    {
      schema: {
        params,
        body: z.object({
          propertyId: z.string().uuid().nullable().optional(),
          categoryId: z.string().uuid().nullable().optional(),
          periodYear: z.number().int().min(2000).max(2100),
          periodMonth: z.number().int().min(1).max(12).nullable().optional(),
          amount: decimal,
          currency: z.enum(["NGN", "USD"]),
          note: z.string().max(400).optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "org.settings");

        // The unique constraint spans nullable columns, and in Postgres NULL is
        // never equal to NULL — so ON CONFLICT cannot match a portfolio-wide
        // row. Update-then-insert handles both shapes without pretending the
        // constraint covers a case it does not.
        const { rows: updated } = await client.query<{ id: string }>(
          `
          update public.budgets
             set amount = $6, note = $7
           where organisation_id = $1
             and property_id is not distinct from $2
             and category_id is not distinct from $3
             and period_year = $4
             and period_month is not distinct from $5
             and currency = $8::public.currency_code
           returning id
          `,
          [
            organisationId,
            input.propertyId ?? null,
            input.categoryId ?? null,
            input.periodYear,
            input.periodMonth ?? null,
            input.amount,
            input.note ?? null,
            input.currency,
          ],
        );

        if (updated[0]) return { id: updated[0].id };

        const { rows } = await client.query<{ id: string }>(
          `
          insert into public.budgets
            (organisation_id, property_id, category_id, period_year, period_month,
             amount, currency, note)
          values ($1, $2, $3, $4, $5, $6, $7::public.currency_code, $8)
          returning id
          `,
          [
            organisationId,
            input.propertyId ?? null,
            input.categoryId ?? null,
            input.periodYear,
            input.periodMonth ?? null,
            input.amount,
            input.currency,
            input.note ?? null,
          ],
        );

        const row = rows[0];
        if (!row) throw notFound("Budget");
        return { id: row.id };
      });
    },
  );
}

// --------------------------------------------------------------- helpers

function toExpense(row: Record<string, unknown>) {
  return {
    id: row["id"],
    propertyId: row["property_id"],
    propertyName: row["property_name"],
    unitId: row["unit_id"],
    unitLabel: row["unit_label"],
    categoryId: row["category_id"],
    categoryKey: row["category_key"],
    categoryLabel: row["category_label"],
    workOrderId: row["work_order_id"],
    workOrderReference: row["work_order_reference"],
    vendorId: row["vendor_id"],
    vendorName: row["vendor_name"],
    amount: { amount: row["amount"], currency: row["currency"] },
    description: row["description"],
    reference: row["reference"],
    incurredOn: row["incurred_on"],
    paidOn: row["paid_on"],
    /** True while the agency has not settled it. */
    outstanding: row["outstanding"],
    billableToOwner: row["billable_to_owner"],
    receiptStoragePath: row["receipt_storage_path"],
    createdAt: row["created_at"],
  };
}

/**
 * Keeps a work order's cost equal to the expenses filed against it.
 *
 * The job screen shows a cost and the accounts show expenses; if they can
 * disagree, they eventually will, and an owner querying a repair charge gets
 * two different answers from the same product.
 *
 * Summed in Postgres, and only when every expense on the job shares one
 * currency — a job billed in two currencies has no single cost figure, and
 * inventing one by addition would be worse than leaving it null.
 */
async function syncWorkOrderCost(client: Queryable, workOrderId: string | null): Promise<void> {
  if (!workOrderId) return;

  await client.query(
    `
    with totals as (
      select currency, sum(amount) as amount, count(distinct currency) over () as currencies
      from public.expenses
      where work_order_id = $1
      group by currency
    )
    update public.work_orders w
       set cost_amount   = (select amount from totals where currencies = 1),
           cost_currency = (select currency from totals where currencies = 1)
     where w.id = $1
    `,
    [workOrderId],
  );
}
