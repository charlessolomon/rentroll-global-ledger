alter table public.users
  add column platform_admin boolean not null default false;

comment on column public.users.platform_admin is
  'Platform owner. Grants exactly two things: the right to see every '
  'organisation row and the right to create one. It grants NO access to any '
  'organisation''s own records — properties, tenancies, people, money, '
  'messages and documents all remain governed by membership, so a platform '
  'owner with no membership reads none of them. There is deliberately no '
  'in-app path that sets this column: it is granted by a script holding direct '
  'database credentials, so a compromised web session can never mint one.';

revoke update (platform_admin) on public.users from authenticated;

create or replace function app_private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select u.platform_admin from public.users u where u.id = auth.uid()),
    false
  );
$$;

comment on function app_private.is_platform_admin() is
  'True for a platform owner. Used ONLY by the organisations policies below. '
  'It is never composed into another table''s policy, which is what keeps the '
  'organisation boundary intact for everybody including us.';

revoke all on function app_private.is_platform_admin() from public;
grant execute on function app_private.is_platform_admin() to authenticated;

drop policy if exists organisations_select_member on public.organisations;
create policy organisations_select_member on public.organisations
  for select to authenticated
  using (
    (select app_private.organisation_visible(organisations.id))
    or (select app_private.is_platform_admin())
  );

drop policy if exists organisations_insert_platform on public.organisations;
create policy organisations_insert_platform on public.organisations
  for insert to authenticated
  with check ((select app_private.is_platform_admin()));

grant insert on public.organisations to authenticated;

create table public.platform_audit (
  id              uuid primary key default extensions.gen_random_uuid(),
  actor_user_id   uuid references public.users (id) on delete set null,
  action          text not null check (length(btrim(action)) between 1 and 80),
  organisation_id uuid references public.organisations (id) on delete set null,
  detail          jsonb not null default '{}'::jsonb,
  occurred_at     timestamptz not null default now()
);

comment on table public.platform_audit is
  'Every platform-owner action, append-only. A capability that crosses the '
  'organisation boundary has to leave a trail that the organisations it '
  'crosses cannot edit.';

create index platform_audit_time_idx on public.platform_audit (occurred_at desc);

create trigger platform_audit_append_only
  before update or delete on public.platform_audit
  for each row execute function app_private.reject_mutation();

alter table public.platform_audit enable row level security;
alter table public.platform_audit force row level security;

create policy platform_audit_select on public.platform_audit
  for select to authenticated
  using ((select app_private.is_platform_admin()));

grant select on public.platform_audit to authenticated;
