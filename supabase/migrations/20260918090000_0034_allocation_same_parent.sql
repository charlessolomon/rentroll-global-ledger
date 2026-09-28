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

  if v_payment.tenancy_id is distinct from v_charge.tenancy_id then
    raise exception 'Payment and charge belong to different tenancies.'
      using errcode = '23514';
  end if;

  if v_payment.sales_contract_id is distinct from v_charge.sales_contract_id then
    raise exception 'Payment and charge belong to different sales contracts.'
      using errcode = '23514';
  end if;

  if v_payment.voided_at is not null then
    raise exception 'Cannot allocate a voided payment.' using errcode = '23514';
  end if;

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
