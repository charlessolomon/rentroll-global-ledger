-- =============================================================================
-- Rentroll — 0003 RLS helpers
--
-- Every policy in this database is written in terms of these functions. They
-- exist for three reasons:
--
--   1. CORRECTNESS. A policy on `memberships` that itself queries `memberships`
--      recurses. SECURITY DEFINER breaks the cycle by reading the table with
--      the definer's rights, bypassing the policy exactly once and on purpose.
--
--   2. PERFORMANCE. Each is STABLE and returns a scalar or an array, so a
--      policy written as `(select app_private.f(...))` is hoisted to an
--      InitPlan and evaluated once per statement rather than once per row.
--
--   3. AUDITABILITY. The access rules live in six functions that can be read
--      in one sitting, not scattered across sixty policies.
--
-- SECURITY NOTE: every function is `set search_path = ''` and fully qualifies
-- every object. Without this, a caller who can create objects in a schema
-- earlier on the search path could hijack a SECURITY DEFINER body.
-- =============================================================================

-- ----------------------------------------------------------------- layer 0: who

create or replace function app_private.current_user_id()
returns uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select auth.uid();
$$;

comment on function app_private.current_user_id() is
  'The authenticated principal, or null. Deliberately thin so that tests can '
  'reason about a single source of identity.';

-- ----------------------------------------------------------------- layer 1: organisation

create or replace function app_private.member_organisation_ids()
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(m.organisation_id), '{}'::uuid[])
  from public.memberships m
  where m.user_id = auth.uid()
    and m.active;
$$;

comment on function app_private.member_organisation_ids() is
  'Every organisation the caller currently belongs to. This is the outer '
  'tenancy boundary — nothing outside this set is ever readable.';

create or replace function app_private.is_member_of(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.user_id = auth.uid()
      and m.organisation_id = p_organisation_id
      and m.active
  );
$$;

-- ----------------------------------------------------------------- layer 2: user class

create or replace function app_private.user_class_in(p_organisation_id uuid)
returns public.user_class
language sql
stable
security definer
set search_path = ''
as $$
  select r.user_class
  from public.memberships m
  join public.roles r on r.id = m.role_id
  where m.user_id = auth.uid()
    and m.organisation_id = p_organisation_id
    and m.active;
$$;

comment on function app_private.user_class_in(uuid) is
  'INTERNAL staff reach records through scope. EXTERNAL people reach records '
  'only through a relationship — ownership, tenancy, or work-order '
  'assignment — never through a job title.';

create or replace function app_private.is_internal(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(app_private.user_class_in(p_organisation_id) = 'INTERNAL', false);
$$;

-- ----------------------------------------------------------------- layer 3: permission

create or replace function app_private.has_permission(
  p_organisation_id uuid,
  p_permission      public.app_permission
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    join public.role_permissions rp on rp.role_id = m.role_id
    where m.user_id = auth.uid()
      and m.organisation_id = p_organisation_id
      and m.active
      and rp.permission = p_permission
  );
$$;

comment on function app_private.has_permission(uuid, public.app_permission) is
  'Access-control layer 3. Resolves through role_permissions only. No caller '
  'anywhere — SQL, Node or Deno — may test a role key instead.';

create or replace function app_private.permissions_in(p_organisation_id uuid)
returns public.app_permission[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(rp.permission order by rp.permission), '{}'::public.app_permission[])
  from public.memberships m
  join public.role_permissions rp on rp.role_id = m.role_id
  where m.user_id = auth.uid()
    and m.organisation_id = p_organisation_id
    and m.active;
$$;

comment on function app_private.permissions_in(uuid) is
  'The caller''s full permission set in one organisation, for the session '
  'bootstrap endpoint. Never used to decide access — has_permission is.';

-- ----------------------------------------------------------------- layer 4: scope

-- Written in plpgsql, not SQL, on purpose. A scalar SQL function that selects
-- zero rows returns NULL — and NULL here means "unrestricted". A non-member
-- would therefore be granted the whole organisation. The membership lookup and
-- the unrestricted case must be distinguishable, so they are separate branches.
create or replace function app_private.property_scope(p_organisation_id uuid)
returns uuid[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_membership_id uuid;
  v_scope_all     boolean;
  v_scope         uuid[];
begin
  select m.id, m.scope_all
    into v_membership_id, v_scope_all
  from public.memberships m
  where m.user_id = auth.uid()
    and m.organisation_id = p_organisation_id
    and m.active;

  if v_membership_id is null then
    return '{}'::uuid[];          -- not a member: reaches nothing
  end if;

  if v_scope_all then
    return null;                  -- unrestricted within the organisation
  end if;

  select coalesce(array_agg(s.property_id), '{}'::uuid[])
    into v_scope
  from public.membership_property_scope s
  where s.membership_id = v_membership_id;

  return v_scope;                 -- possibly empty, which is a valid state
end;
$$;

comment on function app_private.property_scope(uuid) is
  'Access-control layer 4, staff side. NULL means unrestricted within the '
  'organisation. An empty array means this membership reaches no property at '
  'all — which is a real and valid state, distinct from unrestricted. '
  'Callers MUST use `is null` to test for unrestricted; a null-propagating '
  'comparison would silently grant everything.';

-- Composed guard used by every property-bearing table from the properties
-- migration onward. Redefined there to add the EXTERNAL relationship layer
-- once ownerships, tenancies and work orders exist.
create or replace function app_private.can_reach_property(
  p_organisation_id uuid,
  p_property_id     uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app_private.is_member_of(p_organisation_id)
     and (
       app_private.property_scope(p_organisation_id) is null
       or p_property_id = any (app_private.property_scope(p_organisation_id))
     );
$$;

comment on function app_private.can_reach_property(uuid, uuid) is
  'Layers 1 and 4 composed. The properties migration replaces this body to '
  'add layer 2 so that owners see only what Ownership links to them, tenants '
  'only their own tenancy, and vendors only work orders assigned to them.';

-- ----------------------------------------------------------------- active organisation

-- Defence in depth for the Fastify service. The API sets this per transaction
-- from the validated request path; when it is present, policies additionally
-- refuse rows outside it. Direct PostgREST reads never set it, and fall back
-- to the full membership boundary, so this can only ever narrow access.
create or replace function app_private.request_organisation_id()
returns uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select nullif(current_setting('rentroll.organisation_id', true), '')::uuid;
$$;

comment on function app_private.request_organisation_id() is
  'The organisation the current request declared it was operating in, or null. '
  'Set by the API with SET LOCAL. Because it only ever adds a condition, a '
  'missing or forged value cannot widen access beyond membership.';

create or replace function app_private.organisation_visible(p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select app_private.is_member_of(p_organisation_id)
     and coalesce(
           app_private.request_organisation_id() = p_organisation_id,
           true  -- no declared organisation: membership alone decides
         );
$$;

comment on function app_private.organisation_visible(uuid) is
  'THE organisation predicate. Every tenant table''s policy begins with this. '
  'Enforces layer 1 and, when the API declared one, pins the request to a '
  'single organisation so two organisations can never be merged into one view.';

-- ----------------------------------------------------------------- grants

revoke all on function
  app_private.current_user_id(),
  app_private.member_organisation_ids(),
  app_private.is_member_of(uuid),
  app_private.user_class_in(uuid),
  app_private.is_internal(uuid),
  app_private.has_permission(uuid, public.app_permission),
  app_private.permissions_in(uuid),
  app_private.property_scope(uuid),
  app_private.can_reach_property(uuid, uuid),
  app_private.request_organisation_id(),
  app_private.organisation_visible(uuid)
from public;

grant execute on function
  app_private.current_user_id(),
  app_private.member_organisation_ids(),
  app_private.is_member_of(uuid),
  app_private.user_class_in(uuid),
  app_private.is_internal(uuid),
  app_private.has_permission(uuid, public.app_permission),
  app_private.permissions_in(uuid),
  app_private.property_scope(uuid),
  app_private.can_reach_property(uuid, uuid),
  app_private.request_organisation_id(),
  app_private.organisation_visible(uuid)
to authenticated, service_role;
