create type public.background_check_status as enum (
  'not_started', 'in_progress', 'clear', 'concerns', 'not_required'
);

alter table public.applications
  add column background_check_status public.background_check_status not null default 'not_started',
  add column background_check_updated_at timestamptz,
  add column background_check_updated_by uuid references public.users (id) on delete set null,
  add column source text not null default 'public_form'
    check (source in ('public_form', 'email', 'staff'));

create type public.work_order_intake as enum (
  'tenant_app', 'phone', 'whatsapp', 'email', 'walk_in', 'staff'
);

alter table public.work_orders
  add column intake_channel public.work_order_intake,
  add column completed_on date;

alter table public.work_orders disable trigger work_orders_set_updated_at;
alter table public.work_orders disable trigger work_orders_audit;

update public.work_orders w
   set intake_channel = case
         when exists (
           select 1 from public.work_order_events e
            where e.work_order_id = w.id and e.note = 'Reported by the tenant'
         ) then 'tenant_app'::public.work_order_intake
         else 'staff'::public.work_order_intake
       end;

update public.work_orders
   set completed_on = (closed_at at time zone 'UTC')::date
 where status = 'closed' and closed_at is not null;

alter table public.work_orders enable trigger work_orders_set_updated_at;
alter table public.work_orders enable trigger work_orders_audit;

alter table public.work_orders
  alter column intake_channel set default 'staff',
  alter column intake_channel set not null;

create type public.contact_channel as enum ('phone', 'whatsapp', 'sms', 'email', 'in_person');
create type public.contact_direction as enum ('outbound', 'inbound');

create table public.work_order_contacts (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  work_order_id   uuid not null references public.work_orders (id) on delete cascade,
  channel         public.contact_channel not null,
  direction       public.contact_direction not null default 'outbound',
  contacted_at    timestamptz not null,
  summary         text not null check (length(btrim(summary)) between 1 and 2000),
  recorded_by     uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now()
);

create index work_order_contacts_order_idx
  on public.work_order_contacts (work_order_id, contacted_at desc);

create constraint trigger work_order_contacts_organisation_check
  after insert or update of organisation_id, work_order_id on public.work_order_contacts
  deferrable initially immediate
  for each row execute function app_private.assert_child_organisation('work_order_id', 'work_orders');

create trigger work_order_contacts_append_only
  before update or delete on public.work_order_contacts
  for each row execute function app_private.reject_mutation();

create trigger work_order_contacts_audit
  after insert on public.work_order_contacts
  for each row execute function app_private.audit_row('{}', 'WorkOrderContact');

alter table public.work_order_contacts enable row level security;
alter table public.work_order_contacts force row level security;

create policy work_order_contacts_select on public.work_order_contacts
  for select to authenticated
  using (
    (select app_private.organisation_visible(work_order_contacts.organisation_id))
    and exists (select 1 from public.work_orders w where w.id = work_order_contacts.work_order_id)
  );

create policy work_order_contacts_write_insert on public.work_order_contacts
  for insert to authenticated
  with check (
    (select app_private.organisation_visible(work_order_contacts.organisation_id))
    and (select app_private.has_permission(work_order_contacts.organisation_id, 'workorder.close'))
    and exists (select 1 from public.work_orders w where w.id = work_order_contacts.work_order_id)
  );

grant select, insert on public.work_order_contacts to authenticated;

alter table public.inspections
  add column submission_due_on date,
  add column condition_form_path text,
  add column submission_photo_paths text[] not null default '{}',
  add column submitted_at timestamptz,
  add column submitted_via text
    check (submitted_via in ('tenant_portal', 'whatsapp', 'email', 'in_person')),
  add column submission_recorded_by uuid references public.users (id) on delete set null,
  add constraint inspections_submission_shape check (
    submitted_at is null
    or (
      condition_form_path is not null
      and cardinality(submission_photo_paths) > 0
      and submitted_via is not null
    )
  );

insert into public.jurisdiction_statutory_deadlines (jurisdiction_rule_id, key, label, days, anchor)
select r.id, 'move_in_condition_report', 'Tenant move-in condition report submitted', 7, 'move_in'
  from public.jurisdictions j
  cross join lateral public.jurisdiction_rule_at(j.code, current_date) r
 where r.id is not null
on conflict (jurisdiction_rule_id, key) do nothing;

update public.inspections i
   set submission_due_on = t.start_date + d.days
  from public.tenancies t
  join public.properties p on p.id = t.property_id
  cross join lateral public.jurisdiction_rule_at(p.jurisdiction_code, t.start_date) r
  join public.jurisdiction_statutory_deadlines d
    on d.jurisdiction_rule_id = r.id and d.key = 'move_in_condition_report'
 where i.tenancy_id = t.id
   and i.kind = 'move_in'
   and i.submission_due_on is null;

alter table public.organisations
  add column inbound_email_token_hash text unique;

create table public.inbound_application_emails (
  id               uuid primary key default extensions.gen_random_uuid(),
  organisation_id  uuid not null references public.organisations (id) on delete cascade,
  message_id       text,
  from_address     extensions.citext not null,
  from_name        text,
  subject          text not null default '',
  body_text        text not null default '' check (length(body_text) <= 50000),
  attachment_paths text[] not null default '{}',
  received_at      timestamptz not null default now(),
  status           text not null default 'new' check (status in ('new', 'converted', 'dismissed')),
  application_id   uuid references public.applications (id) on delete set null,
  handled_by       uuid references public.users (id) on delete set null,
  handled_at       timestamptz,
  constraint inbound_application_emails_message_once unique (organisation_id, message_id),
  constraint inbound_application_emails_converted_shape
    check (status <> 'converted' or application_id is not null)
);

create index inbound_application_emails_org_idx
  on public.inbound_application_emails (organisation_id, status, received_at desc);

create trigger inbound_application_emails_audit
  after insert or update or delete on public.inbound_application_emails
  for each row execute function app_private.audit_row('{body_text}', 'InboundApplicationEmail');

alter table public.inbound_application_emails enable row level security;
alter table public.inbound_application_emails force row level security;

create policy inbound_application_emails_select on public.inbound_application_emails
  for select to authenticated
  using (
    (select app_private.organisation_visible(inbound_application_emails.organisation_id))
    and (select app_private.has_permission(inbound_application_emails.organisation_id, 'application.review'))
    and (select app_private.property_scope(inbound_application_emails.organisation_id)) is null
  );

create policy inbound_application_emails_write_update on public.inbound_application_emails
  for update to authenticated
  using (
    (select app_private.organisation_visible(inbound_application_emails.organisation_id))
    and (select app_private.has_permission(inbound_application_emails.organisation_id, 'application.review'))
    and (select app_private.property_scope(inbound_application_emails.organisation_id)) is null
  )
  with check (
    (select app_private.organisation_visible(inbound_application_emails.organisation_id))
    and (select app_private.has_permission(inbound_application_emails.organisation_id, 'application.review'))
    and (select app_private.property_scope(inbound_application_emails.organisation_id)) is null
  );

grant select, update on public.inbound_application_emails to authenticated;
