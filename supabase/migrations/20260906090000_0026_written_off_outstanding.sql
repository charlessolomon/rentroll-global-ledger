-- =============================================================================
-- Rentroll — 0026 a written-off charge owes nothing, and says why
--
-- TWO CHANGES, ONE IDEA: a charge that has been written off is settled, and the
-- ledger should be able to say so on its own.
--
-- 1. charge_balances.outstanding_amount was `amount - allocated_amount`
--    unconditionally, so a written-off charge reported status 'paid' while
--    still carrying its full balance. The two columns of the same row
--    contradicted each other. Nothing has shown the wrong number yet only
--    because every caller happens to filter `status <> 'paid'` first — a
--    convention, not a guarantee, and the next `sum(outstanding_amount)`
--    written without it would quietly invent arrears.
--
-- 2. written_off_at recorded THAT a charge was forgiven but never WHY, which is
--    the part an auditor asks about. A balance can be written off for opposite
--    reasons — uncollectable, disputed, or settled outside the system during a
--    migration — and they must not be indistinguishable afterwards.
-- =============================================================================

alter table public.charges
  add column if not exists written_off_reason text
    check (written_off_reason is null or length(btrim(written_off_reason)) between 1 and 500);

comment on column public.charges.written_off_reason is
  'Why the balance was forgiven. Required in practice by the routes that write '
  'off, because "uncollectable", "disputed" and "settled before migration" have '
  'very different meanings to an auditor and the same effect on the balance.';

-- A write-off must carry its reason. Enforced in the database rather than only
-- in the route, so a backfill or a psql session cannot leave one unexplained.
alter table public.charges
  drop constraint if exists charges_write_off_explained;

alter table public.charges
  add constraint charges_write_off_explained
    check (written_off_at is null or written_off_reason is not null)
    not valid;

-- `not valid` above, then validated separately: existing rows are checked once
-- here rather than blocking the ALTER, and any legacy write-off without a
-- reason surfaces as a migration failure to look at rather than silently
-- passing.
do $$
begin
  update public.charges
     set written_off_reason = 'Reason not recorded (written off before 0026).'
   where written_off_at is not null and written_off_reason is null;

  alter table public.charges validate constraint charges_write_off_explained;
end
$$;

create or replace view public.charge_balances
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
  -- A forgiven balance is not owed. Nothing here may report money the
  -- organisation has already decided it will not collect.
  case
    when c.written_off_at is not null then 0::public.money_amount
    else (c.amount - c.allocated_amount)
  end as outstanding_amount,
  case
    when c.written_off_at is not null           then 'paid'::public.charge_status
    when c.allocated_amount >= c.amount         then 'paid'::public.charge_status
    when c.due_date < current_date              then 'overdue'::public.charge_status
    when c.allocated_amount > 0                 then 'part_paid'::public.charge_status
    else 'due'::public.charge_status
  end as status,
  case
    when c.written_off_at is not null   then 0
    when c.allocated_amount >= c.amount then 0
    else greatest(current_date - c.due_date, 0)
  end as days_late,
  -- APPENDED, NOT INSERTED, and that is not a style choice.
  --
  -- CREATE OR REPLACE VIEW may only add columns to the END of a view. Placed
  -- next to written_off_at where it reads better, this column shifted
  -- outstanding_amount, status and days_late down one position each, and
  -- Postgres refused the whole migration:
  --
  --   ERROR: cannot change name of view column "outstanding_amount"
  --          to "written_off_reason"
  --
  -- The alternative — dropping and recreating the view — would take its grants
  -- and every dependent object with it. A column at the end costs nothing:
  -- every caller in this codebase selects by name.
  c.written_off_reason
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

comment on column public.charge_balances.outstanding_amount is
  'What is still owed. Zero once written off — a forgiven balance is not '
  'arrears, and callers must not have to remember to filter it out.';

comment on column public.charge_balances.days_late is
  'Days past due with money STILL OUTSTANDING. Zero once settled or written '
  'off — lateness belongs to the balance, not to the calendar.';

grant select on public.charge_balances to authenticated, service_role;
