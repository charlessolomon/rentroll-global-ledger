-- =============================================================================
-- Rentroll — 0006 row level security, stage A
--
-- RLS is ENABLED and FORCED on every table. Forced matters: without it the
-- table owner is exempt, and a later migration or a maintenance script run as
-- the owner would quietly read across tenants. service_role still bypasses,
-- by design — that is the Fastify service's channel, and it re-applies the
-- same rules in TypeScript before it uses it.
--
-- Every predicate is wrapped as `(select app_private.f(...))`. This is not
-- cosmetic: the scalar subquery is hoisted to an InitPlan and evaluated once
-- per statement instead of once per row. Unwrapped, a properties list for a
-- scoped agent re-runs the membership lookup for every row it examines.
--
-- Writes from `authenticated` are defence in depth. In normal operation the
-- API performs them as service_role after its own checks; these policies mean
-- that a direct PostgREST write, now or after some future refactor, is still
-- governed by the same four layers.
-- =============================================================================

-- ----------------------------------------------------------------- helpers

create or replace function app_private.shares_internal_organisation_with(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships me
    join public.roles my_role on my_role.id = me.role_id
    join public.memberships them on them.organisation_id = me.organisation_id
    where me.user_id = auth.uid()
      and me.active
      and my_role.user_class = 'INTERNAL'
      and them.user_id = p_user_id
      and them.active
  );
$$;

comment on function app_private.shares_internal_organisation_with(uuid) is
  'True when the caller is INTERNAL staff somewhere the target person is also '
  'a member. Staff need a people directory; external users must not get one, '
  'so a tenant can never enumerate an agency''s staff or its other tenants.';

grant execute on function app_private.shares_internal_organisation_with(uuid)
  to authenticated, service_role;

-- ----------------------------------------------------------------- users

alter table public.users enable row level security;
alter table public.users force row level security;

create policy users_select_self on public.users
  for select to authenticated
  using (id = (select auth.uid()));

create policy users_select_colleagues on public.users
  for select to authenticated
  using ((select app_private.shares_internal_organisation_with(users.id)));

create policy users_update_self on public.users
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

comment on policy users_update_self on public.users is
  'A person may edit their own profile. user_class is not theirs to change; '
  'the API rejects it and only service_role can write it.';

-- ----------------------------------------------------------------- organisations

alter table public.organisations enable row level security;
alter table public.organisations force row level security;

create policy organisations_select_member on public.organisations
  for select to authenticated
  using ((select app_private.organisation_visible(organisations.id)));

create policy organisations_update_settings on public.organisations
  for update to authenticated
  using ((select app_private.has_permission(organisations.id, 'org.settings')))
  with check ((select app_private.has_permission(organisations.id, 'org.settings')));

-- No insert policy for `authenticated`: creating an organisation is an
-- onboarding operation that also provisions roles, a membership and enabled
-- jurisdictions. It runs as one transaction in the API, never as a bare insert.

-- ----------------------------------------------------------------- licences

alter table public.organisation_licences enable row level security;
alter table public.organisation_licences force row level security;

create policy organisation_licences_select on public.organisation_licences
  for select to authenticated
  using ((select app_private.organisation_visible(organisation_licences.organisation_id)));

create policy organisation_licences_write on public.organisation_licences
  for all to authenticated
  using ((select app_private.has_permission(organisation_licences.organisation_id, 'org.settings')))
  with check ((select app_private.has_permission(organisation_licences.organisation_id, 'org.settings')));

-- ----------------------------------------------------------------- roles

alter table public.roles enable row level security;
alter table public.roles force row level security;

create policy roles_select_system on public.roles
  for select to authenticated
  using (organisation_id is null);

comment on policy roles_select_system on public.roles is
  'Platform presets are not secret — they are the menu an administrator picks '
  'from when cloning a role. They contain no tenant data.';

create policy roles_select_own_organisation on public.roles
  for select to authenticated
  using (
    organisation_id is not null
    and (select app_private.organisation_visible(roles.organisation_id))
  );

create policy roles_write_own_organisation on public.roles
  for all to authenticated
  using (
    organisation_id is not null
    and (select app_private.has_permission(roles.organisation_id, 'org.settings'))
  )
  with check (
    organisation_id is not null
    and (select app_private.has_permission(roles.organisation_id, 'org.settings'))
  );

comment on policy roles_write_own_organisation on public.roles is
  'System presets are read-only to every tenant. An organisation customises by '
  'cloning into its own row, so a platform preset change can never be '
  'attributed to a customer, nor a customer change leak to other tenants.';

-- ----------------------------------------------------------------- role permissions

alter table public.role_permissions enable row level security;
alter table public.role_permissions force row level security;

create policy role_permissions_select on public.role_permissions
  for select to authenticated
  using (
    exists (
      select 1 from public.roles r
      where r.id = role_permissions.role_id
        and (r.organisation_id is null
             or (select app_private.organisation_visible(r.organisation_id)))
    )
  );

create policy role_permissions_write on public.role_permissions
  for all to authenticated
  using (
    exists (
      select 1 from public.roles r
      where r.id = role_permissions.role_id
        and r.organisation_id is not null
        and (select app_private.has_permission(r.organisation_id, 'org.settings'))
    )
  )
  with check (
    exists (
      select 1 from public.roles r
      where r.id = role_permissions.role_id
        and r.organisation_id is not null
        and (select app_private.has_permission(r.organisation_id, 'org.settings'))
    )
  );

-- ----------------------------------------------------------------- memberships

alter table public.memberships enable row level security;
alter table public.memberships force row level security;

create policy memberships_select_self on public.memberships
  for select to authenticated
  using (user_id = (select auth.uid()));

comment on policy memberships_select_self on public.memberships is
  'Always readable: this is how the client learns which organisations the '
  'person belongs to in order to render the organisation switcher.';

create policy memberships_select_colleagues on public.memberships
  for select to authenticated
  using (
    (select app_private.organisation_visible(memberships.organisation_id))
    and (select app_private.is_internal(memberships.organisation_id))
  );

create policy memberships_write on public.memberships
  for all to authenticated
  using ((select app_private.has_permission(memberships.organisation_id, 'user.invite')))
  with check ((select app_private.has_permission(memberships.organisation_id, 'user.invite')));

-- ----------------------------------------------------------------- scope

alter table public.membership_property_scope enable row level security;
alter table public.membership_property_scope force row level security;

create policy membership_property_scope_select on public.membership_property_scope
  for select to authenticated
  using (
    exists (
      select 1 from public.memberships m
      where m.id = membership_property_scope.membership_id
        and (
          m.user_id = (select auth.uid())
          or ((select app_private.organisation_visible(m.organisation_id))
              and (select app_private.is_internal(m.organisation_id)))
        )
    )
  );

create policy membership_property_scope_write on public.membership_property_scope
  for all to authenticated
  using (
    exists (
      select 1 from public.memberships m
      where m.id = membership_property_scope.membership_id
        and (select app_private.has_permission(m.organisation_id, 'user.invite'))
    )
  )
  with check (
    exists (
      select 1 from public.memberships m
      where m.id = membership_property_scope.membership_id
        and (select app_private.has_permission(m.organisation_id, 'user.invite'))
    )
  );

-- ----------------------------------------------------------------- audit

alter table public.audit_entries enable row level security;
alter table public.audit_entries force row level security;

create policy audit_entries_select on public.audit_entries
  for select to authenticated
  using ((select app_private.has_permission(audit_entries.organisation_id, 'audit.view')));

comment on policy audit_entries_select on public.audit_entries is
  'audit.view is held by Admin and Finance only. There is deliberately no '
  'insert, update or delete policy: the trigger writes as definer, and no '
  'principal can alter the trail through this table.';

-- ----------------------------------------------------------------- reference data

-- The law, exchange rates and help text are not tenant data. Any authenticated
-- user may read them; only the platform writes them.
alter table public.jurisdictions enable row level security;
alter table public.jurisdictions force row level security;
create policy jurisdictions_select on public.jurisdictions
  for select to authenticated using (true);

alter table public.jurisdiction_rules enable row level security;
alter table public.jurisdiction_rules force row level security;
create policy jurisdiction_rules_select on public.jurisdiction_rules
  for select to authenticated using (true);

alter table public.jurisdiction_statutory_deadlines enable row level security;
alter table public.jurisdiction_statutory_deadlines force row level security;
create policy jurisdiction_statutory_deadlines_select on public.jurisdiction_statutory_deadlines
  for select to authenticated using (true);

alter table public.jurisdiction_esignable_documents enable row level security;
alter table public.jurisdiction_esignable_documents force row level security;
create policy jurisdiction_esignable_documents_select on public.jurisdiction_esignable_documents
  for select to authenticated using (true);

alter table public.fx_rates enable row level security;
alter table public.fx_rates force row level security;
create policy fx_rates_select on public.fx_rates
  for select to authenticated using (true);

alter table public.help_terms enable row level security;
alter table public.help_terms force row level security;
create policy help_terms_select on public.help_terms
  for select to authenticated using (true);

-- ----------------------------------------------------------------- fee types

alter table public.fee_types enable row level security;
alter table public.fee_types force row level security;

create policy fee_types_select_platform on public.fee_types
  for select to authenticated
  using (organisation_id is null);

create policy fee_types_select_own on public.fee_types
  for select to authenticated
  using (
    organisation_id is not null
    and (select app_private.organisation_visible(fee_types.organisation_id))
  );

create policy fee_types_write_own on public.fee_types
  for all to authenticated
  using (
    organisation_id is not null
    and (select app_private.has_permission(fee_types.organisation_id, 'fee_rules.edit'))
  )
  with check (
    organisation_id is not null
    and (select app_private.has_permission(fee_types.organisation_id, 'fee_rules.edit'))
  );

comment on policy fee_types_write_own on public.fee_types is
  'fee_rules.edit lets an organisation set its OWN fees. It does not let it '
  'edit a platform default, and no permission lets it edit a statutory cap — '
  'jurisdiction_rules has no write policy at all.';

-- ----------------------------------------------------------------- enabled jurisdictions

alter table public.organisation_jurisdictions enable row level security;
alter table public.organisation_jurisdictions force row level security;

create policy organisation_jurisdictions_select on public.organisation_jurisdictions
  for select to authenticated
  using ((select app_private.organisation_visible(organisation_jurisdictions.organisation_id)));

create policy organisation_jurisdictions_write on public.organisation_jurisdictions
  for all to authenticated
  using ((select app_private.has_permission(organisation_jurisdictions.organisation_id, 'org.settings')))
  with check ((select app_private.has_permission(organisation_jurisdictions.organisation_id, 'org.settings')));
