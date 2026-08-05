-- =============================================================================
-- Rentroll — 0005 reference data
--
-- "Every rule that varies by place is a ROW IN A DATA TABLE with an
--  effective_from date. Never a percentage, cap, deadline or notice period
--  written into code."
--
-- Two structural decisions follow from that, and from a distinction the
-- frontend does not currently draw:
--
--   A PLACE IS NOT A RULE SET. `jurisdictions` holds what a place IS — its
--   country, currency and date format, which do not change. `jurisdiction_rules`
--   holds what the law SAYS there at a point in time, as non-overlapping
--   effective-dated versions. A property references the place; a record
--   produced under the law pins the exact rule version that produced it.
--
--   LAW IS NOT CONFIGURATION. Statutory caps, notice periods and deadlines are
--   platform-supplied and an organisation cannot edit them — an agency may not
--   raise its own deposit cap. Fee types ARE organisation-editable, because an
--   agency genuinely sets its own agency and agreement fees, so those support
--   a per-organisation override of the platform default.
-- =============================================================================

-- ----------------------------------------------------------------- places

create table public.jurisdictions (
  code               text primary key check (code ~ '^[A-Z]{2}-[A-Z]{2,3}$'),
  country            public.country_code not null,
  label              text not null,
  currency           public.currency_code not null,
  date_format        text not null,
  default_rent_cycle public.rent_cycle not null,
  active             boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

comment on table public.jurisdictions is
  'A place we operate in. Stable facts only. The frontend types this as a '
  'closed union (JurisdictionCode); here it is a row precisely so a new '
  'jurisdiction is a data change, not a deployment.';

create trigger jurisdictions_set_updated_at
  before update on public.jurisdictions
  for each row execute function app_private.set_updated_at();

-- ----------------------------------------------------------------- law, versioned

create table public.jurisdiction_rules (
  id                            uuid primary key default extensions.gen_random_uuid(),
  jurisdiction_code             text not null references public.jurisdictions (code) on delete restrict,

  effective_from                date not null,
  effective_to                  date,

  notice_period_days            integer not null check (notice_period_days >= 0),
  deposit_cap_months            numeric(6,2) check (deposit_cap_months >= 0),
  advance_rent_cap_months       numeric(6,2) check (advance_rent_cap_months >= 0),
  application_fee_cap_amount    public.money_amount check (application_fee_cap_amount >= 0),
  application_fee_cap_currency  public.currency_code,

  screening_enabled             boolean not null default false,
  identity_verification_enabled boolean not null default false,
  tenancy_registration_enabled  boolean not null default false,
  agent_licensing_enabled       boolean not null default false,

  retention_years               integer not null default 5 check (retention_years between 1 and 50),

  source_note                   text,
  created_at                    timestamptz not null default now(),
  updated_at                    timestamptz not null default now(),

  constraint jurisdiction_rules_period
    check (effective_to is null or effective_to > effective_from),
  constraint jurisdiction_rules_fee_cap_paired
    check (num_nulls(application_fee_cap_amount, application_fee_cap_currency) <> 1),

  -- Two versions of the same jurisdiction's law may never overlap in time.
  -- This is what makes the as-of lookup provably single-valued.
  constraint jurisdiction_rules_no_overlap
    exclude using gist (
      jurisdiction_code with =,
      daterange(effective_from, effective_to, '[)') with &&
    )
);

comment on table public.jurisdiction_rules is
  'The law in one place over one period. Never edited in place once records '
  'have been produced under it — supersede it with a new row instead, so the '
  'old version survives for the records that pinned it.';
comment on column public.jurisdiction_rules.effective_to is
  'Exclusive upper bound. Null means "still in force".';
comment on column public.jurisdiction_rules.source_note is
  'Where this rule came from — statute, regulation or circular. An auditor '
  'asking why a deposit was capped at two months gets an answer.';

create index jurisdiction_rules_lookup_idx
  on public.jurisdiction_rules (jurisdiction_code, effective_from desc);

create trigger jurisdiction_rules_set_updated_at
  before update on public.jurisdiction_rules
  for each row execute function app_private.set_updated_at();

create table public.jurisdiction_statutory_deadlines (
  id                   uuid primary key default extensions.gen_random_uuid(),
  jurisdiction_rule_id uuid not null references public.jurisdiction_rules (id) on delete cascade,
  key                  text not null check (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  label                text not null,
  days                 integer not null check (days >= 0),
  anchor               public.deadline_anchor not null,
  constraint jurisdiction_statutory_deadlines_key_unique unique (jurisdiction_rule_id, key)
);

comment on table public.jurisdiction_statutory_deadlines is
  'Deadlines that run from an event: stamp duty 40 days from signing, deposit '
  'return 30 days from move-out. Drives the compliance checklist countdowns.';

create table public.jurisdiction_esignable_documents (
  jurisdiction_rule_id uuid not null references public.jurisdiction_rules (id) on delete cascade,
  document_type        public.document_type_key not null,
  primary key (jurisdiction_rule_id, document_type)
);

comment on table public.jurisdiction_esignable_documents is
  'Document types e-signature is permitted for in this jurisdiction and '
  'period. Absence means WET INK ONLY: the product must offer printing and a '
  'scan upload, never an e-signature button.';

-- ----------------------------------------------------------------- fee types

create table public.fee_types (
  id                uuid primary key default extensions.gen_random_uuid(),
  -- Null organisation_id is the platform default for this jurisdiction.
  -- A non-null one is that organisation's override of the same key.
  organisation_id   uuid references public.organisations (id) on delete cascade,
  jurisdiction_code text not null references public.jurisdictions (code) on delete restrict,

  key               text not null check (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  label             text not null,
  help_key          text,

  basis             public.fee_basis not null,
  value             numeric(14,4) not null check (value >= 0),
  refundable        boolean not null default false,
  payable_by        public.fee_payer not null default 'tenant',

  cap_basis         public.fee_basis,
  cap_value         numeric(14,4) check (cap_value >= 0),

  effective_from    date not null,
  effective_to      date,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint fee_types_period check (effective_to is null or effective_to > effective_from),
  constraint fee_types_cap_paired check (num_nulls(cap_basis, cap_value) <> 1),

  -- organisation_id is coalesced to a sentinel because an exclusion constraint
  -- compares with =, and NULL = NULL is not true. Written as a bare column,
  -- two overlapping platform defaults for the same key would both be accepted
  -- and fee_types_at would silently return whichever the planner reached
  -- first.
  constraint fee_types_no_overlap
    exclude using gist (
      jurisdiction_code with =,
      key with =,
      (coalesce(organisation_id, '00000000-0000-0000-0000-000000000000'::uuid)) with =,
      daterange(effective_from, effective_to, '[)') with &&
    )
);

comment on table public.fee_types is
  'The fee stack, per jurisdiction, effective-dated. A charge produced from '
  'one of these pins fee_types.id — the exact version — so that editing a fee '
  'rule can never retroactively re-describe a charge already raised.';
comment on column public.fee_types.refundable is
  'Refundable fees (caution deposit, security deposit) are held, not earned. '
  'The ledger must keep them distinguishable from income at all times.';

create index fee_types_lookup_idx
  on public.fee_types (jurisdiction_code, organisation_id, effective_from desc);
create index fee_types_org_idx
  on public.fee_types (organisation_id) where organisation_id is not null;

create trigger fee_types_set_updated_at
  before update on public.fee_types
  for each row execute function app_private.set_updated_at();

-- An organisation may only override a fee in a jurisdiction it has actually
-- enabled. Without this, an override could be created for a jurisdiction the
-- organisation does not operate in, and would then silently take effect if
-- that jurisdiction were enabled later.
create or replace function app_private.assert_fee_jurisdiction_enabled()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.organisation_id is null then
    return new;  -- platform default, applies wherever the jurisdiction does
  end if;

  if not exists (
    select 1
    from public.organisation_jurisdictions oj
    where oj.organisation_id = new.organisation_id
      and oj.jurisdiction_code = new.jurisdiction_code
  ) then
    raise exception
      'Organisation % has not enabled jurisdiction %, so it cannot define fees there.',
      new.organisation_id, new.jurisdiction_code
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create constraint trigger fee_types_jurisdiction_enabled_check
  after insert or update of organisation_id, jurisdiction_code on public.fee_types
  deferrable initially immediate
  for each row execute function app_private.assert_fee_jurisdiction_enabled();

create trigger fee_types_audit_insert
  after insert on public.fee_types
  for each row when (new.organisation_id is not null)
  execute function app_private.audit_row('{}', 'FeeType');

create trigger fee_types_audit_update
  after update on public.fee_types
  for each row when (new.organisation_id is not null or old.organisation_id is not null)
  execute function app_private.audit_row('{}', 'FeeType');

create trigger fee_types_audit_delete
  after delete on public.fee_types
  for each row when (old.organisation_id is not null)
  execute function app_private.audit_row('{}', 'FeeType');

-- ----------------------------------------------------------------- enabled jurisdictions

create table public.organisation_jurisdictions (
  organisation_id   uuid not null references public.organisations (id) on delete cascade,
  jurisdiction_code text not null references public.jurisdictions (code) on delete restrict,
  enabled_at        timestamptz not null default now(),
  primary key (organisation_id, jurisdiction_code)
);

comment on table public.organisation_jurisdictions is
  'Onboarding asks which jurisdictions an organisation operates in and enables '
  'only those. A Lagos agency never sees FCRA screens; a Texas manager never '
  'sees stamp duty. This table is what makes that true.';

create index organisation_jurisdictions_code_idx
  on public.organisation_jurisdictions (jurisdiction_code);

-- ----------------------------------------------------------------- exchange rates

create table public.fx_rates (
  base_currency  public.currency_code not null,
  quote_currency public.currency_code not null,
  as_of_date     date not null,
  rate           public.fx_rate not null,
  source         text not null,
  captured_at    timestamptz not null default now(),
  primary key (base_currency, quote_currency, as_of_date),
  constraint fx_rates_distinct_currencies check (base_currency <> quote_currency)
);

comment on table public.fx_rates is
  'Dated exchange rates. The frontend Money type carries fxRate and fxDate '
  'with no stated origin; this is the origin. An owner statement must be '
  'reproducible years later, which means the rate it used is stored, never '
  'recomputed from a live feed.';
comment on column public.fx_rates.source is
  'Which feed produced this. Two sources disagreeing on the same day is a '
  'reconciliation question, not a rounding question.';

create index fx_rates_recent_idx on public.fx_rates (base_currency, quote_currency, as_of_date desc);

-- ----------------------------------------------------------------- help text

create table public.help_terms (
  key         text primary key check (key ~ '^[a-z][a-z0-9_]{1,60}$'),
  term        text not null,
  explanation text not null check (length(explanation) between 10 and 600),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.help_terms is
  'Two-sentence plain explanations behind the "What is this?" icons beside '
  'financial and legal terms. Stored as data so they can be corrected without '
  'a deployment.';

create trigger help_terms_set_updated_at
  before update on public.help_terms
  for each row execute function app_private.set_updated_at();

-- ----------------------------------------------------------------- as-of lookups

create or replace function public.jurisdiction_rule_at(
  p_jurisdiction_code text,
  p_on_date           date default current_date
)
returns public.jurisdiction_rules
language sql
stable
security invoker
set search_path = ''
as $$
  select r.*
  from public.jurisdiction_rules r
  where r.jurisdiction_code = p_jurisdiction_code
    and daterange(r.effective_from, r.effective_to, '[)') @> p_on_date
  limit 1;
$$;

comment on function public.jurisdiction_rule_at(text, date) is
  'The law in force in one place on one date. Single-valued by construction: '
  'the exclusion constraint on jurisdiction_rules forbids overlap.';

create or replace function public.fee_types_at(
  p_jurisdiction_code text,
  p_organisation_id   uuid,
  p_on_date           date default current_date
)
returns setof public.fee_types
language sql
stable
security invoker
set search_path = ''
as $$
  -- One row per fee key: the organisation's own override if it has one on
  -- this date, otherwise the platform default.
  select distinct on (f.key) f.*
  from public.fee_types f
  where f.jurisdiction_code = p_jurisdiction_code
    and (f.organisation_id = p_organisation_id or f.organisation_id is null)
    and daterange(f.effective_from, f.effective_to, '[)') @> p_on_date
  order by f.key, (f.organisation_id is not null) desc;
$$;

comment on function public.fee_types_at(text, uuid, date) is
  'The fee stack an organisation should apply in a jurisdiction on a date. '
  'Organisation overrides win over platform defaults, key by key. This is the '
  'ONLY correct way to read fee types — a plain select will return both the '
  'default and the override and double-charge.';

create or replace function public.fx_rate_on(
  p_base     public.currency_code,
  p_quote    public.currency_code,
  p_on_date  date default current_date
)
returns public.fx_rates
language sql
stable
security invoker
set search_path = ''
as $$
  -- Most recent rate on or before the date. Rates are not published daily and
  -- a weekend must not produce a null.
  select r.*
  from public.fx_rates r
  where r.base_currency = p_base
    and r.quote_currency = p_quote
    and r.as_of_date <= p_on_date
  order by r.as_of_date desc
  limit 1;
$$;

-- ----------------------------------------------------------------- grants

grant select on
  public.jurisdictions,
  public.jurisdiction_rules,
  public.jurisdiction_statutory_deadlines,
  public.jurisdiction_esignable_documents,
  public.fee_types,
  public.organisation_jurisdictions,
  public.fx_rates,
  public.help_terms
  to authenticated;

grant select, insert, update, delete on
  public.jurisdictions,
  public.jurisdiction_rules,
  public.jurisdiction_statutory_deadlines,
  public.jurisdiction_esignable_documents,
  public.fee_types,
  public.organisation_jurisdictions,
  public.fx_rates,
  public.help_terms
  to service_role;

grant execute on function
  public.jurisdiction_rule_at(text, date),
  public.fee_types_at(text, uuid, date),
  public.fx_rate_on(public.currency_code, public.currency_code, date)
  to authenticated, service_role;
