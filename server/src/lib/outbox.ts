import { randomUUID } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import type { Queryable } from "./db.js";
import { drainNotifications } from "../jobs/notifications.js";
import { render } from "./notify.js";

const STATUS_WORDS: Record<string, string> = {
  open: "open",
  assigned: "assigned to a tradesperson",
  in_progress: "in progress",
  on_hold: "on hold",
  closed: "completed",
  cancelled: "cancelled",
};

const REGIONAL_CHANNELS: Record<string, readonly string[]> = {
  NG: ["email", "whatsapp"],
  US: ["email", "sms"],
};

export async function queueWorkOrderStatusNotifications(
  client: Queryable,
  input: { organisationId: string; workOrderId: string; eventId: string; toStatus: string },
): Promise<string[]> {
  const { rows: orderRows } = await client.query<{
    reference: string;
    title: string;
    party_id: string | null;
    email: string | null;
    phone: string | null;
    country: string;
  }>(
    `
    select w.reference, w.title, pa.id as party_id, pa.email::text as email, pa.phone,
           j.country::text as country
      from public.work_orders w
      join public.properties p on p.id = w.property_id
      join public.jurisdictions j on j.code = p.jurisdiction_code
      left join public.parties pa on pa.id = w.reported_by_party_id
     where w.id = $1
    `,
    [input.workOrderId],
  );

  const order = orderRows[0];
  if (!order || !order.party_id) return [];

  const { rows: templates } = await client.query<{
    channel: string;
    subject: string | null;
    body: string;
  }>(
    `
    select distinct on (nt.channel) nt.channel, nt.subject, nt.body
      from public.notification_templates nt
     where nt.alert_key = 'work_order_status'
       and nt.enabled
       and (nt.organisation_id = $1 or nt.organisation_id is null)
     order by nt.channel, nt.organisation_id nulls last
    `,
    [input.organisationId],
  );

  const values = {
    title: order.title,
    reference: order.reference,
    status: STATUS_WORDS[input.toStatus] ?? input.toStatus.replace(/_/g, " "),
  };

  const ids: string[] = [];
  for (const template of templates) {
    if (template.channel === "in_app") continue;
    if (!(REGIONAL_CHANNELS[order.country] ?? ["email"]).includes(template.channel)) continue;
    const destination = template.channel === "email" ? order.email : order.phone;
    if (!destination) continue;

    const id = randomUUID();
    const { rowCount } = await client.query(
      `
      insert into public.notifications
        (id, organisation_id, alert_key, channel, subject_type, subject_id,
         party_id, destination, rendered_subject, rendered_body)
      values ($8, $1, 'work_order_status', $2::public.notification_channel, 'WorkOrderEvent', $3,
              $4, $5, $6, $7)
      on conflict (alert_key, subject_type, subject_id, channel, destination) do nothing
      `,
      [
        input.organisationId,
        template.channel,
        input.eventId,
        order.party_id,
        destination,
        template.subject ? render(template.subject, values) : null,
        render(template.body, values),
        id,
      ],
    );
    if (rowCount) ids.push(id);
  }

  return ids;
}

export function dispatchNow(ids: readonly string[], log: FastifyBaseLogger): void {
  if (ids.length === 0) return;
  void drainNotifications(ids.length, ids).then(
    (result) => log.info({ ...result, ids }, "outbox dispatched immediately"),
    (error: unknown) =>
      log.warn({ err: error, ids }, "immediate dispatch failed; the scheduled drain will retry"),
  );
}
