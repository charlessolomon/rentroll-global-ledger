-- =============================================================================
-- Rentroll — 0002 identity and access
--
-- The four independent layers of access control, as tables:
--
--   Layer 1  ORGANISATION  every tenant row carries organisation_id
--   Layer 2  USER CLASS    INTERNAL staff vs EXTERNAL relationship-derived
--   Layer 3  PERMISSION    verb.object strings grouped into editable presets
--   Layer 4  SCOPE         which properties a membership may reach
--
-- Layer 4 deliberately replaces the frontend's `scopePropertyIds: ID[] | null`
-- with an explicit boolean plus a join table. An array column cannot drive an
-- index-backed RLS predicate, and the array form cannot distinguish "the whole
-- organisation" from "scoped to zero properties" without overloading null.
-- =============================================================================

-- ----------------------------------------------------------------- users

create table public.users (
  id           uuid primary key references auth.users (id) on delete cascade,
  name         text        not null check (length(btrim(name)) between 1 and 200),
  email        extensions.citext not null unique,
  phone        text,
  avatar_url   text,
  user_class   public.user_class not null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

comment on table public.users is
  'Person profile, one row per auth.users row. There is ONE person record '
  'throughout the product: applicant, prospect, approved and tenant are stages '
  'of the same party, never separate user records.';
comment on column public.users.user_class is
  'Access-control layer 2. Denormalised from the roles this person holds so '
  'that staff and external people can be told apart before any membership is '
  'loaded.';

create trigger users_set_updated_at
  before update on public.users
  for each row execute function app_private.set_updated_at();

-- ----------------------------------------------------------------- organisations

create table public.organisations (
  id                 uuid primary key default extensions.gen_random_uuid(),
  slug               text        not null unique
                                 check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 2 and 64),
  name               text        not null check (length(btrim(name)) between 1 and 200),
  legal_name         text        not null check (length(btrim(legal_name)) between 1 and 300),
  logo_url           text,
  brand_color        text        not null default '#1F5C4A'
                                 check (brand_color ~* '^#[0-9a-f]{6}$'),
  country            public.country_code not null,
  reporting_currency public.currency_code not null,
  support_email      extensions.citext,
  support_phone      text,
  archived_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table public.organisations is
  'A customer organisation. The hard tenancy boundary: no organisation may '
  'ever see another''s data, and no view may merge two.';
comment on column public.organisations.slug is
  'Stable public identifier used in shareable application links and on '
  'customer-branded artifacts. Never reuse a slug after archiving.';
comment on column public.organisations.reporting_currency is
  'The currency this organisation''s headline figures are presented in. The '
  'operating figure, exchange rate and rate date always accompany it.';

create trigger organisations_set_updated_at
  before update on public.organisations
  for each row execute function app_private.set_updated_at();

-- ----------------------------------------------------------------- licensing

create table public.organisation_licences (
  id                  uuid primary key default extensions.gen_random_uuid(),
  organisation_id     uuid not null references public.organisations (id) on delete cascade,
  body                text not null check (length(btrim(body)) between 1 and 120),
  registration_number text not null check (length(btrim(registration_number)) between 1 and 120),
  issued_on           date,
  expires_on          date not null,
  -- Certificate upload lands in the documents stage; the FK is added there.
  certificate_document_id uuid,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint organisation_licences_body_unique unique (organisation_id, body),
  constraint organisation_licences_dates check (issued_on is null or issued_on <= expires_on)
);

comment on table public.organisation_licences is
  'Agent licensing, captured at onboarding (LASRERA register in Nigeria). '
  'Drives the "registered" badge on that organisation''s public forms and the '
  'admin warnings at 60 and 30 days before expiry.';

create index organisation_licences_org_idx on public.organisation_licences (organisation_id);
create index organisation_licences_expiry_idx on public.organisation_licences (expires_on);

create trigger organisation_licences_set_updated_at
  before update on public.organisation_licences
  for each row execute function app_private.set_updated_at();

-- ----------------------------------------------------------------- roles

create table public.roles (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid references public.organisations (id) on delete cascade,
  key             text not null check (key ~ '^[a-z][a-z0-9_]{1,40}$'),
  label           text not null,
  description     text not null default '',
  user_class      public.user_class not null,
  is_system       boolean generated always as (organisation_id is null) stored,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.roles is
  'Permission presets stored as DATA, editable in Administration. '
  'organisation_id null means a platform-supplied preset shared by every '
  'organisation; a non-null organisation_id is that organisation''s own '
  'preset, typically cloned from a system one.';

-- One system role per key; one custom role per key per organisation.
create unique index roles_system_key_unique
  on public.roles (key) where organisation_id is null;
create unique index roles_org_key_unique
  on public.roles (organisation_id, key) where organisation_id is not null;
create index roles_org_idx on public.roles (organisation_id);

create trigger roles_set_updated_at
  before update on public.roles
  for each row execute function app_private.set_updated_at();

create table public.role_permissions (
  role_id    uuid not null references public.roles (id) on delete cascade,
  permission public.app_permission not null,
  primary key (role_id, permission)
);

comment on table public.role_permissions is
  'Access-control layer 3. The only place a permission is granted. Nothing in '
  'the system may test a role KEY to decide what is allowed.';

-- ----------------------------------------------------------------- memberships

create table public.memberships (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  user_id         uuid not null references public.users (id) on delete cascade,
  role_id         uuid not null references public.roles (id) on delete restrict,
  title           text,
  scope_all       boolean not null default true,
  active          boolean not null default true,
  invited_by      uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint memberships_one_per_org unique (organisation_id, user_id)
);

comment on table public.memberships is
  'One role per person per organisation. A person may belong to several '
  'organisations; their permissions and scope are evaluated per organisation, '
  'never unioned across them.';
comment on column public.memberships.scope_all is
  'Access-control layer 4. True means every property in the organisation. '
  'False means exactly the rows in membership_property_scope — which may be '
  'none, in which case this membership reaches no property at all.';

create index memberships_user_idx on public.memberships (user_id) where active;
create index memberships_org_idx on public.memberships (organisation_id) where active;
create index memberships_role_idx on public.memberships (role_id);

create trigger memberships_set_updated_at
  before update on public.memberships
  for each row execute function app_private.set_updated_at();

-- A membership may only use a system role or one of its OWN organisation's
-- roles. Postgres cannot express this as a CHECK because it spans two tables,
-- and a composite foreign key cannot be used because roles.organisation_id is
-- nullable for system presets.
create or replace function app_private.assert_role_belongs_to_organisation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  role_org uuid;
  role_key text;
begin
  select r.organisation_id, r.key into role_org, role_key
  from public.roles r
  where r.id = new.role_id;

  if not found then
    raise exception 'Role % does not exist.', new.role_id using errcode = '23503';
  end if;

  if role_org is not null and role_org <> new.organisation_id then
    raise exception
      'Role % belongs to organisation %, not %. Roles never cross organisations.',
      role_key, role_org, new.organisation_id
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create constraint trigger memberships_role_organisation_check
  after insert or update of role_id, organisation_id on public.memberships
  deferrable initially immediate
  for each row execute function app_private.assert_role_belongs_to_organisation();

-- ----------------------------------------------------------------- scope

create table public.membership_property_scope (
  membership_id uuid not null references public.memberships (id) on delete cascade,
  -- FK to public.properties is added by the properties migration; that table
  -- does not exist yet and this one has to, because the RLS helpers in 0003
  -- read it. See 0007 for the constraint.
  property_id   uuid not null,
  created_at    timestamptz not null default now(),
  primary key (membership_id, property_id)
);

comment on table public.membership_property_scope is
  'Access-control layer 4. Read only when memberships.scope_all is false. A '
  'scoped agent sees exactly these properties everywhere — lists, search, '
  'command palette, dashboard counts — absent, not merely hidden.';

create index membership_property_scope_property_idx
  on public.membership_property_scope (property_id);

-- ----------------------------------------------------------------- grants

grant select on public.users, public.organisations, public.organisation_licences,
                public.roles, public.role_permissions, public.memberships,
                public.membership_property_scope
  to authenticated;

grant select, insert, update, delete on
  public.users, public.organisations, public.organisation_licences,
  public.roles, public.role_permissions, public.memberships,
  public.membership_property_scope
  to service_role;
