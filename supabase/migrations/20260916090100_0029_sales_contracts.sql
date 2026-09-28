create type public.sales_contract_status as enum (
  'draft',
  'reserved',
  'exchanged',
  'completed',
  'cancelled'
);

create type public.instalment_frequency as enum (
  'monthly',
  'quarterly',
  'biannual',
  'annual',
  'milestone'
);

create type public.milestone_status as enum (
  'pending',
  'in_progress',
  'complete',
  'verified'
);

create table public.sales_contracts (
  id               uuid primary key default extensions.gen_random_uuid(),
  organisation_id  uuid not null references public.organisations (id) on delete restrict,
  property_id      uuid not null references public.properties (id) on delete restrict,
  unit_id          uuid references public.units (id) on delete restrict,
  buyer_party_id   uuid not null references public.parties (id) on delete restrict,

  reference        text not null,
  status           public.sales_contract_status not null default 'draft',

  price_amount     public.money_amount not null check (price_amount > 0),
  price_currency   public.currency_code not null,

  contract_date    date not null,
  completion_target date,
  completed_at     date,

  notes            text,

  created_by       uuid references public.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  constraint sales_contracts_reference_unique unique (organisation_id, reference),
  constraint sales_contracts_completion_after_contract
    check (completion_target is null or completion_target >= contract_date),
  constraint sales_contracts_completed_only_when_completed
    check (completed_at is null or status = 'completed')
);

comment on table public.sales_contracts is
  'Off-plan and completed property sales. Links a buyer Party to a Property or '
  'Unit. Money owed under the contract is raised as rows in public.charges, so '
  'a sale shares one ledger with rent rather than running a second one.';

create index sales_contracts_org_idx on public.sales_contracts (organisation_id, contract_date desc);
create index sales_contracts_property_idx on public.sales_contracts (property_id);
create index sales_contracts_buyer_idx on public.sales_contracts (buyer_party_id);

create table public.instalment_plans (
  id                uuid primary key default extensions.gen_random_uuid(),
  organisation_id   uuid not null references public.organisations (id) on delete restrict,
  sales_contract_id uuid not null references public.sales_contracts (id) on delete cascade,

  deposit_amount    public.money_amount not null default 0 check (deposit_amount >= 0),
  instalment_count  smallint not null check (instalment_count between 1 and 240),
  frequency         public.instalment_frequency not null,
  first_due_date    date not null,

  generated_at      timestamptz,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint instalment_plans_one_per_contract unique (sales_contract_id)
);

comment on table public.instalment_plans is
  'The payment schedule for a sales contract. Generating it writes charges; '
  'generated_at records that so a plan cannot raise the same charges twice.';

create table public.sale_milestones (
  id                uuid primary key default extensions.gen_random_uuid(),
  organisation_id   uuid not null references public.organisations (id) on delete restrict,
  sales_contract_id uuid not null references public.sales_contracts (id) on delete cascade,

  label             text not null check (length(btrim(label)) between 1 and 200),
  sequence          smallint not null check (sequence >= 0),
  status            public.milestone_status not null default 'pending',

  due_date          date,
  completed_at      date,

  charge_id         uuid references public.charges (id) on delete set null,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint sale_milestones_sequence_unique unique (sales_contract_id, sequence),
  constraint sale_milestones_completed_only_when_done
    check (completed_at is null or status in ('complete', 'verified'))
);

comment on table public.sale_milestones is
  'Construction and handover milestones for an off-plan sale. A milestone may '
  'carry the charge whose due date it governs, which is what makes a '
  'milestone-linked instalment plan payable on progress rather than on a date.';

create index sale_milestones_contract_idx on public.sale_milestones (sales_contract_id, sequence);

alter table public.charges
  add column sales_contract_id uuid references public.sales_contracts (id) on delete cascade;

alter table public.charges
  alter column tenancy_id drop not null;

alter table public.charges
  add constraint charges_exactly_one_parent
    check (num_nonnulls(tenancy_id, sales_contract_id) = 1);

comment on column public.charges.sales_contract_id is
  'Set when the charge is a sale instalment rather than rent. Exactly one of '
  'tenancy_id and sales_contract_id is ever non-null.';

create index charges_sales_contract_idx
  on public.charges (sales_contract_id, due_date)
  where sales_contract_id is not null;

drop policy if exists charges_select on public.charges;

create policy charges_select on public.charges
  for select to authenticated
  using (
    (select app_private.has_permission(charges.organisation_id, 'payment.view'))
    and (
      (charges.tenancy_id is not null
        and exists (select 1 from public.tenancies t where t.id = charges.tenancy_id))
      or
      (charges.sales_contract_id is not null
        and exists (select 1 from public.sales_contracts s where s.id = charges.sales_contract_id))
    )
  );

alter table public.sales_contracts enable row level security;
alter table public.sales_contracts force row level security;
alter table public.instalment_plans enable row level security;
alter table public.instalment_plans force row level security;
alter table public.sale_milestones enable row level security;
alter table public.sale_milestones force row level security;

create policy sales_contracts_select on public.sales_contracts
  for select to authenticated
  using (
    (select app_private.has_permission(sales_contracts.organisation_id, 'sale.view'))
    and exists (select 1 from public.properties p where p.id = sales_contracts.property_id)
  );

create policy sales_contracts_write on public.sales_contracts
  for all to authenticated
  using (
    (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and exists (select 1 from public.properties p where p.id = sales_contracts.property_id)
  )
  with check (
    (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and exists (select 1 from public.properties p where p.id = sales_contracts.property_id)
  );

create policy instalment_plans_select on public.instalment_plans
  for select to authenticated
  using (
    (select app_private.has_permission(instalment_plans.organisation_id, 'sale.view'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  );

create policy instalment_plans_write on public.instalment_plans
  for all to authenticated
  using (
    (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  )
  with check (
    (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  );

create policy sale_milestones_select on public.sale_milestones
  for select to authenticated
  using (
    (select app_private.has_permission(sale_milestones.organisation_id, 'sale.view'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  );

create policy sale_milestones_write on public.sale_milestones
  for all to authenticated
  using (
    (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  )
  with check (
    (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  );

grant select, insert, update, delete on public.sales_contracts to authenticated;
grant select, insert, update, delete on public.instalment_plans to authenticated;
grant select, insert, update, delete on public.sale_milestones to authenticated;

create trigger sales_contracts_set_updated_at
  before update on public.sales_contracts
  for each row execute function app_private.set_updated_at();

create trigger instalment_plans_set_updated_at
  before update on public.instalment_plans
  for each row execute function app_private.set_updated_at();

create trigger sale_milestones_set_updated_at
  before update on public.sale_milestones
  for each row execute function app_private.set_updated_at();

create trigger sales_contracts_audit
  after insert or update or delete on public.sales_contracts
  for each row execute function app_private.audit_row('{}', 'SalesContract');

create trigger instalment_plans_audit
  after insert or update or delete on public.instalment_plans
  for each row execute function app_private.audit_row('{}', 'InstalmentPlan');

create trigger sale_milestones_audit
  after insert or update or delete on public.sale_milestones
  for each row execute function app_private.audit_row('{}', 'Milestone');

insert into public.role_permissions (role_id, permission)
select r.id, p.permission
from public.roles r
cross join (values
  ('sale.view'::public.app_permission),
  ('sale.create'::public.app_permission),
  ('sale.approve'::public.app_permission)
) as p(permission)
where r.key = 'admin'
on conflict do nothing;

insert into public.role_permissions (role_id, permission)
select r.id, p.permission
from public.roles r
cross join (values
  ('sale.view'::public.app_permission),
  ('sale.create'::public.app_permission)
) as p(permission)
where r.key = 'manager'
on conflict do nothing;

insert into public.role_permissions (role_id, permission)
select r.id, 'sale.view'::public.app_permission
from public.roles r
where r.key in ('agent', 'finance')
on conflict do nothing;
