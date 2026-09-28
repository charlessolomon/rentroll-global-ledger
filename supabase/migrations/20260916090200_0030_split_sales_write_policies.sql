drop policy if exists sales_contracts_write on public.sales_contracts;
drop policy if exists instalment_plans_write on public.instalment_plans;
drop policy if exists sale_milestones_write on public.sale_milestones;

create policy sales_contracts_write_insert on public.sales_contracts
  for insert to authenticated
  with check (
    (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and exists (select 1 from public.properties p where p.id = sales_contracts.property_id)
  );

create policy sales_contracts_write_update on public.sales_contracts
  for update to authenticated
  using (
    (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and exists (select 1 from public.properties p where p.id = sales_contracts.property_id)
  )
  with check (
    (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and exists (select 1 from public.properties p where p.id = sales_contracts.property_id)
  );

create policy sales_contracts_write_delete on public.sales_contracts
  for delete to authenticated
  using (
    (select app_private.has_permission(sales_contracts.organisation_id, 'sale.create'))
    and exists (select 1 from public.properties p where p.id = sales_contracts.property_id)
  );

create policy instalment_plans_write_insert on public.instalment_plans
  for insert to authenticated
  with check (
    (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  );

create policy instalment_plans_write_update on public.instalment_plans
  for update to authenticated
  using (
    (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  )
  with check (
    (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  );

create policy instalment_plans_write_delete on public.instalment_plans
  for delete to authenticated
  using (
    (select app_private.has_permission(instalment_plans.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = instalment_plans.sales_contract_id)
  );

create policy sale_milestones_write_insert on public.sale_milestones
  for insert to authenticated
  with check (
    (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  );

create policy sale_milestones_write_update on public.sale_milestones
  for update to authenticated
  using (
    (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  )
  with check (
    (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  );

create policy sale_milestones_write_delete on public.sale_milestones
  for delete to authenticated
  using (
    (select app_private.has_permission(sale_milestones.organisation_id, 'sale.create'))
    and exists (select 1 from public.sales_contracts s where s.id = sale_milestones.sales_contract_id)
  );
