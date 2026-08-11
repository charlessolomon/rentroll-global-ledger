-- =============================================================================
-- Rentroll — 0014 a tenant may read their own tenancy
--
-- Found by the RLS regression suite, not by reading the code.
--
-- THE INCONSISTENCY. The `tenant` preset held payment.view, document.view and
-- workorder.view but not tenancy.view, so `tenancies_select` refused a tenant
-- their own agreement. Meanwhile the product requires the tenant portal to show
-- the term end date and the LASRERA registration status — the latter precisely
-- because THE TENANT CARRIES THE LEGAL DUTY to register. A portal that cannot
-- read the tenancy cannot show either.
--
-- WHY THIS IS SAFE. tenancy.view is a capability, not a scope. The policy on
-- public.tenancies still requires either can_reach_property (which, for an
-- EXTERNAL user, resolves through ownership or their own tenancy) or that the
-- row's party_id IS them. Granting the permission widens WHAT a tenant may do
-- with rows they can already reach; it does not widen WHICH rows those are.
-- The regression suite asserts exactly that: a tenant sees one tenancy, and
-- charges for no more than one tenancy.
-- =============================================================================

insert into public.role_permissions (role_id, permission)
select r.id, 'tenancy.view'::public.app_permission
from public.roles r
where r.organisation_id is null
  and r.key = 'tenant'
on conflict (role_id, permission) do nothing;
