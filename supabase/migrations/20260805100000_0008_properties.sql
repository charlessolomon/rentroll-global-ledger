-- =============================================================================
-- Rentroll — 0008 properties, units, parties and ownership
--
-- This migration completes the access model. Until now `can_reach_property`
-- only knew layers 1 and 4 (organisation and staff scope), because the tables
-- that express a RELATIONSHIP did not exist. They do now, so layer 2 is
-- implemented at the bottom of this file: an owner reaches what Ownership
-- links to them, a tenant reaches their own tenancy's property, and neither
-- reaches anything else.
--
-- ONE PERSON RECORD THROUGHOUT. `parties` is the person: applicant, prospect,
-- approved, tenant, owner, vendor are STAGES of one row, not separate records.
-- Approving an application advances a stage; it never creates a second person.
-- =============================================================================

create type public.property_type as enum (
  'apartment_block', 'detached', 'terrace', 'duplex', 'condo', 'land'
);

create type public.unit_status as enum ('occupied', 'vacant', 'notice', 'offline');

create type public.party_stage as enum (
  'applicant', 'prospect', 'approved', 'tenant', 'owner', 'vendor'
);

create type public.application_fee_mode as enum ('none', 'fixed', 'custom');

-- ----------------------------------------------------------------- properties

create table public.properties (
  id                   uuid primary key default extensions.gen_random_uuid(),
  organisation_id      uuid not null references public.organisations (id) on delete restrict,
  jurisdiction_code    text not null references public.jurisdictions (code) on delete restrict,

  name                 text not null check (length(btrim(name)) between 1 and 200),
  address_line         text not null,
  city                 text not null,
  region               text not null,
  property_type        public.property_type not null,

  cover_photo_url      text,
  year_built           integer check (year_built between 1800 and 2100),
  description          text not null default '',

  -- The application fee is decided PER PROPERTY by the agent, not centrally.
  application_fee_mode public.application_fee_mode not null default 'none',
  application_fee_amount   public.money_amount check (application_fee_amount >= 0),
  application_fee_currency public.currency_code,

  -- Public, shareable link. Globally unique so the URL can be short.
  application_slug     text not null unique
                       check (application_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
                              and length(application_slug) between 3 and 80),
  applications_open    boolean not null default true,

  archived_at          timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  -- 'none' must carry no amount; 'fixed' and 'custom' must carry one. Without
  -- this, a property could advertise a fee mode that contradicts its amount.
  constraint properties_fee_shape check (
    (application_fee_mode = 'none'
       and application_fee_amount is null and application_fee_currency is null)
    or (application_fee_mode <> 'none'
       and application_fee_amount is not null and application_fee_currency is not null)
  )
);

comment on table public.properties is
  'A managed property. jurisdiction_code decides which fee stack, which '
  'compliance rows and which government touchpoints apply — a Lagos property '
  'never shows FCRA screening, a Texas one never shows stamp duty.';
comment on column public.properties.application_slug is
  'Used in the public application URL, which is reachable without a login. '
  'Never reuse a slug: an old link would resolve to a different property.';

create index properties_org_idx on public.properties (organisation_id) where archived_at is null;
create index properties_jurisdiction_idx on public.properties (jurisdiction_code);

create trigger properties_set_updated_at
  before update on public.properties
  for each row execute function app_private.set_updated_at();

create trigger properties_audit
  after insert or update or delete on public.properties
  for each row execute function app_private.audit_row('{}', 'Property');

-- The scope table was created in 0002 before properties existed. Now that it
-- does, the referential integrity it always needed can be added.
alter table public.membership_property_scope
  add constraint membership_property_scope_property_fk
  foreign key (property_id) references public.properties (id) on delete cascade;

-- A membership may only be scoped to properties in ITS OWN organisation.
create or replace function app_private.assert_scope_same_organisation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_membership_org uuid;
  v_property_org   uuid;
begin
  select m.organisation_id into v_membership_org
  from public.memberships m where m.id = new.membership_id;

  select p.organisation_id into v_property_org
  from public.properties p where p.id = new.property_id;

  if v_membership_org is distinct from v_property_org then
    raise exception
      'Cannot scope a membership in organisation % to a property in organisation %.',
      v_membership_org, v_property_org
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create constraint trigger membership_property_scope_org_check
  after insert or update on public.membership_property_scope
  deferrable initially immediate
  for each row execute function app_private.assert_scope_same_organisation();

-- ----------------------------------------------------------------- units

create table public.units (
  id               uuid primary key default extensions.gen_random_uuid(),
  organisation_id  uuid not null references public.organisations (id) on delete restrict,
  property_id      uuid not null references public.properties (id) on delete cascade,

  label            text not null check (length(btrim(label)) between 1 and 80),
  bedrooms         smallint not null default 0 check (bedrooms >= 0),
  bathrooms        smallint not null default 0 check (bathrooms >= 0),
  size_sqm         numeric(10,2) check (size_sqm > 0),

  market_rent_amount   public.money_amount not null check (market_rent_amount >= 0),
  market_rent_currency public.currency_code not null,
  rent_cycle           public.rent_cycle not null,

  amenities        text[] not null default '{}',
  status           public.unit_status not null default 'vacant',

  archived_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  constraint units_label_unique unique (property_id, label)
);

comment on column public.units.rent_cycle is
  'Market rent is an amount PLUS a cycle. ₦4,500,000 annual and $3,750 monthly '
  'are close in value and nothing may compare them without this column.';
comment on column public.units.status is
  'Occupancy as recorded. Derived from tenancies in practice; kept explicit so '
  'a unit can be taken offline for works without inventing a fake tenancy.';

create index units_property_idx on public.units (property_id) where archived_at is null;
create index units_org_idx on public.units (organisation_id);

create trigger units_set_updated_at
  before update on public.units
  for each row execute function app_private.set_updated_at();

create trigger units_audit
  after insert or update or delete on public.units
  for each row execute function app_private.audit_row('{}', 'Unit');

-- Denormalised organisation_id must agree with the parent property's. It is
-- denormalised deliberately: RLS predicates on organisation_id are the hot
-- path, and joining to properties on every row check is measurably worse.
create or replace function app_private.assert_child_organisation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_parent_org uuid;
  v_parent_col text := tg_argv[0];
  v_parent_tbl text := tg_argv[1];
  v_parent_id  uuid;
begin
  v_parent_id := (to_jsonb(new) ->> v_parent_col)::uuid;

  execute format('select organisation_id from public.%I where id = $1', v_parent_tbl)
    into v_parent_org using v_parent_id;

  if v_parent_org is distinct from new.organisation_id then
    raise exception
      'organisation_id % does not match parent %.% (%).',
      new.organisation_id, v_parent_tbl, v_parent_id, v_parent_org
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create constraint trigger units_organisation_check
  after insert or update of organisation_id, property_id on public.units
  deferrable initially immediate
  for each row execute function app_private.assert_child_organisation('property_id', 'properties');

-- ----------------------------------------------------------------- photography

-- Photographs are content, not decoration, so they get a table: ordering,
-- captions and a storage path rather than an array of URLs.
create table public.media_assets (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,

  property_id     uuid references public.properties (id) on delete cascade,
  unit_id         uuid references public.units (id) on delete cascade,

  storage_path    text not null,
  caption         text,
  sort_order      integer not null default 0,
  width           integer,
  height          integer,
  content_type    text,
  bytes           bigint check (bytes >= 0),

  uploaded_by     uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),

  -- Attached to exactly one subject.
  constraint media_assets_one_subject check (num_nonnulls(property_id, unit_id) = 1)
);

comment on table public.media_assets is
  'Property and unit photography. storage_path points into a PRIVATE Supabase '
  'Storage bucket; the API hands out short-lived signed URLs, so a photograph '
  'of a tenant''s home is not a public object with a guessable address.';

create index media_assets_property_idx on public.media_assets (property_id, sort_order)
  where property_id is not null;
create index media_assets_unit_idx on public.media_assets (unit_id, sort_order)
  where unit_id is not null;

-- ----------------------------------------------------------------- parties

create table public.parties (
  id                 uuid primary key default extensions.gen_random_uuid(),
  organisation_id    uuid not null references public.organisations (id) on delete restrict,
  -- Set once the person has an account. Applicants have none: the public form
  -- takes no login, so a party exists long before any user does.
  user_id            uuid references public.users (id) on delete set null,

  name               text not null check (length(btrim(name)) between 1 and 200),
  email              extensions.citext,
  phone              text,
  avatar_url         text,

  stage              public.party_stage not null default 'applicant',
  country            public.country_code,
  reporting_currency public.currency_code,

  employer           text,
  monthly_income_amount   public.money_amount check (monthly_income_amount >= 0),
  monthly_income_currency public.currency_code,

  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),

  constraint parties_income_paired
    check (num_nulls(monthly_income_amount, monthly_income_currency) <> 1),
  -- Some way to reach them. A person with neither cannot be sent a receipt,
  -- a reminder or an adverse action notice.
  constraint parties_contactable check (email is not null or phone is not null)
);

comment on table public.parties is
  'ONE PERSON RECORD THROUGHOUT. applicant -> prospect -> approved -> tenant '
  'is a change of `stage` on this row. There is no separate verification '
  'record, no second user, and no re-keying of a person on approval.';
comment on column public.parties.user_id is
  'Null until the person signs in. Linking happens on approval or invitation, '
  'which is what turns an application into a portal login without creating a '
  'duplicate person.';

create index parties_org_idx on public.parties (organisation_id);
create index parties_user_idx on public.parties (user_id) where user_id is not null;
create index parties_stage_idx on public.parties (organisation_id, stage);
-- One party per person per organisation, once they have an account.
create unique index parties_user_unique on public.parties (organisation_id, user_id)
  where user_id is not null;

create trigger parties_set_updated_at
  before update on public.parties
  for each row execute function app_private.set_updated_at();

-- Redacts nothing today, but the redact list is explicit so that the next
-- person to add a field here has to decide whether it belongs in the trail.
create trigger parties_audit
  after insert or update or delete on public.parties
  for each row execute function app_private.audit_row('{}', 'Party');

-- ----------------------------------------------------------------- ownership

create table public.ownerships (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  party_id        uuid not null references public.parties (id) on delete restrict,

  property_id     uuid references public.properties (id) on delete cascade,
  unit_id         uuid references public.units (id) on delete cascade,

  share_percent   numeric(7,4) not null check (share_percent > 0 and share_percent <= 100),
  from_date       date not null,
  to_date         date,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint ownerships_one_subject check (num_nonnulls(property_id, unit_id) = 1),
  constraint ownerships_period check (to_date is null or to_date > from_date)
);

comment on table public.ownerships is
  'Links an owner to a property or a unit with a percentage share over a date '
  'range. Co-ownership is normal and must work: several rows for one subject, '
  'summing to no more than 100% at any instant.';

create index ownerships_party_idx on public.ownerships (party_id);
create index ownerships_property_idx on public.ownerships (property_id) where property_id is not null;
create index ownerships_unit_idx on public.ownerships (unit_id) where unit_id is not null;

create trigger ownerships_set_updated_at
  before update on public.ownerships
  for each row execute function app_private.set_updated_at();

create trigger ownerships_audit
  after insert or update or delete on public.ownerships
  for each row execute function app_private.audit_row('{}', 'Ownership');

-- Shares may not exceed 100% for the same subject over overlapping dates. An
-- exclusion constraint cannot express a SUM, so this is a constraint trigger.
-- It is DEFERRABLE so that a transaction transferring 50% from one owner to
-- another may momentarily exceed 100% mid-statement and still commit.
create or replace function app_private.assert_ownership_shares()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject_col text;
  v_subject_id  uuid;
  v_total       numeric;
  v_at          date;
begin
  if new.property_id is not null then
    v_subject_col := 'property_id';
    v_subject_id  := new.property_id;
  else
    v_subject_col := 'unit_id';
    v_subject_id  := new.unit_id;
  end if;

  -- Check at every boundary this row introduces, which is where a sum can
  -- first tip over 100%.
  foreach v_at in array array[new.from_date, coalesce(new.to_date - 1, new.from_date)] loop
    execute format(
      'select coalesce(sum(share_percent), 0) from public.ownerships
        where %I = $1 and daterange(from_date, to_date, ''[)'') @> $2',
      v_subject_col
    ) into v_total using v_subject_id, v_at;

    if v_total > 100 then
      raise exception
        'Ownership shares for % % total %%% on %, which exceeds 100%%.',
        v_subject_col, v_subject_id, v_total, v_at
        using errcode = '23514';
    end if;
  end loop;

  return new;
end;
$$;

create constraint trigger ownerships_share_total_check
  after insert or update on public.ownerships
  deferrable initially deferred
  for each row execute function app_private.assert_ownership_shares();

-- ----------------------------------------------------------------- documents

create table public.property_documents (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  property_id     uuid not null references public.properties (id) on delete cascade,

  document_type   public.document_type_key not null,
  title           text not null,
  storage_path    text not null,
  reference       text,
  issued_on       date,
  expires_on      date,

  uploaded_by     uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint property_documents_dates check (expires_on is null or issued_on is null or expires_on >= issued_on)
);

comment on table public.property_documents is
  'Certificate of Occupancy, Governor''s Consent, broker licence and the like. '
  'expires_on drives the reminder job — an expired C of O found at the point '
  'of sale is a different problem from one found ninety days out.';

create index property_documents_property_idx on public.property_documents (property_id);
create index property_documents_expiry_idx on public.property_documents (expires_on)
  where expires_on is not null;

create trigger property_documents_set_updated_at
  before update on public.property_documents
  for each row execute function app_private.set_updated_at();

-- =============================================================================
-- ACCESS CONTROL LAYER 2 — relationships
--
-- Replaces the placeholder from 0003. An EXTERNAL person now reaches exactly
-- the properties a relationship gives them, and nothing else. Tenancies and
-- work orders do not exist yet, so their clauses are added by the migrations
-- that create them; owners are complete here.
-- =============================================================================

create or replace function app_private.party_id_in(p_organisation_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select p.id
  from public.parties p
  where p.user_id = auth.uid()
    and p.organisation_id = p_organisation_id
  limit 1;
$$;

comment on function app_private.party_id_in(uuid) is
  'The person record behind the signed-in user in one organisation. This is '
  'the hinge of external access: without a party row, an EXTERNAL user reaches '
  'nothing at all.';

create or replace function app_private.owned_property_ids(p_organisation_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(distinct pid), '{}'::uuid[])
  from (
    select coalesce(o.property_id, u.property_id) as pid
    from public.ownerships o
    left join public.units u on u.id = o.unit_id
    where o.organisation_id = p_organisation_id
      and o.party_id = app_private.party_id_in(p_organisation_id)
      -- Current ownership only. A share that ended last year does not grant
      -- access to this year's rent roll.
      and daterange(o.from_date, o.to_date, '[)') @> current_date
  ) s
  where pid is not null;
$$;

comment on function app_private.owned_property_ids(uuid) is
  'Properties the caller currently owns, whether the share is held against '
  'the property or against one of its units.';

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
     and case
           -- INTERNAL staff: layer 4, the property scope on their membership.
           when app_private.is_internal(p_organisation_id) then
             app_private.property_scope(p_organisation_id) is null
             or p_property_id = any (app_private.property_scope(p_organisation_id))
           -- EXTERNAL people: layer 2, relationships only. Never a job title.
           else
             p_property_id = any (app_private.owned_property_ids(p_organisation_id))
         end;
$$;

comment on function app_private.can_reach_property(uuid, uuid) is
  'THE property predicate. Layers 1, 2 and 4 composed. Later migrations extend '
  'the EXTERNAL branch as tenancies and work orders introduce new '
  'relationships; the INTERNAL branch is complete.';

grant execute on function
  app_private.party_id_in(uuid),
  app_private.owned_property_ids(uuid)
  to authenticated, service_role;

-- ----------------------------------------------------------------- RLS

alter table public.properties            enable row level security;
alter table public.properties            force  row level security;
alter table public.units                 enable row level security;
alter table public.units                 force  row level security;
alter table public.media_assets          enable row level security;
alter table public.media_assets          force  row level security;
alter table public.parties               enable row level security;
alter table public.parties               force  row level security;
alter table public.ownerships            enable row level security;
alter table public.ownerships            force  row level security;
alter table public.property_documents    enable row level security;
alter table public.property_documents    force  row level security;

create policy properties_select on public.properties
  for select to authenticated
  using (
    (select app_private.organisation_visible(properties.organisation_id))
    and (select app_private.can_reach_property(properties.organisation_id, properties.id))
  );

create policy properties_insert on public.properties
  for insert to authenticated
  with check ((select app_private.has_permission(properties.organisation_id, 'property.create')));

create policy properties_update on public.properties
  for update to authenticated
  using (
    (select app_private.has_permission(properties.organisation_id, 'property.edit'))
    and (select app_private.can_reach_property(properties.organisation_id, properties.id))
  )
  with check ((select app_private.has_permission(properties.organisation_id, 'property.edit')));

create policy units_select on public.units
  for select to authenticated
  using (
    (select app_private.organisation_visible(units.organisation_id))
    and (select app_private.can_reach_property(units.organisation_id, units.property_id))
  );

create policy units_write on public.units
  for all to authenticated
  using (
    (select app_private.has_permission(units.organisation_id, 'unit.edit'))
    and (select app_private.can_reach_property(units.organisation_id, units.property_id))
  )
  with check ((select app_private.has_permission(units.organisation_id, 'unit.edit')));

create policy media_assets_select on public.media_assets
  for select to authenticated
  using (
    (select app_private.organisation_visible(media_assets.organisation_id))
    and exists (
      select 1 from public.properties p
      where p.id = coalesce(
              media_assets.property_id,
              (select u.property_id from public.units u where u.id = media_assets.unit_id)
            )
    )
  );

create policy media_assets_write on public.media_assets
  for all to authenticated
  using ((select app_private.has_permission(media_assets.organisation_id, 'property.edit')))
  with check ((select app_private.has_permission(media_assets.organisation_id, 'property.edit')));

-- A person always reads their own party row, which is what makes the tenant
-- and owner portals work. Staff read the directory subject to property.view.
create policy parties_select_self on public.parties
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy parties_select_staff on public.parties
  for select to authenticated
  using (
    (select app_private.organisation_visible(parties.organisation_id))
    and (select app_private.is_internal(parties.organisation_id))
    and (select app_private.has_permission(parties.organisation_id, 'property.view'))
  );

create policy parties_write on public.parties
  for all to authenticated
  using ((select app_private.has_permission(parties.organisation_id, 'tenancy.create')))
  with check ((select app_private.has_permission(parties.organisation_id, 'tenancy.create')));

create policy ownerships_select on public.ownerships
  for select to authenticated
  using (
    (select app_private.organisation_visible(ownerships.organisation_id))
    and (
      -- An owner always sees their own share, including its percentage.
      ownerships.party_id = (select app_private.party_id_in(ownerships.organisation_id))
      or (select app_private.is_internal(ownerships.organisation_id))
    )
  );

create policy ownerships_write on public.ownerships
  for all to authenticated
  using ((select app_private.has_permission(ownerships.organisation_id, 'property.edit')))
  with check ((select app_private.has_permission(ownerships.organisation_id, 'property.edit')));

create policy property_documents_select on public.property_documents
  for select to authenticated
  using (
    (select app_private.organisation_visible(property_documents.organisation_id))
    and (select app_private.has_permission(property_documents.organisation_id, 'document.view'))
    and (select app_private.can_reach_property(property_documents.organisation_id,
                                               property_documents.property_id))
  );

create policy property_documents_write on public.property_documents
  for all to authenticated
  using ((select app_private.has_permission(property_documents.organisation_id, 'property.edit')))
  with check ((select app_private.has_permission(property_documents.organisation_id, 'property.edit')));

-- ----------------------------------------------------------------- grants

grant select on public.properties, public.units, public.media_assets,
                public.parties, public.ownerships, public.property_documents
  to authenticated;

grant insert, update, delete on public.properties, public.units, public.media_assets,
                public.parties, public.ownerships, public.property_documents
  to authenticated;

grant select, insert, update, delete on public.properties, public.units,
                public.media_assets, public.parties, public.ownerships,
                public.property_documents
  to service_role;
