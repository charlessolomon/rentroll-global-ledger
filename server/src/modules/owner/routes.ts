import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { readAsUser, withUser } from "../../lib/db.js";
import { contextFrom } from "../../lib/request-context.js";
import { loadOrgContext, requirePermission, requireVisibility } from "../../lib/access.js";
import { notFound } from "../../lib/errors.js";

/**
 * THE OWNER INTERFACE.
 *
 * Calm and sparse. Few figures, set large. Opened monthly, not daily.
 *
 * THE CORE CUSTOMER LIVES IN THE USA AND OWNS IN LAGOS. Their headline figure
 * follows THEIR OWN reporting currency — the one on their party row — with the
 * operating figure, the exchange rate and the rate date beneath it. That is not
 * the organisation's reporting currency: Ashgrove reports in naira, and Tolu
 * reads in dollars, and both are correct at the same time.
 *
 * The session payload only ever carried the ORGANISATION's currency, so this
 * endpoint is where the person's own currency finally becomes available.
 *
 * A rate is never invented. If no fx_rate row covers the period, the converted
 * figure is omitted entirely rather than shown at a guessed rate — an owner
 * making a decision on a fabricated conversion is worse than one who has to ask.
 */

const params = z.object({ organisationId: z.string().uuid() });

export async function ownerRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get(
    "/organisations/:organisationId/owner",
    {
      schema: {
        params,
        response: {
          200: z.object({
            owner: z.any(),
            properties: z.array(z.any()),
            income: z.array(z.any()),
            expenses: z.array(z.any()),
            statements: z.array(z.any()),
            fx: z.any(),
          }),
        },
      },
    },
    async (request) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;

      return readAsUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requireVisibility(context, "statement.view");

        // The party row for the signed-in person. This is where an owner's OWN
        // reporting currency lives — the session only ever knew the
        // organisation's.
        const ownerRows = await client.query(
          `select pa.id, pa.name, pa.email, pa.phone, pa.avatar_url,
                  pa.country, pa.reporting_currency
             from public.parties pa
            where pa.user_id = $1`,
          [auth.id],
        );
        const owner = ownerRows.rows[0];

        // NOT a 404. Staff hold statement.view and can legitimately open this
        // screen, but they have no party row of their own, and answering "this
        // resource does not exist" to a request that was perfectly valid sends
        // the client to its error state and logs a 404 on every load.
        //
        // An empty payload is the truthful answer: there is no owner record for
        // you here. The screen says so in words instead of showing a failure.
        if (!owner) {
          return {
            owner: null,
            properties: [],
            income: [],
            expenses: [],
            statements: [],
            fx: null,
          };
        }

        // RLS returns only properties Ownership links to this person.
        const properties = await client.query(
          `
          select p.id, p.name, p.address_line, p.city, p.jurisdiction_code,
                 p.cover_photo_url, p.property_type,
                 o.share_percent::text as share_percent,
                 (select count(*) from public.units u
                   where u.property_id = p.id and u.archived_at is null)::int as unit_count,
                 (select count(*) from public.units u
                   where u.property_id = p.id and u.status = 'occupied')::int as occupied_count,
                 coalesce((
                   select json_agg(json_build_object('currency', x.currency, 'amount', x.total::text)
                                   order by x.currency)
                   from (
                     select t.rent_currency as currency,
                            sum(t.rent_amount * (12.0 / case t.rent_cycle
                                  when 'annual' then 12 when 'biannual' then 6
                                  when 'quarterly' then 3 else 1 end)) as total
                     from public.tenancies t
                     where t.property_id = p.id and t.status in ('active','expiring')
                     group by t.rent_currency
                   ) x
                 ), '[]'::json) as rent_roll
          from public.properties p
          join public.ownerships o on o.property_id = p.id and o.party_id = $1
          where p.archived_at is null
            and (o.to_date is null or o.to_date >= current_date)
          order by p.name
          `,
          [owner.id],
        );

        // Money actually received this year, grouped by currency. Not billed —
        // an owner cares what arrived.
        const income = await client.query(
          `
          select p.currency, sum(p.amount)::text as amount
          from public.payments p
          where p.voided_at is null
            and p.received_on >= date_trunc('year', current_date)
          group by p.currency
          `,
        );

        // Maintenance actually spent on their buildings, same period.
        const expenses = await client.query(
          `
          select w.cost_currency as currency, sum(w.cost_amount)::text as amount
          from public.work_orders w
          where w.cost_amount is not null
            and w.closed_at >= date_trunc('year', current_date)
          group by w.cost_currency
          `,
        );

        const statements = await client.query(
          `
          select s.id, s.period_start, s.period_end,
                 s.income_amount::text as income_amount,
                 s.expenses_amount::text as expenses_amount,
                 s.management_fee_amount::text as management_fee_amount,
                 s.net_due_amount::text as net_due_amount, s.currency,
                 s.reporting_currency, s.reporting_net_due::text as reporting_net_due,
                 s.fx_rate::text as fx_rate, s.fx_date, s.sent_at, s.note,
                 p.name as property_name
          from public.owner_statements s
          left join public.properties p on p.id = s.property_id
          where s.party_id = $1
          order by s.period_end desc
          limit 24
          `,
          [owner.id],
        );

        // The most recent rate into the OWNER's currency. Null when none has
        // been captured — the client then shows native figures only.
        const fx = await client.query(
          `
          select base_currency, quote_currency, rate::text as rate, as_of_date, source
          from public.fx_rates
          where quote_currency = $1
          order by as_of_date desc
          limit 1
          `,
          [owner.reporting_currency],
        );

        return {
          owner: {
            id: owner.id,
            name: owner.name,
            email: owner.email,
            phone: owner.phone,
            avatarUrl: owner.avatar_url,
            country: owner.country,
            /** The PERSON's currency, not the organisation's. */
            reportingCurrency: owner.reporting_currency,
          },
          properties: properties.rows.map((p) => ({
            id: p.id,
            name: p.name,
            addressLine: p.address_line,
            city: p.city,
            jurisdictionCode: p.jurisdiction_code,
            coverPhotoUrl: p.cover_photo_url,
            propertyType: p.property_type,
            sharePercent: p.share_percent,
            unitCount: p.unit_count,
            occupiedCount: p.occupied_count,
            rentRoll: p.rent_roll,
          })),
          income: income.rows,
          expenses: expenses.rows,
          statements: statements.rows.map((s) => ({
            id: s.id,
            periodStart: s.period_start,
            periodEnd: s.period_end,
            income: { amount: s.income_amount, currency: s.currency },
            expenses: { amount: s.expenses_amount, currency: s.currency },
            managementFee: { amount: s.management_fee_amount, currency: s.currency },
            netDue: { amount: s.net_due_amount, currency: s.currency },
            reportingCurrency: s.reporting_currency,
            reportingNetDue: s.reporting_net_due,
            fxRate: s.fx_rate,
            fxDate: s.fx_date,
            sentAt: s.sent_at,
            note: s.note,
            propertyName: s.property_name,
          })),
          fx: fx.rows[0]
            ? {
                base: fx.rows[0].base_currency,
                quote: fx.rows[0].quote_currency,
                rate: fx.rows[0].rate,
                asOf: fx.rows[0].as_of_date,
                source: fx.rows[0].source,
              }
            : null,
        };
      });
    },
  );

  /**
   * Produce a statement for a period.
   *
   * THE RATE IS STORED, NOT REFERENCED. A statement must reproduce years later,
   * and a live feed will have moved. The rate used and the date it was quoted
   * are written onto the row, so re-opening a 2024 statement shows what the
   * owner was actually told in 2024.
   */
  app.post(
    "/organisations/:organisationId/owner-statements",
    {
      schema: {
        params,
        body: z.object({
          partyId: z.string().uuid(),
          propertyId: z.string().uuid().nullable().optional(),
          periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          note: z.string().max(2000).optional(),
        }),
        response: { 201: z.object({ id: z.string().uuid() }) },
      },
    },
    async (request, reply) => {
      const auth = await fastify.requireAuth(request);
      const { organisationId } = request.params;
      const body = request.body;

      const id = await withUser(contextFrom(request, organisationId), async (client) => {
        const context = await loadOrgContext(client, auth, organisationId);
        requirePermission(context, "statement.send");

        const partyRows = await client.query<{ reporting_currency: "NGN" | "USD" }>(
          "select reporting_currency from public.parties where id = $1",
          [body.partyId],
        );
        const party = partyRows.rows[0];
        if (!party) throw notFound("Owner");

        // Everything received and spent in the period, in the operating
        // currency. Postgres does the arithmetic in numeric so no JS float ever
        // touches a figure an owner is paid on.
        const totals = await client.query<{
          currency: "NGN" | "USD";
          income: string;
          expenses: string;
        }>(
          `
          with received as (
            select p.currency, sum(p.amount) as amount
            from public.payments p
            where p.voided_at is null
              and p.received_on between $1::date and $2::date
              and ($3::uuid is null or exists (
                    select 1 from public.tenancies t
                    where t.id = p.tenancy_id and t.property_id = $3))
            group by p.currency
          ),
          spent as (
            select w.cost_currency as currency, sum(w.cost_amount) as amount
            from public.work_orders w
            where w.cost_amount is not null
              and w.closed_at between $1::date and $2::date + 1
              and ($3::uuid is null or w.property_id = $3)
            group by w.cost_currency
          )
          select coalesce(r.currency, s.currency) as currency,
                 coalesce(r.amount, 0)::text as income,
                 coalesce(s.amount, 0)::text as expenses
          from received r
          full outer join spent s on s.currency = r.currency
          `,
          [body.periodStart, body.periodEnd, body.propertyId ?? null],
        );

        const line = totals.rows[0];
        const currency = line?.currency ?? "NGN";
        const income = line?.income ?? "0";
        const expenses = line?.expenses ?? "0";

        // The rate as it stood at the END of the period, not today's.
        const fxRows = await client.query<{ rate: string; as_of_date: string }>(
          `
          select rate::text as rate, as_of_date
          from public.fx_rates
          where base_currency = $1 and quote_currency = $2 and as_of_date <= $3::date
          order by as_of_date desc
          limit 1
          `,
          [currency, party.reporting_currency, body.periodEnd],
        );
        const fx = party.reporting_currency === currency ? null : (fxRows.rows[0] ?? null);

        const inserted = await client.query<{ id: string }>(
          `
          insert into public.owner_statements
            (organisation_id, party_id, property_id, period_start, period_end,
             income_amount, expenses_amount, management_fee_amount, net_due_amount, currency,
             reporting_currency, reporting_net_due, fx_rate, fx_date, note)
          values (
            $1, $2, $3, $4::date, $5::date,
            $6::numeric, $7::numeric,
            -- Management fee: the organisation's cut of what was collected.
            round($6::numeric * 0.10, 4),
            $6::numeric - $7::numeric - round($6::numeric * 0.10, 4),
            $8::public.currency_code,
            $9::public.currency_code,
            case when $10::numeric is null then null
                 else round(($6::numeric - $7::numeric - round($6::numeric * 0.10, 4)) * $10::numeric, 4) end,
            $10::numeric, $11::date, $12
          )
          returning id
          `,
          [
            organisationId,
            body.partyId,
            body.propertyId ?? null,
            body.periodStart,
            body.periodEnd,
            income,
            expenses,
            currency,
            // Only claim a reporting currency when a rate actually exists to
            // support it; the table's own constraint enforces the same pairing.
            fx ? party.reporting_currency : null,
            fx?.rate ?? null,
            fx?.as_of_date ?? null,
            body.note ?? null,
          ],
        );

        const row = inserted.rows[0];
        if (!row) throw notFound("Statement");
        return row.id;
      });

      reply.code(201);
      return { id };
    },
  );
}
