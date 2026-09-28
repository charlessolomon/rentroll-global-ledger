grant insert on public.notifications to authenticated;

drop policy if exists notifications_write_insert on public.notifications;
create policy notifications_write_insert on public.notifications
  for insert to authenticated
  with check (
    (select app_private.organisation_visible(notifications.organisation_id))
    and (select app_private.is_internal(notifications.organisation_id))
  );

insert into public.notification_templates (organisation_id, alert_key, channel, locale, subject, body)
select null, 'work_order_status', 'sms', 'en', null,
       '{{organisation_name}}: your repair {{reference}} "{{title}}" is now {{status}}.'
 where not exists (
   select 1 from public.notification_templates
    where organisation_id is null and alert_key = 'work_order_status' and channel = 'sms' and locale = 'en'
 );
