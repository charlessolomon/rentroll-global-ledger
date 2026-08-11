-- =============================================================================
-- Rentroll — 0012 correct days_late on settled charges
--
-- charge_balances.days_late was `greatest(current_date - due_date, 0)`, which
-- counts from the due date regardless of whether anything is still owed. A
-- charge paid on time three years ago therefore reported as 1,095 days late.
--
-- Lateness is a property of an OUTSTANDING balance, not of a date. A charge
-- with nothing owing is not late, and an ageing report built on the old
-- expression would have put settled money in the 90+ bucket.
-- =============================================================================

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
  (c.amount - c.allocated_amount) as outstanding_amount,
  case
    when c.written_off_at is not null           then 'paid'::public.charge_status
    when c.allocated_amount >= c.amount         then 'paid'::public.charge_status
    when c.due_date < current_date              then 'overdue'::public.charge_status
    when c.allocated_amount > 0                 then 'part_paid'::public.charge_status
    else 'due'::public.charge_status
  end as status,
  -- Zero unless something is genuinely still owed.
  case
    when c.written_off_at is not null   then 0
    when c.allocated_amount >= c.amount then 0
    else greatest(current_date - c.due_date, 0)
  end as days_late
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

comment on column public.charge_balances.days_late is
  'Days past due with money STILL OUTSTANDING. Zero once settled or written '
  'off — lateness belongs to the balance, not to the calendar.';

grant select on public.charge_balances to authenticated, service_role;
