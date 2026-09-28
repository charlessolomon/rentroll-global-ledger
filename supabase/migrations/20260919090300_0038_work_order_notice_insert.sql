create or replace function app_private.work_order_notice_allowed(
  p_organisation_id uuid,
  p_subject_id uuid,
  p_party_id uuid,
  p_destination text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.work_order_events e
      join public.work_orders w on w.id = e.work_order_id
      join public.parties pa on pa.id = w.reported_by_party_id
     where e.id = p_subject_id
       and e.organisation_id = p_organisation_id
       and e.actor_user_id = auth.uid()
       and pa.id = p_party_id
       and p_destination in (pa.email::text, pa.phone)
  );
$$;

revoke all on function app_private.work_order_notice_allowed(uuid, uuid, uuid, text) from public;
grant execute on function app_private.work_order_notice_allowed(uuid, uuid, uuid, text) to authenticated;

drop policy if exists notifications_write_insert on public.notifications;
create policy notifications_write_insert on public.notifications
  for insert to authenticated
  with check (
    (select app_private.organisation_visible(notifications.organisation_id))
    and (
      (select app_private.is_internal(notifications.organisation_id))
      or (
        notifications.alert_key = 'work_order_status'
        and notifications.subject_type = 'WorkOrderEvent'
        and app_private.work_order_notice_allowed(
          notifications.organisation_id,
          notifications.subject_id,
          notifications.party_id,
          notifications.destination
        )
      )
    )
  );

drop policy if exists work_order_contacts_select on public.work_order_contacts;
create policy work_order_contacts_select on public.work_order_contacts
  for select to authenticated
  using (
    (select app_private.organisation_visible(work_order_contacts.organisation_id))
    and (select app_private.is_internal(work_order_contacts.organisation_id))
    and exists (select 1 from public.work_orders w where w.id = work_order_contacts.work_order_id)
  );

drop policy if exists work_order_contacts_write_insert on public.work_order_contacts;
create policy work_order_contacts_write_insert on public.work_order_contacts
  for insert to authenticated
  with check (
    (select app_private.organisation_visible(work_order_contacts.organisation_id))
    and (select app_private.is_internal(work_order_contacts.organisation_id))
    and (select app_private.has_permission(work_order_contacts.organisation_id, 'workorder.close'))
    and exists (select 1 from public.work_orders w where w.id = work_order_contacts.work_order_id)
  );
