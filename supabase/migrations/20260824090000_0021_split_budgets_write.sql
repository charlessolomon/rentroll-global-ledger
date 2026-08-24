-- =============================================================================
-- Rentroll — 0021 split the budgets write policy
--
-- 0020 introduced `budgets_write` as `FOR ALL`, reintroducing exactly the bug
-- 0013 was written to remove.
--
-- WHY THAT IS A LEAK AND NOT UNTIDINESS. In Postgres `FOR ALL` includes SELECT,
-- and permissive policies are OR'd together. So `budgets_write` was not only a
-- write rule — it was a second, more generous READ rule sitting beside
-- `budgets_select`:
--
--   budgets_select  requires  organisation_visible AND payment.view
--   budgets_write   required  org.settings                            ← also SELECT
--
-- Anyone holding `org.settings` could therefore read every budget in the
-- organisation without holding `payment.view` at all, which is the money
-- permission that is supposed to gate them.
--
-- The rls suite asserts that no policy in `public` is declared FOR ALL. That
-- assertion caught this, which is the whole reason it exists.
-- =============================================================================

drop policy if exists budgets_write on public.budgets;

create policy budgets_write_insert on public.budgets
  for insert to authenticated
  with check ((select app_private.has_permission(budgets.organisation_id, 'org.settings')));

create policy budgets_write_update on public.budgets
  for update to authenticated
  using ((select app_private.has_permission(budgets.organisation_id, 'org.settings')))
  with check ((select app_private.has_permission(budgets.organisation_id, 'org.settings')));

create policy budgets_write_delete on public.budgets
  for delete to authenticated
  using ((select app_private.has_permission(budgets.organisation_id, 'org.settings')));

-- SELECT is now governed solely by budgets_select, where the payment.view
-- requirement actually lives.
