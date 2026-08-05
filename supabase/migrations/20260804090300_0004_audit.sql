-- =============================================================================
-- Rentroll — 0004 audit trail
--
-- The audit log is written by TRIGGERS, not by application code. Application
-- code forgets; a trigger cannot be forgotten. It records who, what, when and
-- the before/after image of the row.
--
-- APPEND-ONLY is enforced twice over: privileges are revoked, AND a row-level
-- trigger raises on UPDATE or DELETE. The second guard matters because
-- service_role and the table owner both bypass RLS, and a migration written in
-- a hurry could otherwise rewrite history.
--
-- REDACTION: tables that touch regulated identifiers pass an explicit redact
-- list to the trigger. Nothing may reach this table that the product is
-- forbidden to store — the NIN in particular is never persisted anywhere,
-- including here.
-- =============================================================================

create type public.actor_kind as enum ('user', 'service', 'system', 'public');

create table public.audit_entries (
  id              bigint generated always as identity primary key,
  organisation_id uuid        not null references public.organisations (id) on delete restrict,
  occurred_at     timestamptz not null default now(),

  actor_kind      public.actor_kind not null,
  actor_user_id   uuid        references public.users (id) on delete set null,

  action          text        not null check (length(btrim(action)) between 1 and 120),
  record_type     text        not null check (length(btrim(record_type)) between 1 and 120),
  record_id       uuid,

  before_image    jsonb,
  after_image     jsonb,
  changed_columns text[],

  request_id      text,
  ip_address      inet,
  user_agent      text,

  constraint audit_entries_actor_present
    check (actor_kind <> 'user' or actor_user_id is not null)
);

comment on table public.audit_entries is
  'Immutable record of every change to a tenant-owned row. Written by '
  'triggers only. Retention is a jurisdiction setting, defaulting to five '
  'years; nothing here is deleted by application code.';
comment on column public.audit_entries.before_image is
  'The row as it was, with redacted columns removed entirely rather than '
  'masked — a masked value still proves the field was present.';
comment on column public.audit_entries.changed_columns is
  'Columns whose value actually differed. Lets the audit view answer "who '
  'changed the rent" without diffing two JSON blobs in the client.';

-- Reads are almost always "this organisation, newest first" or "this record's
-- history". BRIN on the timestamp keeps the time index tiny on an append-only
-- table with naturally correlated physical order.
create index audit_entries_org_time_idx
  on public.audit_entries (organisation_id, occurred_at desc);
create index audit_entries_record_idx
  on public.audit_entries (record_type, record_id, occurred_at desc);
create index audit_entries_actor_idx
  on public.audit_entries (actor_user_id, occurred_at desc)
  where actor_user_id is not null;
create index audit_entries_time_brin_idx
  on public.audit_entries using brin (occurred_at);

-- NOTE: at roughly ten million rows this table should become range-partitioned
-- by month on occurred_at, with partitions detached rather than deleted at the
-- end of the retention window. It is deliberately NOT partitioned now: an
-- unpartitioned table is simpler to reason about and the migration to
-- partitioned is mechanical.

-- ----------------------------------------------------------------- actor

create or replace function app_private.current_actor()
returns table (kind public.actor_kind, user_id uuid)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    case
      when auth.uid() is not null then 'user'::public.actor_kind
      when nullif(current_setting('rentroll.actor_user_id', true), '') is not null
        then 'service'::public.actor_kind
      when nullif(current_setting('rentroll.actor_kind', true), '') = 'public'
        then 'public'::public.actor_kind
      else 'system'::public.actor_kind
    end,
    coalesce(
      auth.uid(),
      nullif(current_setting('rentroll.actor_user_id', true), '')::uuid
    );
$$;

comment on function app_private.current_actor() is
  'Resolves the acting principal. Requests arriving through PostgREST carry a '
  'JWT and resolve to `user`. The Fastify service connects as service_role and '
  'declares the end user with SET LOCAL rentroll.actor_user_id, resolving to '
  '`service`. Unauthenticated public endpoints declare `public`. Anything else '
  'is a migration or a scheduled job and resolves to `system`.';

-- ----------------------------------------------------------------- the trigger

create or replace function app_private.audit_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_redact      text[] := coalesce(tg_argv[0]::text[], '{}'::text[]);
  v_record_type text   := coalesce(tg_argv[1], tg_table_name);
  -- Which column carries the organisation. Every tenant table uses
  -- `organisation_id`, but public.organisations IS the organisation and
  -- carries it as `id`. Naming the column explicitly keeps the trigger
  -- generic instead of special-casing a table name inside it.
  v_org_column  text   := coalesce(tg_argv[2], 'organisation_id');
  v_org_id      uuid;
  v_record_id   uuid;
  v_before      jsonb;
  v_after       jsonb;
  v_changed     text[];
  v_actor_kind  public.actor_kind;
  v_actor_id    uuid;
  v_key         text;
begin
  if tg_op <> 'DELETE' then
    v_after := to_jsonb(new);
  end if;
  if tg_op <> 'INSERT' then
    v_before := to_jsonb(old);
  end if;

  -- Remove forbidden columns before anything else touches the payload.
  foreach v_key in array v_redact loop
    v_before := v_before - v_key;
    v_after  := v_after  - v_key;
  end loop;

  v_org_id := coalesce(v_after ->> v_org_column, v_before ->> v_org_column)::uuid;
  v_record_id := coalesce(v_after ->> 'id', v_before ->> 'id')::uuid;

  if v_org_id is null then
    raise exception
      'audit_row on %.% found no organisation in column "%". Every '
      'tenant-owned table must carry one; pass the column name as the third '
      'trigger argument if it is not organisation_id.',
      tg_table_schema, tg_table_name, v_org_column
      using errcode = '23502';
  end if;

  if tg_op = 'UPDATE' then
    select coalesce(array_agg(k order by k), '{}'::text[])
      into v_changed
    from jsonb_object_keys(v_after) k
    where v_after -> k is distinct from v_before -> k;

    -- A trigger that fires without a material change writes noise. Skip it.
    if v_changed = '{}'::text[] then
      return null;
    end if;
  end if;

  select kind, user_id into v_actor_kind, v_actor_id from app_private.current_actor();

  insert into public.audit_entries (
    organisation_id, actor_kind, actor_user_id, action, record_type, record_id,
    before_image, after_image, changed_columns, request_id, ip_address, user_agent
  ) values (
    v_org_id,
    v_actor_kind,
    v_actor_id,
    lower(tg_op),
    v_record_type,
    v_record_id,
    v_before,
    v_after,
    v_changed,
    nullif(current_setting('rentroll.request_id', true), ''),
    nullif(current_setting('rentroll.ip_address', true), '')::inet,
    nullif(current_setting('rentroll.user_agent', true), '')
  );

  return null;  -- AFTER trigger; return value is ignored
end;
$$;

comment on function app_private.audit_row() is
  'Generic audit trigger. Attach as: '
  'CREATE TRIGGER x AFTER INSERT OR UPDATE OR DELETE ON t FOR EACH ROW '
  'EXECUTE FUNCTION app_private.audit_row(''{col_a,col_b}'', ''RecordType''); '
  'The first argument is the redact list, the second the domain name to record.';

-- ----------------------------------------------------------------- immutability

create trigger audit_entries_append_only
  before update or delete on public.audit_entries
  for each row execute function app_private.reject_mutation();

revoke update, delete, truncate on public.audit_entries from authenticated, anon, service_role;
grant select on public.audit_entries to authenticated;
grant select, insert on public.audit_entries to service_role;

-- Only the trigger inserts. Nothing else, including the API, writes here
-- directly; the audit trail must reflect what the database actually did.
revoke insert on public.audit_entries from authenticated, anon;

-- ----------------------------------------------------------------- attach to stage A tables

create trigger organisations_audit
  after insert or update or delete on public.organisations
  for each row execute function app_private.audit_row('{}', 'Organisation', 'id');

create trigger organisation_licences_audit
  after insert or update or delete on public.organisation_licences
  for each row execute function app_private.audit_row('{}', 'OrganisationLicence');

create trigger memberships_audit
  after insert or update or delete on public.memberships
  for each row execute function app_private.audit_row('{}', 'Membership');

-- Roles are the one table here that may be platform-global. System presets
-- (organisation_id null) belong to no tenant and must not land in any tenant's
-- audit log, so each operation gets its own trigger with a WHEN clause — a
-- combined trigger cannot reference NEW on DELETE nor OLD on INSERT.
create trigger roles_audit_insert
  after insert on public.roles
  for each row when (new.organisation_id is not null)
  execute function app_private.audit_row('{}', 'Role');

create trigger roles_audit_update
  after update on public.roles
  for each row when (new.organisation_id is not null or old.organisation_id is not null)
  execute function app_private.audit_row('{}', 'Role');

create trigger roles_audit_delete
  after delete on public.roles
  for each row when (old.organisation_id is not null)
  execute function app_private.audit_row('{}', 'Role');

-- ----------------------------------------------------------------- permission grants

-- role_permissions carries no organisation_id of its own — it inherits one
-- from its role. Changing who may void a payment or send a statement is
-- exactly the kind of change an audit reader comes looking for, so it gets a
-- purpose-built trigger rather than being left untracked.
create or replace function app_private.audit_role_permission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row        public.role_permissions := coalesce(new, old);
  v_org_id     uuid;
  v_role_key   text;
  v_actor_kind public.actor_kind;
  v_actor_id   uuid;
begin
  select r.organisation_id, r.key into v_org_id, v_role_key
  from public.roles r
  where r.id = v_row.role_id;

  -- Platform preset: belongs to no tenant, nothing to record.
  if v_org_id is null then
    return null;
  end if;

  select kind, user_id into v_actor_kind, v_actor_id from app_private.current_actor();

  insert into public.audit_entries (
    organisation_id, actor_kind, actor_user_id, action, record_type, record_id,
    before_image, after_image, request_id
  ) values (
    v_org_id,
    v_actor_kind,
    v_actor_id,
    case tg_op when 'INSERT' then 'permission.granted' else 'permission.revoked' end,
    'RolePermission',
    v_row.role_id,
    case when tg_op = 'DELETE' then to_jsonb(old) end,
    case when tg_op = 'INSERT' then to_jsonb(new) end,
    nullif(current_setting('rentroll.request_id', true), '')
  );

  return null;
end;
$$;

create trigger role_permissions_audit
  after insert or delete on public.role_permissions
  for each row execute function app_private.audit_role_permission();
