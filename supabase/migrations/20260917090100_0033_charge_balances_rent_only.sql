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
  c.written_off_reason
from public.charges c
where c.tenancy_id is not null;

comment on view public.charge_balances is
  'Rent-side charge balances only. Sale instalments live in public.charges too, '
  'but every consumer of this view reports tenancy money, so they are excluded '
  'here rather than filtered in each caller. Sales read public.charges directly.';
