-- =============================================================================
-- Rentroll — 0009 tenancies and the ledger
--
-- THE APP IS THE LEDGER, NEVER THE WALLET. Nothing here moves money. These
-- tables record what is owed, what arrived, and how the two were matched.
--
-- Three decisions differ from the frontend's current model, and each fixes a
-- defect that would otherwise reach production:
--
-- 1. `Charge.status` IS NOT STORED. It is derived. "Overdue" is a function of
--    today's date, so a stored value is wrong the morning after it is written.
--    Reads go through public.charge_balances, which computes it.
--
-- 2. `Charge.paidAmount` IS NOT AUTHORITATIVE. Allocations are. The column is
--    kept as a trigger-maintained cache with a CHECK that it can never exceed
--    the charge, so it can be indexed and summed without becoming a second,
--    disagreeing source of truth.
--
-- 3. VOIDING A PAYMENT REVERSES ITS EFFECT WITHOUT DELETING ANYTHING. A voided
--    payment keeps its allocations for the audit trail, and every affected
--    charge is recomputed to exclude them. A ledger that forgets is not a
--    ledger.
-- =============================================================================

create type public.tenancy_status as enum (
  'draft', 'pending_signature', 'active', 'expiring', 'ended', 'cancelled'
);

create type public.charge_kind as enum ('rent', 'fee', 'deposit', 'service_charge', 'other');

create type public.charge_status as enum ('due', 'part_paid', 'paid', 'overdue');

create type public.payment_method as enum ('card', 'transfer', 'cash', 'ussd', 'pos', 'ach');

create type public.registration_status as enum (
  'not_started', 'pack_ready', 'submitted', 'registered', 'rejected'
);

-- ----------------------------------------------------------------- tenancies

create table public.tenancies (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  property_id     uuid not null references public.properties (id) on delete restrict,
  unit_id         uuid not null references public.units (id) on delete restrict,
  party_id        uuid not null references public.parties (id) on delete restrict,

  rent_amount     public.money_amount not null check (rent_amount >= 0),
  rent_currency   public.currency_code not null,
  rent_cycle      public.rent_cycle not null,

  start_date      date not null,
  end_date        date not null,
  status          public.tenancy_status not null default 'draft',

  deposit_held_amount   public.money_amount check (deposit_held_amount >= 0),
  deposit_held_currency public.currency_code,

  -- The rule version in force when this tenancy was created. Pinned so that a
  -- later change to a cap or a notice period cannot retroactively make a
  -- historical tenancy non-compliant.
  jurisdiction_rule_id uuid references public.jurisdiction_rules (id) on delete restrict,

  signed_on       date,
  ended_on        date,
  end_reason      text,

  created_by      uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint tenancies_period check (end_date > start_date),
  constraint tenancies_deposit_paired
    check (num_nulls(deposit_held_amount, deposit_held_currency) <> 1),
  constraint tenancies_ended_shape
    check (status <> 'ended' or ended_on is not null)
);

comment on table public.tenancies is
  'Attaches a party to a unit for a period at a rent. The rent is an amount '
  'PLUS a cycle: annual rent paid a year in advance is normal in Nigeria and '
  'nothing may assume monthly.';
comment on column public.tenancies.deposit_held_amount is
  'Money HELD, not earned. It is a liability to the tenant and must never be '
  'summed into income on an owner statement.';

create index tenancies_property_idx on public.tenancies (property_id);
create index tenancies_unit_idx on public.tenancies (unit_id);
create index tenancies_party_idx on public.tenancies (party_id);
create index tenancies_org_status_idx on public.tenancies (organisation_id, status);
-- Powers "expiring within 120 days" on the dashboard.
create index tenancies_expiry_idx on public.tenancies (end_date)
  where status in ('active', 'expiring');

create trigger tenancies_set_updated_at
  before update on public.tenancies
  for each row execute function app_private.set_updated_at();

create trigger tenancies_audit
  after insert or update or delete on public.tenancies
  for each row execute function app_private.audit_row('{}', 'Tenancy');

create constraint trigger tenancies_organisation_check
  after insert or update of organisation_id, property_id on public.tenancies
  deferrable initially immediate
  for each row execute function app_private.assert_child_organisation('property_id', 'properties');

-- One live tenancy per unit at a time. Overlapping active tenancies on the
-- same unit mean the unit has been double-let, which is a data error the
-- database should refuse rather than a report should discover.
create unique index tenancies_one_live_per_unit
  on public.tenancies (unit_id)
  where status in ('active', 'expiring', 'pending_signature');

-- ----------------------------------------------------------------- registration

create table public.tenancy_registrations (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  tenancy_id      uuid not null unique references public.tenancies (id) on delete cascade,

  body            text not null default 'LASRERA',
  status          public.registration_status not null default 'not_started',
  reference       text,
  submitted_on    date,
  registered_on   date,
  rejected_reason text,

  fee_paid_amount   public.money_amount check (fee_paid_amount >= 0),
  fee_paid_currency public.currency_code,

  certificate_storage_path text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint tenancy_registrations_fee_paired
    check (num_nulls(fee_paid_amount, fee_paid_currency) <> 1),
  constraint tenancy_registrations_reference_when_registered
    check (status <> 'registered' or reference is not null)
);

comment on table public.tenancy_registrations is
  'Tenancy registration with the state body (LASRERA in Lagos). MANUAL MODE '
  'behind an adapter: this records what a human submitted and what came back. '
  'Nothing here files anything automatically and the product must not imply '
  'that it does. The tenant carries the legal duty, so the status is shown on '
  'their portal as well as on the tenancy.';

create index tenancy_registrations_status_idx
  on public.tenancy_registrations (organisation_id, status);

create trigger tenancy_registrations_set_updated_at
  before update on public.tenancy_registrations
  for each row execute function app_private.set_updated_at();

create trigger tenancy_registrations_audit
  after insert or update or delete on public.tenancy_registrations
  for each row execute function app_private.audit_row('{}', 'TenancyRegistration');

-- ----------------------------------------------------------------- charges

create table public.charges (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  tenancy_id      uuid not null references public.tenancies (id) on delete cascade,

  kind            public.charge_kind not null,
  -- The EXACT fee version this charge was produced from. Editing a fee rule
  -- afterwards cannot re-describe a charge already raised.
  fee_type_id     uuid references public.fee_types (id) on delete restrict,
  label           text not null check (length(btrim(label)) between 1 and 200),

  amount          public.money_amount not null check (amount > 0),
  currency        public.currency_code not null,

  due_date        date not null,
  period_start    date,
  period_end      date,

  refundable      boolean not null default false,

  -- CACHE of sum(allocations) for non-voided payments. Allocations remain the
  -- source of truth; this exists so balances can be summed without a join, and
  -- the CHECK below makes an over-allocation impossible to persist.
  allocated_amount public.money_amount not null default 0
                   check (allocated_amount >= 0),

  written_off_at  timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint charges_not_over_allocated check (allocated_amount <= amount),
  constraint charges_period check (period_end is null or period_start is null or period_end >= period_start)
);

comment on table public.charges is
  'What is owed. There is deliberately NO status column: "overdue" depends on '
  'today, so a stored value is stale the next morning. Read through '
  'public.charge_balances instead.';
comment on column public.charges.refundable is
  'Deposits are refundable and are a LIABILITY. They must stay distinguishable '
  'from earned income everywhere they are summed.';

create index charges_tenancy_idx on public.charges (tenancy_id, due_date);
create index charges_org_due_idx on public.charges (organisation_id, due_date);
-- Powers the arrears list: open charges only.
create index charges_outstanding_idx on public.charges (organisation_id, due_date)
  where allocated_amount < amount and written_off_at is null;

create trigger charges_set_updated_at
  before update on public.charges
  for each row execute function app_private.set_updated_at();

create trigger charges_audit
  after insert or update or delete on public.charges
  for each row execute function app_private.audit_row('{}', 'Charge');

-- ----------------------------------------------------------------- payments

create table public.payments (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  tenancy_id      uuid not null references public.tenancies (id) on delete restrict,
  party_id        uuid not null references public.parties (id) on delete restrict,

  amount          public.money_amount not null check (amount > 0),
  currency        public.currency_code not null,

  received_on     date not null,
  method          public.payment_method not null,
  reference       text not null check (length(btrim(reference)) between 1 and 120),
  proof_storage_path text,
  note            text,

  -- Voiding never deletes. The row and its allocations stay for the audit
  -- trail; the balance recomputation simply stops counting them.
  voided_at       timestamptz,
  voided_by       uuid references public.users (id) on delete set null,
  void_reason     text,

  recorded_by     uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint payments_void_shape
    check (voided_at is null or (voided_by is not null and void_reason is not null)),
  -- Most Nigerian rent arrives by transfer or cash, so the reference is what
  -- ties a receipt to a bank statement. It must be unique per organisation.
  constraint payments_reference_unique unique (organisation_id, reference)
);

comment on table public.payments is
  'Money received. The app never holds or moves it — each organisation '
  'connects its own processor and funds settle directly to them. This records '
  'that it arrived.';
comment on column public.payments.voided_at is
  'A void is an EVENT, not a deletion. payment.void is a separate permission '
  'from payment.record precisely so the person who records cannot silently '
  'unrecord.';

create index payments_tenancy_idx on public.payments (tenancy_id, received_on desc);
create index payments_org_idx on public.payments (organisation_id, received_on desc);
create index payments_live_idx on public.payments (organisation_id) where voided_at is null;

create trigger payments_set_updated_at
  before update on public.payments
  for each row execute function app_private.set_updated_at();

create trigger payments_audit
  after insert or update or delete on public.payments
  for each row execute function app_private.audit_row('{}', 'Payment');

-- ----------------------------------------------------------------- allocations

create table public.allocations (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  payment_id      uuid not null references public.payments (id) on delete cascade,
  charge_id       uuid not null references public.charges (id) on delete restrict,

  amount          public.money_amount not null check (amount > 0),

  created_by      uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),

  -- A payment may only hit a given charge once; adjust the amount instead.
  constraint allocations_unique unique (payment_id, charge_id)
);

comment on table public.allocations is
  'Ties a payment to the charges it covers. Part payments are normal and must '
  'split correctly across rent and fees, so this is a many-to-many with an '
  'amount rather than a foreign key on either side.';

create index allocations_charge_idx on public.allocations (charge_id);
create index allocations_payment_idx on public.allocations (payment_id);

create trigger allocations_audit
  after insert or update or delete on public.allocations
  for each row execute function app_private.audit_row('{}', 'Allocation');

-- ----------------------------------------------------------------- invariants

/**
 * Currencies must agree across a payment, its allocations and their charges.
 * Rentroll holds NGN and USD side by side and nothing may convert silently: a
 * ₦2,400,000 payment cannot part-pay a $2,400 charge, and treating the two
 * numbers as comparable is how a ledger quietly loses a fortune.
 */
create or replace function app_private.assert_allocation_valid()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_payment  public.payments;
  v_charge   public.charges;
  v_alloc_on_payment numeric;
begin
  select * into v_payment from public.payments where id = new.payment_id for update;
  select * into v_charge  from public.charges  where id = new.charge_id  for update;

  if v_payment.currency <> v_charge.currency then
    raise exception
      'Cannot allocate a % payment to a % charge. Currencies never convert silently.',
      v_payment.currency, v_charge.currency
      using errcode = '23514';
  end if;

  if v_payment.tenancy_id <> v_charge.tenancy_id then
    raise exception 'Payment and charge belong to different tenancies.'
      using errcode = '23514';
  end if;

  if v_payment.voided_at is not null then
    raise exception 'Cannot allocate a voided payment.' using errcode = '23514';
  end if;

  -- A payment may never be over-allocated: you cannot spend ₦1,000,000 twice.
  select coalesce(sum(a.amount), 0) into v_alloc_on_payment
  from public.allocations a
  where a.payment_id = new.payment_id
    and a.id <> new.id;

  if v_alloc_on_payment + new.amount > v_payment.amount then
    raise exception
      'Allocating % would exceed the payment of % (% already allocated).',
      new.amount, v_payment.amount, v_alloc_on_payment
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create constraint trigger allocations_valid_check
  after insert or update on public.allocations
  deferrable initially immediate
  for each row execute function app_private.assert_allocation_valid();

/**
 * Recomputes a charge's allocated_amount from the allocations that still
 * count — those belonging to payments that have not been voided.
 *
 * Recomputed by SUM rather than adjusted by delta. A delta is faster and is
 * wrong the first time anything is replayed, reordered or partially rolled
 * back; a full recompute of one charge's allocations is cheap and cannot drift.
 */
create or replace function app_private.recompute_charge(p_charge_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.charges c
  set allocated_amount = coalesce((
        select sum(a.amount)
        from public.allocations a
        join public.payments p on p.id = a.payment_id
        where a.charge_id = c.id
          and p.voided_at is null
      ), 0)
  where c.id = p_charge_id;
end;
$$;

create or replace function app_private.recompute_charge_from_allocation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- An UPDATE that moves an allocation to a different charge must recompute
  -- BOTH: the one it left, which is now owed more, and the one it joined.
  if tg_op = 'DELETE' then
    perform app_private.recompute_charge(old.charge_id);
  elsif tg_op = 'INSERT' then
    perform app_private.recompute_charge(new.charge_id);
  else
    perform app_private.recompute_charge(old.charge_id);
    if new.charge_id is distinct from old.charge_id then
      perform app_private.recompute_charge(new.charge_id);
    end if;
  end if;
  return null;
end;
$$;

create trigger allocations_recompute
  after insert or update or delete on public.allocations
  for each row execute function app_private.recompute_charge_from_allocation();

-- Voiding or un-voiding a payment changes every charge it touched.
create or replace function app_private.recompute_charges_for_payment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_charge_id uuid;
begin
  if new.voided_at is not distinct from old.voided_at then
    return null;
  end if;

  for v_charge_id in
    select a.charge_id from public.allocations a where a.payment_id = new.id
  loop
    perform app_private.recompute_charge(v_charge_id);
  end loop;

  return null;
end;
$$;

create trigger payments_void_recompute
  after update of voided_at on public.payments
  for each row execute function app_private.recompute_charges_for_payment();

-- ----------------------------------------------------------------- derived view

create view public.charge_balances
with (security_invoker = true)
as
select
  c.id,
  c.organisation_id,
  c.tenancy_id,
  c.kind,
  c.fee_type_id,
  c.label,
  c.amount,
  c.currency,
  c.due_date,
  c.period_start,
  c.period_end,
  c.refundable,
  c.allocated_amount,
  c.written_off_at,
  (c.amount - c.allocated_amount) as outstanding_amount,
  case
    when c.written_off_at is not null           then 'paid'::public.charge_status
    when c.allocated_amount >= c.amount         then 'paid'::public.charge_status
    when c.due_date < current_date              then 'overdue'::public.charge_status
    when c.allocated_amount > 0                 then 'part_paid'::public.charge_status
    else 'due'::public.charge_status
  end as status,
  greatest(current_date - c.due_date, 0) as days_late
from public.charges c;

comment on view public.charge_balances is
  'The ONLY correct way to read a charge''s status and outstanding balance. '
  'security_invoker = true is essential: without it the view would run with '
  'the owner''s rights and hand every organisation''s charges to every caller, '
  'silently bypassing the policy on public.charges.';

comment on column public.charge_balances.status is
  'Precedence is deliberate. Overdue outranks part_paid: a charge that is late '
  'AND partly paid is still late, and an arrears list that hides it because '
  'something was received is worse than useless.';

-- ----------------------------------------------------------------- access layer 2

-- Tenants reach the property behind their own tenancy. This extends the
-- EXTERNAL branch established in 0008.
create or replace function app_private.tenanted_property_ids(p_organisation_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct t.property_id), '{}'::uuid[])
  from public.tenancies t
  where t.organisation_id = p_organisation_id
    and t.party_id = app_private.party_id_in(p_organisation_id)
    and t.status <> 'cancelled';
$$;

comment on function app_private.tenanted_property_ids(uuid) is
  'Ended tenancies are included on purpose: a former tenant must still be able '
  'to reach their own receipts and their deposit return, which are exactly the '
  'records they are most likely to need after moving out.';

create or replace function app_private.can_reach_property(
  p_organisation_id uuid,
  p_property_id     uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app_private.is_member_of(p_organisation_id)
     and case
           when app_private.is_internal(p_organisation_id) then
             app_private.property_scope(p_organisation_id) is null
             or p_property_id = any (app_private.property_scope(p_organisation_id))
           else
             p_property_id = any (app_private.owned_property_ids(p_organisation_id))
             or p_property_id = any (app_private.tenanted_property_ids(p_organisation_id))
         end;
$$;

grant execute on function app_private.tenanted_property_ids(uuid)
  to authenticated, service_role;

-- ----------------------------------------------------------------- RLS

alter table public.tenancies             enable row level security;
alter table public.tenancies             force  row level security;
alter table public.tenancy_registrations enable row level security;
alter table public.tenancy_registrations force  row level security;
alter table public.charges               enable row level security;
alter table public.charges               force  row level security;
alter table public.payments              enable row level security;
alter table public.payments              force  row level security;
alter table public.allocations           enable row level security;
alter table public.allocations           force  row level security;

-- A tenant sees THEIR OWN tenancy. An owner sees tenancies on property they
-- own. Staff see what their scope allows.
create policy tenancies_select on public.tenancies
  for select to authenticated
  using (
    (select app_private.organisation_visible(tenancies.organisation_id))
    and (select app_private.has_permission(tenancies.organisation_id, 'tenancy.view'))
    and (
      (select app_private.can_reach_property(tenancies.organisation_id, tenancies.property_id))
      or tenancies.party_id = (select app_private.party_id_in(tenancies.organisation_id))
    )
  );

create policy tenancies_write on public.tenancies
  for all to authenticated
  using (
    (select app_private.has_permission(tenancies.organisation_id, 'tenancy.create'))
    and (select app_private.can_reach_property(tenancies.organisation_id, tenancies.property_id))
  )
  with check ((select app_private.has_permission(tenancies.organisation_id, 'tenancy.create')));

create policy tenancy_registrations_select on public.tenancy_registrations
  for select to authenticated
  using (exists (
    select 1 from public.tenancies t where t.id = tenancy_registrations.tenancy_id
  ));

create policy tenancy_registrations_write on public.tenancy_registrations
  for all to authenticated
  using ((select app_private.has_permission(tenancy_registrations.organisation_id, 'tenancy.create')))
  with check ((select app_private.has_permission(tenancy_registrations.organisation_id, 'tenancy.create')));

-- charges, payments and allocations all hang off a tenancy the caller can
-- already see. Nesting the check keeps one definition of tenancy visibility.
create policy charges_select on public.charges
  for select to authenticated
  using (
    (select app_private.has_permission(charges.organisation_id, 'payment.view'))
    and exists (select 1 from public.tenancies t where t.id = charges.tenancy_id)
  );

create policy charges_write on public.charges
  for all to authenticated
  using ((select app_private.has_permission(charges.organisation_id, 'tenancy.create')))
  with check ((select app_private.has_permission(charges.organisation_id, 'tenancy.create')));

create policy payments_select on public.payments
  for select to authenticated
  using (
    (select app_private.has_permission(payments.organisation_id, 'payment.view'))
    and exists (select 1 from public.tenancies t where t.id = payments.tenancy_id)
  );

create policy payments_insert on public.payments
  for insert to authenticated
  with check ((select app_private.has_permission(payments.organisation_id, 'payment.record')));

-- Recording and voiding are separate permissions and therefore separate
-- policies. An Agent may record all day and can never void.
create policy payments_update on public.payments
  for update to authenticated
  using ((select app_private.has_permission(payments.organisation_id, 'payment.void')))
  with check ((select app_private.has_permission(payments.organisation_id, 'payment.void')));

create policy allocations_select on public.allocations
  for select to authenticated
  using (exists (select 1 from public.payments p where p.id = allocations.payment_id));

create policy allocations_write on public.allocations
  for all to authenticated
  using ((select app_private.has_permission(allocations.organisation_id, 'payment.record')))
  with check ((select app_private.has_permission(allocations.organisation_id, 'payment.record')));

-- ----------------------------------------------------------------- grants

grant select on public.tenancies, public.tenancy_registrations, public.charges,
                public.payments, public.allocations, public.charge_balances
  to authenticated;

grant insert, update, delete on public.tenancies, public.tenancy_registrations,
                public.charges, public.payments, public.allocations
  to authenticated;

grant select, insert, update, delete on public.tenancies, public.tenancy_registrations,
                public.charges, public.payments, public.allocations
  to service_role;
grant select on public.charge_balances to service_role;
