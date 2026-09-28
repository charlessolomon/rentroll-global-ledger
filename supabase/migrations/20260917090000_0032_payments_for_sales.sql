alter table public.payments
  add column sales_contract_id uuid references public.sales_contracts (id) on delete restrict;

alter table public.payments
  alter column tenancy_id drop not null;

alter table public.payments
  add constraint payments_exactly_one_parent
    check (num_nonnulls(tenancy_id, sales_contract_id) = 1);

comment on column public.payments.sales_contract_id is
  'Set when the payment is against a sale rather than a tenancy. Exactly one of '
  'tenancy_id and sales_contract_id is ever non-null, so every payment has one '
  'parent and the ledger stays single.';

create index payments_sales_contract_idx
  on public.payments (sales_contract_id, received_on)
  where sales_contract_id is not null;

drop policy if exists payments_select on public.payments;

create policy payments_select on public.payments
  for select to authenticated
  using (
    (select app_private.organisation_visible(payments.organisation_id))
    and (select app_private.has_permission(payments.organisation_id, 'payment.view'))
    and (
      (payments.tenancy_id is not null
        and exists (select 1 from public.tenancies t where t.id = payments.tenancy_id))
      or
      (payments.sales_contract_id is not null
        and exists (select 1 from public.sales_contracts s where s.id = payments.sales_contract_id))
    )
  );
