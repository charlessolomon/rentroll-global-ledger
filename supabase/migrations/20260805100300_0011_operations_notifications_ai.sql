-- =============================================================================
-- Rentroll — 0011 maintenance, statements, notifications and AI
--
-- Completes the schema. Three things here are worth reading before changing:
--
-- NOTIFICATIONS USE AN OUTBOX. Rows are written in the same transaction as the
-- event that caused them, then a worker sends them. Sending inside the
-- transaction would mean a rolled-back payment could still have emailed a
-- receipt, and a provider outage would fail the payment.
--
-- AI IS LOGGED, NOT TRUSTED. Every draft is recorded with who sent it and
-- whether they edited it first. The application-summary feature must not
-- score, rate, rank or recommend, and there is deliberately no column in which
-- to put a score.
--
-- THE VENDOR RELATIONSHIP COMPLETES ACCESS LAYER 2. A vendor reaches work
-- orders assigned to them, and nothing else — not the property, not the
-- tenancy, and no money at all.
-- =============================================================================

create type public.work_order_status as enum ('open', 'assigned', 'in_progress', 'on_hold', 'closed', 'cancelled');
create type public.work_order_urgency as enum ('low', 'normal', 'high', 'emergency');
create type public.notification_channel as enum ('email', 'sms', 'whatsapp', 'in_app');
create type public.notification_state as enum ('queued', 'sending', 'sent', 'failed', 'suppressed');

-- ----------------------------------------------------------------- vendors

create table public.vendors (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  -- Set when the vendor has a login. Absent for a number in a notebook.
  party_id        uuid references public.parties (id) on delete set null,

  name            text not null check (length(btrim(name)) between 1 and 200),
  trade           text not null,
  phone           text,
  email           extensions.citext,
  avatar_url      text,

  rate_amount     public.money_amount check (rate_amount >= 0),
  rate_currency   public.currency_code,
  rate_unit       text,

  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint vendors_rate_paired check (num_nulls(rate_amount, rate_currency) <> 1)
);

comment on column public.vendors.party_id is
  'Links the vendor to a person record when they have a login. jobs_completed '
  'is deliberately NOT a column here: it is derived from work orders, and a '
  'counter would drift the first time one was reopened.';

create index vendors_org_idx on public.vendors (organisation_id) where active;

create trigger vendors_set_updated_at
  before update on public.vendors
  for each row execute function app_private.set_updated_at();

-- ----------------------------------------------------------------- work orders

create table public.work_orders (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  property_id     uuid not null references public.properties (id) on delete cascade,
  unit_id         uuid references public.units (id) on delete set null,

  reference       text not null,
  title           text not null check (length(btrim(title)) between 1 and 200),
  description     text not null default '',
  category        text,
  urgency         public.work_order_urgency not null default 'normal',
  status          public.work_order_status not null default 'open',

  vendor_id       uuid references public.vendors (id) on delete set null,
  assigned_user_id uuid references public.users (id) on delete set null,

  cost_amount     public.money_amount check (cost_amount >= 0),
  cost_currency   public.currency_code,

  reported_on     timestamptz not null default now(),
  reported_by_party_id uuid references public.parties (id) on delete set null,
  closed_at       timestamptz,
  close_note      text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint work_orders_cost_paired check (num_nulls(cost_amount, cost_currency) <> 1),
  constraint work_orders_reference_unique unique (organisation_id, reference),
  -- Close-out requires photographic evidence, enforced by the API against
  -- work_order_photos; the note is the minimum recorded here.
  constraint work_orders_closed_shape check (status <> 'closed' or closed_at is not null)
);

create index work_orders_property_idx on public.work_orders (property_id, status);
create index work_orders_vendor_idx on public.work_orders (vendor_id) where vendor_id is not null;
create index work_orders_open_idx on public.work_orders (organisation_id, urgency)
  where status in ('open', 'assigned', 'in_progress');

create trigger work_orders_set_updated_at
  before update on public.work_orders
  for each row execute function app_private.set_updated_at();

create trigger work_orders_audit
  after insert or update or delete on public.work_orders
  for each row execute function app_private.audit_row('{}', 'WorkOrder');

create table public.work_order_events (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  work_order_id   uuid not null references public.work_orders (id) on delete cascade,

  from_status     public.work_order_status,
  to_status       public.work_order_status not null,
  note            text,
  photo_storage_paths text[] not null default '{}',

  actor_user_id   uuid references public.users (id) on delete set null,
  occurred_at     timestamptz not null default now()
);

comment on table public.work_order_events is
  'The status timeline, with photographs at each step. This is what a field '
  'worker builds on a phone and what an owner reads later.';

create index work_order_events_order_idx on public.work_order_events (work_order_id, occurred_at);

create table public.inspections (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  property_id     uuid not null references public.properties (id) on delete cascade,
  unit_id         uuid references public.units (id) on delete set null,
  tenancy_id      uuid references public.tenancies (id) on delete set null,

  kind            text not null,
  scheduled_for   date,
  completed_at    timestamptz,
  inspector_user_id uuid references public.users (id) on delete set null,
  checklist       jsonb not null default '[]'::jsonb,
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on column public.inspections.checklist is
  'Photo checklist items as [{key, label, ok, photoPath, note}]. Move-in and '
  'move-out inspections are the evidence behind an itemised deposit '
  'deduction, so they must survive the tenancy that produced them.';

create index inspections_property_idx on public.inspections (property_id);

create trigger inspections_set_updated_at
  before update on public.inspections
  for each row execute function app_private.set_updated_at();

-- ----------------------------------------------------------------- statements

create table public.owner_statements (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  party_id        uuid not null references public.parties (id) on delete restrict,
  property_id     uuid references public.properties (id) on delete set null,

  period_start    date not null,
  period_end      date not null,

  income_amount       public.money_amount not null default 0,
  expenses_amount     public.money_amount not null default 0,
  management_fee_amount public.money_amount not null default 0,
  net_due_amount      public.money_amount not null default 0,
  currency            public.currency_code not null,

  -- The reporting currency figures, WITH the rate and the date that produced
  -- them. A statement must be reproducible years later, which means the rate
  -- is stored, never recomputed from a live feed.
  reporting_currency  public.currency_code,
  reporting_net_due   public.money_amount,
  fx_rate             public.fx_rate,
  fx_date             date,

  note                text,
  storage_path        text,
  sent_at             timestamptz,
  sent_by             uuid references public.users (id) on delete set null,
  created_at          timestamptz not null default now(),

  constraint owner_statements_period check (period_end >= period_start),
  constraint owner_statements_fx_shape check (
    reporting_currency is null
    or (reporting_net_due is not null and fx_rate is not null and fx_date is not null)
  )
);

comment on constraint owner_statements_fx_shape on public.owner_statements is
  'A converted figure may never exist without the rate and the date that '
  'produced it. Displaying one rate-less is the single easiest way to mislead '
  'a cross-border owner about what they earned.';

create index owner_statements_party_idx on public.owner_statements (party_id, period_end desc);

create trigger owner_statements_audit
  after insert or update or delete on public.owner_statements
  for each row execute function app_private.audit_row('{}', 'OwnerStatement');

-- ----------------------------------------------------------------- notifications

create table public.notification_templates (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid references public.organisations (id) on delete cascade,
  alert_key       text not null,
  channel         public.notification_channel not null,
  locale          text not null default 'en',

  subject         text,
  body            text not null,
  enabled         boolean not null default true,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint notification_templates_unique
    unique (organisation_id, alert_key, channel, locale)
);

comment on table public.notification_templates is
  'Editable templates stored as data. Channel availability is regional: email '
  'and WhatsApp for Nigeria, email and SMS for the USA.';

create trigger notification_templates_set_updated_at
  before update on public.notification_templates
  for each row execute function app_private.set_updated_at();

create table public.notifications (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,

  alert_key       text not null,
  channel         public.notification_channel not null,
  state           public.notification_state not null default 'queued',

  -- Logged against the record it concerns, so a tenancy shows every reminder
  -- ever sent about it.
  subject_type    text not null,
  subject_id      uuid not null,

  party_id        uuid references public.parties (id) on delete set null,
  user_id         uuid references public.users (id) on delete set null,
  destination     text not null,

  rendered_subject text,
  rendered_body    text,

  scheduled_for   timestamptz not null default now(),
  attempts        integer not null default 0,
  last_error      text,
  sent_at         timestamptz,
  provider_reference text,

  created_at      timestamptz not null default now(),

  -- Idempotency. The reminder ladder runs on a schedule and a retry must not
  -- send a tenant the same 30-day notice twice.
  constraint notifications_once unique (alert_key, subject_type, subject_id, channel, destination)
);

comment on table public.notifications is
  'The outbox. Rows are written in the same transaction as the event that '
  'caused them; a worker sends them afterwards. Annual rent needs a long '
  'runway — 90, 60, 30 and 7 days — and monthly rent 14 and 3, so most rows '
  'here are scheduled well ahead of their send time.';

create index notifications_due_idx on public.notifications (scheduled_for)
  where state = 'queued';
create index notifications_subject_idx on public.notifications (subject_type, subject_id, created_at desc);

-- ----------------------------------------------------------------- AI

create table public.ai_settings (
  organisation_id uuid primary key references public.organisations (id) on delete cascade,
  draft_message   boolean not null default true,
  application_summary boolean not null default true,
  maintenance_triage  boolean not null default true,
  explain_clause  boolean not null default true,
  portfolio_query boolean not null default true,
  statement_notes boolean not null default true,
  listing_description boolean not null default true,
  updated_at      timestamptz not null default now()
);

comment on table public.ai_settings is
  'Per-organisation, per-feature switches. The Edge Function that calls Claude '
  'reads this and refuses when a feature is off — the toggle is enforced '
  'server-side, not by hiding a button.';

create trigger ai_settings_set_updated_at
  before update on public.ai_settings
  for each row execute function app_private.set_updated_at();

create table public.ai_drafts (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  feature         text not null,

  subject_type    text,
  subject_id      uuid,

  model           text not null,
  prompt_version  text,
  output          text not null,

  -- Whether a human changed it before it went out. This is the whole point of
  -- the log: it evidences that a person, not a model, made the decision.
  edited_before_send boolean not null default false,
  sent_at         timestamptz,
  sent_by         uuid references public.users (id) on delete set null,

  created_by      uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now()
);

comment on table public.ai_drafts is
  'Every AI draft, with who sent it and whether it was edited. There is '
  'deliberately NO score, rating, rank or recommendation column: the '
  'application summary must not produce one, and the absence of anywhere to '
  'store it is the strongest guarantee of that.';

create index ai_drafts_org_idx on public.ai_drafts (organisation_id, created_at desc);
create index ai_drafts_subject_idx on public.ai_drafts (subject_type, subject_id);

-- ----------------------------------------------------------------- access layer 2, vendors

create or replace function app_private.vendor_work_order_ids(p_organisation_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(w.id), '{}'::uuid[])
  from public.work_orders w
  join public.vendors v on v.id = w.vendor_id
  where w.organisation_id = p_organisation_id
    and v.party_id = app_private.party_id_in(p_organisation_id);
$$;

comment on function app_private.vendor_work_order_ids(uuid) is
  'Work orders assigned to the calling vendor. Note it returns WORK ORDER ids, '
  'not property ids: a vendor sent to fix a tap does not thereby gain access '
  'to the property''s tenancies, charges or owner.';

grant execute on function app_private.vendor_work_order_ids(uuid)
  to authenticated, service_role;

-- ----------------------------------------------------------------- RLS

alter table public.vendors                enable row level security;
alter table public.vendors                force  row level security;
alter table public.work_orders            enable row level security;
alter table public.work_orders            force  row level security;
alter table public.work_order_events      enable row level security;
alter table public.work_order_events      force  row level security;
alter table public.inspections            enable row level security;
alter table public.inspections            force  row level security;
alter table public.owner_statements       enable row level security;
alter table public.owner_statements       force  row level security;
alter table public.notification_templates enable row level security;
alter table public.notification_templates force  row level security;
alter table public.notifications          enable row level security;
alter table public.notifications          force  row level security;
alter table public.ai_settings            enable row level security;
alter table public.ai_settings            force  row level security;
alter table public.ai_drafts              enable row level security;
alter table public.ai_drafts              force  row level security;

create policy vendors_select on public.vendors
  for select to authenticated
  using (
    (select app_private.organisation_visible(vendors.organisation_id))
    and (
      (select app_private.has_permission(vendors.organisation_id, 'workorder.view'))
      or vendors.party_id = (select app_private.party_id_in(vendors.organisation_id))
    )
  );

create policy vendors_write on public.vendors
  for all to authenticated
  using ((select app_private.has_permission(vendors.organisation_id, 'workorder.close')))
  with check ((select app_private.has_permission(vendors.organisation_id, 'workorder.close')));

create policy work_orders_select on public.work_orders
  for select to authenticated
  using (
    (select app_private.organisation_visible(work_orders.organisation_id))
    and (select app_private.has_permission(work_orders.organisation_id, 'workorder.view'))
    and (
      (select app_private.can_reach_property(work_orders.organisation_id, work_orders.property_id))
      -- A vendor reaches ONLY their assigned jobs.
      --
      -- Written with @> rather than `= any (...)`. When ANY's argument is a
      -- parenthesised SELECT, Postgres parses it as ANY(subquery) and expects
      -- a SET of uuid; this subquery returns a single uuid[] value, giving
      -- "operator does not exist: uuid = uuid[]". Array containment is
      -- unambiguous and still hoists to an InitPlan.
      or (select app_private.vendor_work_order_ids(work_orders.organisation_id))
           @> array[work_orders.id]
      -- A tenant sees a problem they reported themselves.
      or work_orders.reported_by_party_id
           = (select app_private.party_id_in(work_orders.organisation_id))
    )
  );

create policy work_orders_write on public.work_orders
  for all to authenticated
  using ((select app_private.has_permission(work_orders.organisation_id, 'workorder.close')))
  with check ((select app_private.has_permission(work_orders.organisation_id, 'workorder.close')));

create policy work_order_events_select on public.work_order_events
  for select to authenticated
  using (exists (select 1 from public.work_orders w where w.id = work_order_events.work_order_id));

create policy work_order_events_write on public.work_order_events
  for all to authenticated
  using ((select app_private.has_permission(work_order_events.organisation_id, 'workorder.close')))
  with check ((select app_private.has_permission(work_order_events.organisation_id, 'workorder.close')));

create policy inspections_select on public.inspections
  for select to authenticated
  using (
    (select app_private.organisation_visible(inspections.organisation_id))
    and (select app_private.can_reach_property(inspections.organisation_id, inspections.property_id))
  );

create policy inspections_write on public.inspections
  for all to authenticated
  using ((select app_private.has_permission(inspections.organisation_id, 'inspection.record')))
  with check ((select app_private.has_permission(inspections.organisation_id, 'inspection.record')));

-- An owner reads their OWN statements without needing a staff permission.
create policy owner_statements_select on public.owner_statements
  for select to authenticated
  using (
    (select app_private.organisation_visible(owner_statements.organisation_id))
    and (
      owner_statements.party_id = (select app_private.party_id_in(owner_statements.organisation_id))
      or (select app_private.has_permission(owner_statements.organisation_id, 'statement.view'))
    )
  );

create policy owner_statements_write on public.owner_statements
  for all to authenticated
  using ((select app_private.has_permission(owner_statements.organisation_id, 'statement.send')))
  with check ((select app_private.has_permission(owner_statements.organisation_id, 'statement.send')));

create policy notification_templates_select on public.notification_templates
  for select to authenticated
  using (
    organisation_id is null
    or (select app_private.organisation_visible(notification_templates.organisation_id))
  );

create policy notification_templates_write on public.notification_templates
  for all to authenticated
  using (
    organisation_id is not null
    and (select app_private.has_permission(notification_templates.organisation_id, 'org.settings'))
  )
  with check (
    organisation_id is not null
    and (select app_private.has_permission(notification_templates.organisation_id, 'org.settings'))
  );

-- Notifications are readable by staff who can see the record they concern, and
-- by the person they were sent to. Only the worker writes them.
create policy notifications_select on public.notifications
  for select to authenticated
  using (
    (select app_private.organisation_visible(notifications.organisation_id))
    and (
      notifications.party_id = (select app_private.party_id_in(notifications.organisation_id))
      or notifications.user_id = (select auth.uid())
      or (select app_private.is_internal(notifications.organisation_id))
    )
  );

create policy ai_settings_select on public.ai_settings
  for select to authenticated
  using ((select app_private.organisation_visible(ai_settings.organisation_id)));

create policy ai_settings_write on public.ai_settings
  for all to authenticated
  using ((select app_private.has_permission(ai_settings.organisation_id, 'org.settings')))
  with check ((select app_private.has_permission(ai_settings.organisation_id, 'org.settings')));

create policy ai_drafts_select on public.ai_drafts
  for select to authenticated
  using (
    (select app_private.organisation_visible(ai_drafts.organisation_id))
    and (select app_private.is_internal(ai_drafts.organisation_id))
  );

create policy ai_drafts_write on public.ai_drafts
  for all to authenticated
  using ((select app_private.has_permission(ai_drafts.organisation_id, 'ai.use')))
  with check ((select app_private.has_permission(ai_drafts.organisation_id, 'ai.use')));

-- ----------------------------------------------------------------- grants

grant select, insert, update, delete on
  public.vendors, public.work_orders, public.work_order_events, public.inspections,
  public.owner_statements, public.notification_templates, public.ai_settings,
  public.ai_drafts
  to authenticated, service_role;

grant select on public.notifications to authenticated;
grant select, insert, update, delete on public.notifications to service_role;
