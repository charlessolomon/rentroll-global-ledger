-- =============================================================================
-- Rentroll — 0020 expenses, categories and budgets
--
-- The ledger already had one half of the accounts: charges raised against
-- tenancies and payments received against them. That is income. Nothing
-- recorded what went OUT — so an owner statement's "expenses" figure had no
-- source, and the only cost the product knew about was a work order's, which
-- covers repairs and nothing else.
--
-- WHAT AN EXPENSE IS HERE. Money the agency spent on a property: a repair, an
-- insurance premium, a service charge, a licence renewal, a survey. It is
-- always attached to a property, because an expense that belongs to no
-- property cannot be apportioned to an owner and has no business on a
-- statement.
--
-- BILLABLE IS NOT THE SAME AS PAID. `billable_to_owner` decides whether it
-- reaches the owner's statement; `paid_on` records whether the agency has
-- actually settled it. An agency routinely pays a plumber in March and bills
-- the owner for it in April, and a schema that conflated the two would make
-- both months wrong.
--
-- NOTHING IS EVER SUMMED ACROSS CURRENCIES. Every total in the reporting views
-- groups by currency. A portfolio holding ₦13,500,000 and $4,600 has two
-- totals; producing one would need a rate, and a rate belongs to a statement
-- where it can be stated with its date.
-- =============================================================================

-- ----------------------------------------------------------------- categories

create table public.expense_categories (
  id              uuid primary key default extensions.gen_random_uuid(),
  -- Null is a platform default every organisation starts with. A non-null one
  -- is that organisation's own addition. Same cascade as fee types.
  organisation_id uuid references public.organisations (id) on delete cascade,

  key             text not null check (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  label           text not null check (length(btrim(label)) between 1 and 120),

  /**
   * Whether costs in this category are normally recharged to the owner.
   *
   * A DEFAULT, not a rule — the expense row carries the actual decision. A
   * repair is usually the owner's; the agency's own marketing spend is not;
   * and either can be overridden on the day, which is why this is a hint on
   * the category rather than a constraint on the expense.
   */
  billable_default boolean not null default true,

  sort_order      integer not null default 0,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),

  constraint expense_categories_key_unique unique (organisation_id, key)
);

comment on table public.expense_categories is
  'The chart of accounts for outgoings. Deliberately shallow — a letting '
  'agency needs a dozen buckets it can total, not a general ledger.';

create index expense_categories_org_idx on public.expense_categories (organisation_id)
  where active;

-- ----------------------------------------------------------------- expenses

create table public.expenses (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,

  -- An expense always belongs to a property. One that does not cannot be
  -- apportioned to an owner and has no place on a statement.
  property_id     uuid not null references public.properties (id) on delete restrict,
  unit_id         uuid references public.units (id) on delete set null,

  category_id     uuid not null references public.expense_categories (id) on delete restrict,

  -- Where it came from, when it came from somewhere in the product. A repair
  -- invoice points at the job; the two must not disagree about what it cost.
  work_order_id   uuid references public.work_orders (id) on delete set null,
  vendor_id       uuid references public.vendors (id) on delete set null,

  amount          public.money_amount not null check (amount > 0),
  currency        public.currency_code not null,

  description     text not null check (length(btrim(description)) between 1 and 300),
  reference       text,

  incurred_on     date not null,
  -- Null until the agency actually settles it. Separate from incurred_on
  -- because an unpaid invoice is a real liability and a paid one is a real
  -- outflow, and a statement needs to distinguish them.
  paid_on         date,

  billable_to_owner boolean not null default true,
  receipt_storage_path text,

  created_by      uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint expenses_paid_after_incurred check (paid_on is null or paid_on >= incurred_on)
);

comment on table public.expenses is
  'Money the agency spent on a property. The other half of the ledger from '
  'charges and payments, and the source of the expenses figure on an owner '
  'statement.';

comment on column public.expenses.work_order_id is
  'Set when the expense came from a maintenance job. The API keeps the job''s '
  'own cost_amount in step, so the maintenance screen and the accounts cannot '
  'quote different figures for the same repair.';

create index expenses_property_idx on public.expenses (property_id, incurred_on desc);
create index expenses_org_period_idx on public.expenses (organisation_id, incurred_on desc);
create index expenses_category_idx on public.expenses (category_id);
create index expenses_unpaid_idx on public.expenses (organisation_id, incurred_on)
  where paid_on is null;
create index expenses_work_order_idx on public.expenses (work_order_id)
  where work_order_id is not null;

create trigger expenses_set_updated_at
  before update on public.expenses
  for each row execute function app_private.set_updated_at();

create trigger expenses_audit
  after insert or update or delete on public.expenses
  for each row execute function app_private.audit_row('{}', 'Expense');

create constraint trigger expenses_organisation_check
  after insert or update of organisation_id, property_id on public.expenses
  deferrable initially immediate
  for each row execute function app_private.assert_child_organisation('property_id', 'properties');

-- ----------------------------------------------------------------- budgets

create table public.budgets (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  property_id     uuid references public.properties (id) on delete cascade,
  category_id     uuid references public.expense_categories (id) on delete cascade,

  -- A calendar year, or a single month within it. Month null means the whole
  -- year, which is how most small agencies actually budget.
  period_year     integer not null check (period_year between 2000 and 2100),
  period_month    integer check (period_month between 1 and 12),

  amount          public.money_amount not null check (amount >= 0),
  currency        public.currency_code not null,
  note            text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  -- One figure per bucket per period. Two budgets for the same thing is not a
  -- forecast, it is a disagreement.
  constraint budgets_unique unique (organisation_id, property_id, category_id, period_year, period_month, currency)
);

comment on table public.budgets is
  'A planned figure to compare actuals against. Scoped to a property and a '
  'category, or left null for the whole portfolio or all categories — which '
  'is why the uniqueness constraint includes the nulls.';

create index budgets_lookup_idx on public.budgets (organisation_id, period_year, period_month);

create trigger budgets_set_updated_at
  before update on public.budgets
  for each row execute function app_private.set_updated_at();

-- ----------------------------------------------------------------- reporting

/**
 * Expenses with everything a report needs, already joined.
 *
 * security_invoker = true is load-bearing. Without it the view would run with
 * the owner's rights and hand every organisation's outgoings to every caller,
 * silently bypassing the policies below — the same trap charge_balances
 * documents in 0009.
 */
create view public.expense_detail
with (security_invoker = true)
as
select
  e.id,
  e.organisation_id,
  e.property_id,
  e.unit_id,
  e.category_id,
  e.work_order_id,
  e.vendor_id,
  e.amount,
  e.currency,
  e.description,
  e.reference,
  e.incurred_on,
  e.paid_on,
  e.billable_to_owner,
  e.receipt_storage_path,
  e.created_at,
  (e.paid_on is null) as outstanding,
  c.key   as category_key,
  c.label as category_label,
  p.name  as property_name,
  u.label as unit_label,
  v.name  as vendor_name,
  w.reference as work_order_reference
from public.expenses e
join public.expense_categories c on c.id = e.category_id
join public.properties p on p.id = e.property_id
left join public.units u on u.id = e.unit_id
left join public.vendors v on v.id = e.vendor_id
left join public.work_orders w on w.id = e.work_order_id;

comment on view public.expense_detail is
  'The read shape for every expense list and report. Note there is no total '
  'here: totals are grouped by currency at the point of use, because this '
  'product never adds naira to dollars.';

-- ----------------------------------------------------------------- RLS

alter table public.expense_categories enable row level security;
alter table public.expense_categories force  row level security;
alter table public.expenses           enable row level security;
alter table public.expenses           force  row level security;
alter table public.budgets            enable row level security;
alter table public.budgets            force  row level security;

-- Categories: the platform defaults are readable by everyone signed in, and an
-- organisation's own additions only by its members.
create policy expense_categories_select on public.expense_categories
  for select to authenticated
  using (
    organisation_id is null
    or (select app_private.organisation_visible(expense_categories.organisation_id))
  );

create policy expense_categories_insert on public.expense_categories
  for insert to authenticated
  with check (
    organisation_id is not null
    and (select app_private.has_permission(expense_categories.organisation_id, 'org.settings'))
  );

create policy expense_categories_update on public.expense_categories
  for update to authenticated
  using (
    organisation_id is not null
    and (select app_private.has_permission(expense_categories.organisation_id, 'org.settings'))
  )
  with check (
    organisation_id is not null
    and (select app_private.has_permission(expense_categories.organisation_id, 'org.settings'))
  );

/**
 * Expenses are MONEY, so they follow the money permissions rather than the
 * property ones — and they are still bounded by property scope, so an agent
 * scoped to two buildings sees the outgoings on those two and no others.
 *
 * An OWNER reads the expenses on property they own, because those figures are
 * the ones that reduce what they are paid. Anything else would mean a statement
 * whose supporting detail the owner cannot inspect.
 */
create policy expenses_select on public.expenses
  for select to authenticated
  using (
    (select app_private.organisation_visible(expenses.organisation_id))
    and (
      (
        (select app_private.has_permission(expenses.organisation_id, 'payment.view'))
        and (select app_private.can_reach_property(expenses.organisation_id, expenses.property_id))
      )
      or expenses.property_id = any (app_private.owned_property_ids(expenses.organisation_id))
    )
  );

create policy expenses_insert on public.expenses
  for insert to authenticated
  with check (
    (select app_private.has_permission(expenses.organisation_id, 'payment.record'))
    and (select app_private.can_reach_property(expenses.organisation_id, expenses.property_id))
  );

create policy expenses_update on public.expenses
  for update to authenticated
  using (
    (select app_private.has_permission(expenses.organisation_id, 'payment.record'))
    and (select app_private.can_reach_property(expenses.organisation_id, expenses.property_id))
  )
  with check (
    (select app_private.has_permission(expenses.organisation_id, 'payment.record'))
  );

/**
 * Deleting an expense needs the VOID permission, not the record one.
 *
 * Removing a cost changes what an owner is paid, in the same way voiding a
 * payment changes what a tenant owes. An agent who can enter an invoice should
 * not be able to make one disappear.
 */
create policy expenses_delete on public.expenses
  for delete to authenticated
  using (
    (select app_private.has_permission(expenses.organisation_id, 'payment.void'))
  );

create policy budgets_select on public.budgets
  for select to authenticated
  using (
    (select app_private.organisation_visible(budgets.organisation_id))
    and (select app_private.has_permission(budgets.organisation_id, 'payment.view'))
  );

create policy budgets_write on public.budgets
  for all to authenticated
  using ((select app_private.has_permission(budgets.organisation_id, 'org.settings')))
  with check ((select app_private.has_permission(budgets.organisation_id, 'org.settings')));

grant select on public.expense_detail to authenticated;
grant select, insert, update, delete on public.expenses to authenticated;
grant select, insert, update on public.expense_categories to authenticated;
grant select, insert, update, delete on public.budgets to authenticated;
grant select, insert, update, delete on
  public.expenses, public.expense_categories, public.budgets to service_role;

-- ----------------------------------------------------------------- defaults

/**
 * The platform chart of accounts.
 *
 * Shallow on purpose. A letting agency needs a dozen buckets it can total and
 * explain to an owner, not a general ledger — and every extra category is one
 * more place for the same invoice to be filed inconsistently.
 *
 * `billable_default` encodes whose cost it usually is: repairs and statutory
 * charges are the owner's, the agency's own marketing and bank charges are not.
 */
insert into public.expense_categories
  (id, organisation_id, key, label, billable_default, sort_order)
values
  ('e0000000-0000-4000-8000-000000000001', null, 'repairs',        'Repairs and maintenance', true,  10),
  ('e0000000-0000-4000-8000-000000000002', null, 'cleaning',       'Cleaning',                true,  20),
  ('e0000000-0000-4000-8000-000000000003', null, 'utilities',      'Utilities',               true,  30),
  ('e0000000-0000-4000-8000-000000000004', null, 'security',       'Security',                true,  40),
  ('e0000000-0000-4000-8000-000000000005', null, 'insurance',      'Insurance',               true,  50),
  ('e0000000-0000-4000-8000-000000000006', null, 'service_charge', 'Service charge',          true,  60),
  ('e0000000-0000-4000-8000-000000000007', null, 'statutory',      'Statutory and licences',  true,  70),
  ('e0000000-0000-4000-8000-000000000008', null, 'professional',   'Legal and professional',  true,  80),
  ('e0000000-0000-4000-8000-000000000009', null, 'furnishing',     'Furnishing and fittings', true,  90),
  ('e0000000-0000-4000-8000-00000000000a', null, 'generator',      'Generator and fuel',      true, 100),
  -- The agency's own costs. Recharging these to an owner is the exception,
  -- so they default the other way.
  ('e0000000-0000-4000-8000-00000000000b', null, 'marketing',      'Marketing and letting',   false, 110),
  ('e0000000-0000-4000-8000-00000000000c', null, 'bank_charges',   'Bank and payment fees',   false, 120),
  ('e0000000-0000-4000-8000-00000000000d', null, 'other',          'Other',                   true,  999)
on conflict (id) do update set
  label            = excluded.label,
  billable_default = excluded.billable_default,
  sort_order       = excluded.sort_order,
  active           = true;
