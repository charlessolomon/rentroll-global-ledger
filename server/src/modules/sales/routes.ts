import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import {
  loadOrgContext,
  requireInScope,
  requireInternal,
  requirePermission,
  requireVisibility,
} from "../../lib/access.js";
import { conflict, notFound, unprocessable } from "../../lib/errors.js";
import { hasFinerPrecision, precisionMessage, splitInstalments } from "../../lib/instalments.js";

const params = z.object({ organisationId: z.string().uuid() });
const contractParams = params.extend({ contractId: z.string().uuid() });
const milestoneParams = contractParams.extend({ milestoneId: z.string().uuid() });

const decimal = z.string().regex(/^\d+(\.\d{1,4})?$/, "Money must be a decimal string.");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD.");

const FREQUENCY_MONTHS: Record<string, number> = {
  monthly: 1,
  quarterly: 3,
  biannual: 6,
  annual: 12,
};

function contractRow(row: Record<string, unknown>) {
  return {
    id: row["id"] as string,
    reference: row["reference"] as string,
    status: row["status"] as string,
    propertyId: row["property_id"] as string,
    propertyName: row["property_name"] as string,
    unitId: (row["unit_id"] as string | null) ?? null,
    unitLabel: (row["unit_label"] as string | null) ?? null,
    buyer: {
      id: row["buyer_party_id"] as string,
      name: row["buyer_name"] as string,
      email: (row["buyer_email"] as string | null) ?? null,
    },
    price: { amount: row["price_amount"] as string, currency: row["price_currency"] as string },
    contractDate: row["contract_date"] as string,
    completionTarget: (row["completion_target"] as string | null) ?? null,
    completedAt: (row["completed_at"] as string | null) ?? null,
    outstanding: (row["outstanding"] as string | null) ?? "0",
    invoiced: (row["invoiced"] as string | null) ?? "0",
    paid: (row["paid"] as string | null) ?? "0",
  };
}

const SELECT_CONTRACT = `
  select s.id, s.reference, s.status, s.property_id, s.unit_id, s.buyer_party_id,
         s.price_amount::text as price_amount, s.price_currency,
         s.contract_date::text as contract_date,
         s.completion_target::text as completion_target,
         s.completed_at::text as completed_at,
         p.name as property_name,
         u.label as unit_label,
         b.name as buyer_name, b.email as buyer_email,
         coalesce((select sum(c.amount) from public.charges c
                    where c.sales_contract_id = s.id and c.written_off_at is null), 0)::text
           as invoiced,
         coalesce((select sum(c.allocated_amount) from public.charges c
                    where c.sales_contract_id = s.id and c.written_off_at is null), 0)::text
           as paid,
         coalesce((select sum(c.amount - c.allocated_amount) from public.charges c
                    where c.sales_contract_id = s.id and c.written_off_at is null), 0)::text
           as outstanding
    from public.sales_contracts s
    join public.properties p on p.id = s.property_id
    join public.parties b on b.id = s.buyer_party_id
    left join public.units u on u.id = s.unit_id
`;

export async function salesRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/organisations/:organisationId/sales-contracts",
    {
      schema: {
        params,
        querystring: z.object({ status: z.string().max(40).optional() }),
        response: { 200: z.object({ contracts: z.array(z.any()) }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const { status } = request.query;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireInternal(context);
        requireVisibility(context, "sale.view");

        const { rows } = await client.query(
          `${SELECT_CONTRACT}
            where s.organisation_id = $1
              and ($2::text is null or s.status::text = $2)
            order by s.contract_date desc, s.reference`,
          [organisationId, status ?? null],
        );

        return { contracts: rows.map(contractRow) };
      });
    },
  );

  app.get(
    "/organisations/:organisationId/sales-contracts/:contractId",
    {
      schema: { params: contractParams, response: { 200: z.object({}).passthrough() } },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, contractId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireInternal(context);
        requireVisibility(context, "sale.view");

        const { rows } = await client.query(
          `${SELECT_CONTRACT} where s.organisation_id = $1 and s.id = $2`,
          [organisationId, contractId],
        );
        const contract = rows[0];
        if (!contract) throw notFound("Sales contract");

        const plan = await client.query(
          `select id, deposit_amount::text as deposit_amount, instalment_count,
                  frequency, first_due_date::text as first_due_date,
                  generated_at
             from public.instalment_plans where sales_contract_id = $1`,
          [contractId],
        );

        const milestones = await client.query(
          `select id, label, sequence, status, due_date::text as due_date,
                  completed_at::text as completed_at, charge_id
             from public.sale_milestones
            where sales_contract_id = $1 order by sequence`,
          [contractId],
        );

        const charges = await client.query(
          `select id, label, kind, amount::text as amount, currency,
                  due_date::text as due_date,
                  allocated_amount::text as allocated_amount,
                  (amount - allocated_amount)::text as outstanding,
                  written_off_at
             from public.charges
            where sales_contract_id = $1 order by due_date, created_at`,
          [contractId],
        );

        const planRow = plan.rows[0];

        return {
          contract: contractRow(contract),
          instalmentPlan: planRow
            ? {
                id: planRow["id"],
                deposit: {
                  amount: planRow["deposit_amount"],
                  currency: contract["price_currency"],
                },
                instalmentCount: planRow["instalment_count"],
                frequency: planRow["frequency"],
                firstDueDate: planRow["first_due_date"],
                generatedAt: planRow["generated_at"],
              }
            : null,
          milestones: milestones.rows.map((m) => ({
            id: m["id"],
            label: m["label"],
            sequence: m["sequence"],
            status: m["status"],
            dueDate: m["due_date"],
            completedAt: m["completed_at"],
            chargeId: m["charge_id"],
          })),
          charges: charges.rows.map((c) => ({
            id: c["id"],
            label: c["label"],
            kind: c["kind"],
            amount: { amount: c["amount"], currency: c["currency"] },
            dueDate: c["due_date"],
            allocated: c["allocated_amount"],
            outstanding: c["outstanding"],
            writtenOff: c["written_off_at"] !== null,
          })),
        };
      });
    },
  );

  app.post(
    "/organisations/:organisationId/sales-contracts",
    {
      schema: {
        params,
        body: z.object({
          propertyId: z.string().uuid(),
          unitId: z.string().uuid().optional(),
          buyerPartyId: z.string().uuid(),
          reference: z.string().min(1).max(60),
          priceAmount: decimal,
          contractDate: isoDate,
          completionTarget: isoDate.optional(),
          notes: z.string().max(2000).optional(),
        }),
        response: { 201: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const input = request.body;

      const id = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "sale.create");
        requireInScope(context, input.propertyId);

        const jurisdiction = await client.query<{ currency: string }>(
          `select j.currency::text as currency
             from public.properties p
             join public.jurisdictions j on j.code = p.jurisdiction_code
            where p.id = $1 and p.organisation_id = $2`,
          [input.propertyId, organisationId],
        );
        const priceCurrency = jurisdiction.rows[0]?.currency;
        if (!priceCurrency) throw notFound("Property");
        if (hasFinerPrecision(input.priceAmount, priceCurrency)) {
          throw unprocessable(precisionMessage("The price", priceCurrency));
        }

        if (input.unitId) {
          const unit = await client.query(
            `select 1 from public.units where id = $1 and property_id = $2`,
            [input.unitId, input.propertyId],
          );
          if (unit.rowCount === 0) {
            throw unprocessable("That unit does not belong to the property being sold.");
          }
        }

        const existing = await client.query(
          `select 1 from public.sales_contracts
            where organisation_id = $1 and reference = $2`,
          [organisationId, input.reference],
        );
        if (existing.rowCount && existing.rowCount > 0) {
          throw conflict("A sales contract with that reference already exists.");
        }

        const { rows } = await client.query<{ id: string }>(
          `insert into public.sales_contracts
             (organisation_id, property_id, unit_id, buyer_party_id, reference,
              price_amount, price_currency, contract_date, completion_target, notes, created_by)
           values ($1, $2, $3, $4, $5, $6::numeric, $7::public.currency_code,
                   $8::date, $9::date, $10, $11)
           returning id`,
          [
            organisationId,
            input.propertyId,
            input.unitId ?? null,
            input.buyerPartyId,
            input.reference,
            input.priceAmount,
            priceCurrency,
            input.contractDate,
            input.completionTarget ?? null,
            input.notes ?? null,
            auth.id,
          ],
        );

        const row = rows[0];
        if (!row) throw unprocessable("Could not create that sales contract.");
        return row.id;
      });

      reply.code(201);
      return { id };
    },
  );

  app.patch(
    "/organisations/:organisationId/sales-contracts/:contractId",
    {
      schema: {
        params: contractParams,
        body: z.object({
          status: z.enum(["draft", "reserved", "exchanged", "completed", "cancelled"]).optional(),
          completionTarget: isoDate.nullable().optional(),
          notes: z.string().max(2000).nullable().optional(),
        }),
        response: { 200: z.object({ id: z.string().uuid(), status: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, contractId } = request.params;
      const input = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, input.status === "completed" ? "sale.approve" : "sale.create");

        const current = await client.query<{ property_id: string; outstanding: string }>(
          `select s.property_id,
                  coalesce((select sum(c.amount - c.allocated_amount) from public.charges c
                             where c.sales_contract_id = s.id and c.written_off_at is null), 0)::text
                    as outstanding
             from public.sales_contracts s
            where s.id = $1 and s.organisation_id = $2`,
          [contractId, organisationId],
        );
        const row = current.rows[0];
        if (!row) throw notFound("Sales contract");
        requireInScope(context, row.property_id);

        if (input.status === "completed" && Number(row.outstanding) > 0) {
          throw unprocessable(
            `That contract still has ${row.outstanding} outstanding. Record the remaining ` +
              `payments before marking it completed.`,
          );
        }

        const { rows } = await client.query<{ id: string; status: string }>(
          `update public.sales_contracts
              set status = coalesce($3::public.sales_contract_status, status),
                  completion_target = case when $4::boolean then $5::date else completion_target end,
                  notes = case when $6::boolean then $7::text else notes end,
                  completed_at = case
                    when $3::public.sales_contract_status = 'completed' then current_date
                    when $3::public.sales_contract_status is not null then null
                    else completed_at end
            where id = $1 and organisation_id = $2
          returning id, status::text as status`,
          [
            contractId,
            organisationId,
            input.status ?? null,
            input.completionTarget !== undefined,
            input.completionTarget ?? null,
            input.notes !== undefined,
            input.notes ?? null,
          ],
        );

        const updated = rows[0];
        if (!updated) throw notFound("Sales contract");
        return updated;
      });
    },
  );

  app.post(
    "/organisations/:organisationId/sales-contracts/:contractId/instalment-plan",
    {
      schema: {
        params: contractParams,
        body: z.object({
          depositAmount: decimal.default("0"),
          instalmentCount: z.number().int().min(1).max(240),
          frequency: z.enum(["monthly", "quarterly", "biannual", "annual", "milestone"]),
          firstDueDate: isoDate,
        }),
        response: {
          201: z.object({ id: z.string().uuid(), chargesCreated: z.number() }),
        },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, contractId } = request.params;
      const input = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "sale.create");

        const contract = await client.query<{
          property_id: string;
          price_amount: string;
          price_currency: string;
        }>(
          `select property_id, price_amount::text as price_amount, price_currency
             from public.sales_contracts where id = $1 and organisation_id = $2`,
          [contractId, organisationId],
        );
        const row = contract.rows[0];
        if (!row) throw notFound("Sales contract");
        requireInScope(context, row.property_id);

        const existing = await client.query(
          `select generated_at from public.instalment_plans where sales_contract_id = $1`,
          [contractId],
        );
        if (existing.rowCount && existing.rowCount > 0) {
          throw conflict(
            "This contract already has an instalment plan. Delete it before creating another.",
          );
        }

        if (hasFinerPrecision(input.depositAmount, row.price_currency)) {
          throw unprocessable(precisionMessage("The deposit", row.price_currency));
        }
        const money = await splitInstalments(
          client,
          row.price_amount,
          input.depositAmount,
          input.instalmentCount,
          row.price_currency,
        );
        if (Number(money.last) <= 0) {
          throw unprocessable(
            "The deposit leaves nothing to spread across the instalments. Lower it, or reduce the instalment count.",
          );
        }

        const plan = await client.query<{ id: string }>(
          `insert into public.instalment_plans
             (organisation_id, sales_contract_id, deposit_amount, instalment_count,
              frequency, first_due_date, generated_at)
           values ($1, $2, $3::numeric, $4, $5::public.instalment_frequency, $6::date, now())
           returning id`,
          [
            organisationId,
            contractId,
            input.depositAmount,
            input.instalmentCount,
            input.frequency,
            input.firstDueDate,
          ],
        );
        const planRow = plan.rows[0];
        if (!planRow) throw unprocessable("Could not create that instalment plan.");

        let created = 0;

        if (Number(input.depositAmount) > 0) {
          await client.query(
            `insert into public.charges
               (organisation_id, sales_contract_id, kind, label, amount, currency, due_date)
             values ($1, $2, 'deposit', 'Deposit', $3::numeric, $4::public.currency_code, $5::date)`,
            [
              organisationId,
              contractId,
              input.depositAmount,
              row.price_currency,
              input.firstDueDate,
            ],
          );
          created += 1;
        }

        const months = FREQUENCY_MONTHS[input.frequency];

        for (let i = 0; i < input.instalmentCount; i += 1) {
          const amount = i === input.instalmentCount - 1 ? money.last : money.each;
          const label = `Instalment ${i + 1} of ${input.instalmentCount}`;

          await client.query(
            `insert into public.charges
               (organisation_id, sales_contract_id, kind, label, amount, currency, due_date)
             values ($1, $2, 'other', $3, $4::numeric, $5::public.currency_code,
                     case when $7::int is null then $6::date
                          else ($6::date + make_interval(months => $7::int * $8::int)) end)`,
            [
              organisationId,
              contractId,
              label,
              amount,
              row.price_currency,
              input.firstDueDate,
              months ?? null,
              i,
            ],
          );
          created += 1;
        }

        return { id: planRow.id, chargesCreated: created };
      });

      reply.code(201);
      return result;
    },
  );

  app.post(
    "/organisations/:organisationId/sales-contracts/:contractId/milestones",
    {
      schema: {
        params: contractParams,
        body: z.object({
          label: z.string().min(1).max(200),
          sequence: z.number().int().min(0).max(999),
          dueDate: isoDate.optional(),
          chargeId: z.string().uuid().optional(),
        }),
        response: { 201: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, contractId } = request.params;
      const input = request.body;

      const id = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "sale.create");

        const contract = await client.query<{ property_id: string }>(
          `select property_id from public.sales_contracts
            where id = $1 and organisation_id = $2`,
          [contractId, organisationId],
        );
        const row = contract.rows[0];
        if (!row) throw notFound("Sales contract");
        requireInScope(context, row.property_id);

        if (input.chargeId) {
          const charge = await client.query(
            `select 1 from public.charges where id = $1 and sales_contract_id = $2`,
            [input.chargeId, contractId],
          );
          if (charge.rowCount === 0) {
            throw unprocessable("That charge does not belong to this sales contract.");
          }
        }

        const { rows } = await client.query<{ id: string }>(
          `insert into public.sale_milestones
             (organisation_id, sales_contract_id, label, sequence, due_date, charge_id)
           values ($1, $2, $3, $4, $5::date, $6)
           on conflict (sales_contract_id, sequence) do nothing
           returning id`,
          [
            organisationId,
            contractId,
            input.label,
            input.sequence,
            input.dueDate ?? null,
            input.chargeId ?? null,
          ],
        );

        const created = rows[0];
        if (!created) throw conflict("A milestone already occupies that position.");
        return created.id;
      });

      reply.code(201);
      return { id };
    },
  );

  app.patch(
    "/organisations/:organisationId/sales-contracts/:contractId/milestones/:milestoneId",
    {
      schema: {
        params: milestoneParams,
        body: z.object({
          status: z.enum(["pending", "in_progress", "complete", "verified"]),
        }),
        response: { 200: z.object({ id: z.string().uuid(), status: z.string() }) },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, contractId, milestoneId } = request.params;
      const { status } = request.body;

      return withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "sale.create");

        const contract = await client.query<{ property_id: string }>(
          `select property_id from public.sales_contracts
            where id = $1 and organisation_id = $2`,
          [contractId, organisationId],
        );
        const row = contract.rows[0];
        if (!row) throw notFound("Sales contract");
        requireInScope(context, row.property_id);

        const done = status === "complete" || status === "verified";

        const { rows } = await client.query<{ id: string; status: string }>(
          `update public.sale_milestones
              set status = $3::public.milestone_status,
                  completed_at = case when $4::boolean then current_date else null end
            where id = $1 and sales_contract_id = $2
          returning id, status::text as status`,
          [milestoneId, contractId, status, done],
        );

        const updated = rows[0];
        if (!updated) throw notFound("Milestone");
        return updated;
      });
    },
  );

  app.post(
    "/organisations/:organisationId/sales-contracts/:contractId/payments",
    {
      schema: {
        params: contractParams,
        body: z.object({
          amount: decimal.refine((v) => Number(v) > 0, "Amount must be greater than zero."),
          receivedOn: isoDate,
          method: z.enum(["card", "transfer", "cash", "ussd", "pos", "ach"]),
          reference: z.string().trim().min(1).max(120),
          note: z.string().max(1000).optional(),
        }),
        response: {
          201: z.object({
            id: z.string().uuid(),
            allocated: z.number().int(),
            unallocated: z.string(),
          }),
        },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId, contractId } = request.params;
      const body = request.body;

      const result = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "payment.record");

        const contract = await client.query<{
          property_id: string;
          buyer_party_id: string;
          price_currency: string;
          status: string;
        }>(
          `select property_id, buyer_party_id, price_currency, status::text as status
             from public.sales_contracts where id = $1 and organisation_id = $2`,
          [contractId, organisationId],
        );
        const row = contract.rows[0];
        if (!row) throw notFound("Sales contract");
        requireInScope(context, row.property_id);

        if (row.status === "cancelled") {
          throw unprocessable(
            "That contract is cancelled. Payments cannot be recorded against it.",
          );
        }
        if (hasFinerPrecision(body.amount, row.price_currency)) {
          throw unprocessable(precisionMessage("The amount", row.price_currency));
        }

        const inserted = await client.query<{ id: string }>(
          `insert into public.payments
             (organisation_id, sales_contract_id, party_id, amount, currency, received_on,
              method, reference, note, recorded_by)
           values ($1, $2, $3, $4::numeric, $5::public.currency_code, $6::date,
                   $7::public.payment_method, $8, $9, $10)
           returning id`,
          [
            organisationId,
            contractId,
            row.buyer_party_id,
            body.amount,
            row.price_currency,
            body.receivedOn,
            body.method,
            body.reference,
            body.note ?? null,
            auth.id,
          ],
        );
        const paymentId = inserted.rows[0]?.id;
        if (!paymentId) throw unprocessable("The payment could not be recorded.");

        const open = await client.query<{ id: string; outstanding: string }>(
          `select id, (amount - allocated_amount)::text as outstanding
             from public.charges
            where sales_contract_id = $1
              and written_off_at is null
              and allocated_amount < amount
            order by due_date, label`,
          [contractId],
        );

        let remaining = body.amount;
        let allocated = 0;

        for (const charge of open.rows) {
          const step = await client.query<{ take: string; left: string }>(
            `select least($1::numeric, $2::numeric)::text        as take,
                    greatest($1::numeric - $2::numeric, 0)::text as left`,
            [remaining, charge.outstanding],
          );
          const split = step.rows[0];
          if (!split || Number(split.take) <= 0) break;

          await client.query(
            `insert into public.allocations
               (organisation_id, payment_id, charge_id, amount, created_by)
             values ($1, $2, $3, $4::numeric, $5)`,
            [organisationId, paymentId, charge.id, split.take, auth.id],
          );

          allocated += 1;
          remaining = split.left;
          if (Number(remaining) <= 0) break;
        }

        return { id: paymentId, allocated, unallocated: remaining };
      });

      reply.code(201);
      return result;
    },
  );
}
