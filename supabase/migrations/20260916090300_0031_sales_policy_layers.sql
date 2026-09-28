drop policy if exists sales_contracts_select on public.sales_contracts;
drop policy if exists sales_contracts_write_insert on public.sales_contracts;
drop policy if exists sales_contracts_write_update on public.sales_contracts;
drop policy if exists sales_contracts_write_delete on public.sales_contracts;

drop policy if exists instalment_plans_select on public.instalment_plans;
drop policy if exists instalment_plans_write_insert on public.instalment_plans;
drop policy if exists instalment_plans_write_update on public.instalment_plans;
drop policy if exists instalment_plans_write_delete on public.instalment_plans;

drop policy if exists sale_milestones_select on public.sale_milestones;
drop policy if exists sale_milestones_write_insert on public.sale_milestones;
drop policy if exists sale_milestones_write_update on public.sale_milestones;
drop policy if exists sale_milestones_write_delete on public.sale_milestones;

create policy sales_contracts_select on public.sales_contracts
  for select to authenticated
  using (
    (select app_private.organisation_visible(sales_contracts.organisation_id))
    and (select app_private.has_permission(sales_contracts.organisation_id, 'sale.view'))
    and (select app_private.can_reach_property(sales_contracts.organisation_id, sales_contracts.property_id))
  );

create policy sales_contracts_write_insert on public.sales_contracts
  for insert to authenticated
  with check (
    (select app_private.organisation_visible(sales_contracts.organisation_id))
    and (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and (select app_private.can_reach_property(sales_contracts.organisation_id, sales_contracts.property_id))
  );

create policy sales_contracts_write_update on public.sales_contracts
  for update to authenticated
  using (
    (select app_private.organisation_visible(sales_contracts.organisation_id))
    and (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and (select app_private.can_reach_property(sales_contracts.organisation_id, sales_contracts.property_id))
  )
  with check (
    (select app_private.organisation_visible(sales_contracts.organisation_id))
    and (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and (select app_private.can_reach_property(sales_contracts.organisation_id, sales_contracts.property_id))
  );

create policy sales_contracts_write_delete on public.sales_contracts
  for delete to authenticated
  using (
    (select app_private.organisation_visible(sales_contracts.organisation_id))
    and (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and (select app_private.can_reach_property(sales_contracts.organisation_id, sales_contracts.property_id))
  );

create policy instalment_plans_select on public.instalment_plans
  for select to authenticated
  using (
    (select app_private.organisation_visible(instalment_plans.organisation_id))
    and (select app_private.has_permission(instalment_plans.organisation_id, 'sale.view'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  );

create policy instalment_plans_write_insert on public.instalment_plans
  for insert to authenticated
  with check (
    (select app_private.organisation_visible(instalment_plans.organisation_id))
    and (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  );

create policy instalment_plans_write_update on public.instalment_plans
  for update to authenticated
  using (
    (select app_private.organisation_visible(instalment_plans.organisation_id))
    and (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  )
  with check (
    (select app_private.organisation_visible(instalment_plans.organisation_id))
    and (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  );

create policy instalment_plans_write_delete on public.instalment_plans
  for delete to authenticated
  using (
    (select app_private.organisation_visible(instalment_plans.organisation_id))
    and (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  );

create policy sale_milestones_select on public.sale_milestones
  for select to authenticated
  using (
    (select app_private.organisation_visible(sale_milestones.organisation_id))
    and (select app_private.has_permission(sale_milestones.organisation_id, 'sale.view'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  );

create policy sale_milestones_write_insert on public.sale_milestones
  for insert to authenticated
  with check (
    (select app_private.organisation_visible(sale_milestones.organisation_id))
    and (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  );

create policy sale_milestones_write_update on public.sale_milestones
  for update to authenticated
  using (
    (select app_private.organisation_visible(sale_milestones.organisation_id))
    and (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  )
  with check (
    (select app_private.organisation_visible(sale_milestones.organisation_id))
    and (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  );

create policy sale_milestones_write_delete on public.sale_milestones
  for delete to authenticated
  using (
    (select app_private.organisation_visible(sale_milestones.organisation_id))
    and (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  );

drop policy if exists charges_select on public.charges;

create policy charges_select on public.charges
  for select to authenticated
  using (
    (select app_private.organisation_visible(charges.organisation_id))
    and (select app_private.has_permission(charges.organisation_id, 'payment.view'))
    and (
      (charges.tenancy_id is not null
        and exists (select 1 from public.tenancies t where t.id = charges.tenancy_id))
      or
      (charges.sales_contract_id is not null
        and exists (select 1 from public.sales_contracts s where s.id = charges.sales_contract_id))
    )
  );
