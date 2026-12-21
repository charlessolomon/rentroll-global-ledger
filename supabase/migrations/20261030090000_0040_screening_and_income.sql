create type public.screening_provider as enum ('checkr', 'rentprep', 'mock');
create type public.screening_purpose as enum ('tenant', 'employment');
create type public.screening_subject as enum ('applicant', 'vendor', 'staff');
create type public.screening_status as enum (
  'requested', 'pending', 'complete', 'cancelled', 'error'
);
create type public.screening_result as enum ('clear', 'consider', 'not_available');

create table public.screening_reports (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,

  provider        public.screening_provider not null,
  purpose         public.screening_purpose not null,
  subject_kind    public.screening_subject not null,

  application_id  uuid references public.applications (id) on delete cascade,
  party_id        uuid references public.parties (id) on delete restrict,
  vendor_id       uuid references public.vendors (id) on delete cascade,
  property_id     uuid references public.properties (id) on delete set null,

  status          public.screening_status not null default 'requested',
  result          public.screening_result,

  provider_reference text,
  report_reference   text,
  provider_url       text,

  screening_criteria_id uuid references public.screening_criteria (id) on delete restrict,

  requested_by    uuid references public.users (id) on delete set null,
  requested_at    timestamptz not null default now(),
  completed_at    timestamptz,
  last_error      text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint screening_reports_subject_shape check (
    (subject_kind = 'applicant' and application_id is not null and vendor_id is null)
    or (subject_kind = 'vendor' and vendor_id is not null and application_id is null)
    or (subject_kind = 'staff' and party_id is not null and application_id is null and vendor_id is null)
  ),
  constraint screening_reports_purpose_shape check (
    (subject_kind = 'applicant') = (purpose = 'tenant')
  ),
  constraint screening_reports_complete_shape check (
    status <> 'complete' or (result is not null and completed_at is not null)
  ),
  constraint screening_reports_provider_once unique (provider, provider_reference)
);

comment on table public.screening_reports is
  'An ORDER placed with a licensed consumer reporting agency, and its outcome. '
  'The report itself is never copied here: this service is not a consumer '
  'reporting agency and must not become a second, unregulated store of criminal '
  'and credit history. What is kept is who was screened, under which written '
  'criteria version, which agency answered, its own reference, and an overall '
  'result. ARREST RECORDS ARE NEVER STORED AND NEVER A DECISION INPUT.';
comment on column public.screening_reports.purpose is
  'The FCRA permissible purpose declared to the agency. A report pulled for '
  'employment purpose may not decide a tenancy, which is why this is a column '
  'and a constraint rather than an assumption about the caller.';
comment on column public.screening_reports.result is
  'The agency''s overall adjudication only. Never the underlying records.';

create index screening_reports_application_idx on public.screening_reports (application_id)
  where application_id is not null;
create index screening_reports_vendor_idx on public.screening_reports (vendor_id)
  where vendor_id is not null;
create index screening_reports_org_idx on public.screening_reports (organisation_id, status);

create trigger screening_reports_set_updated_at
  before update on public.screening_reports
  for each row execute function app_private.set_updated_at();

create trigger screening_reports_audit
  after insert or update or delete on public.screening_reports
  for each row execute function app_private.audit_row('{}', 'ScreeningReport');

alter table public.screening_reports enable row level security;
alter table public.screening_reports force row level security;

create policy screening_reports_select on public.screening_reports
  for select to authenticated
  using (
    (select app_private.organisation_visible(screening_reports.organisation_id))
    and (select app_private.is_internal(screening_reports.organisation_id))
    and (select app_private.has_permission(screening_reports.organisation_id, 'application.review'))
    and (
      screening_reports.property_id is null
      or (select app_private.can_reach_property(screening_reports.organisation_id,
                                                screening_reports.property_id))
    )
  );

grant select on public.screening_reports to authenticated;

create table public.income_verifications (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  application_id  uuid not null references public.applications (id) on delete cascade,
  party_id        uuid not null references public.parties (id) on delete restrict,

  provider        text not null check (provider in ('plaid', 'mock')),
  provider_reference text,

  status          text not null default 'pending'
    check (status in ('pending', 'verified', 'unavailable', 'error')),

  verified_amount   public.money_amount check (verified_amount >= 0),
  verified_currency public.currency_code,
  cadence           text check (cadence in ('monthly', 'annual')),
  employer_name     text,
  provider_confidence text,

  consent_given   boolean not null default false,
  consent_at      timestamptz,
  checked_at      timestamptz,
  last_error      text,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint income_verifications_amount_paired
    check (num_nulls(verified_amount, verified_currency) <> 1),
  constraint income_verifications_verified_shape check (
    status <> 'verified' or (verified_amount is not null and checked_at is not null)
  )
);

comment on table public.income_verifications is
  'Income and employment confirmed from the applicant''s own bank data, with '
  'their consent. THE ACCESS TOKEN, ACCOUNT NUMBERS AND TRANSACTION STREAM ARE '
  'NEVER STORED: the token is exchanged, used once and discarded, and what '
  'survives is the figure, the employer, the provider and its reference. US '
  'jurisdictions only — Plaid does not operate in Nigeria, so a Lagos '
  'application never reaches this table.';

create index income_verifications_application_idx
  on public.income_verifications (application_id);

create trigger income_verifications_set_updated_at
  before update on public.income_verifications
  for each row execute function app_private.set_updated_at();

create trigger income_verifications_audit
  after insert or update or delete on public.income_verifications
  for each row execute function app_private.audit_row('{}', 'IncomeVerification');

alter table public.income_verifications enable row level security;
alter table public.income_verifications force row level security;

create policy income_verifications_select on public.income_verifications
  for select to authenticated
  using (
    (select app_private.organisation_visible(income_verifications.organisation_id))
    and (
      income_verifications.party_id
        = (select app_private.party_id_in(income_verifications.organisation_id))
      or (select app_private.has_permission(income_verifications.organisation_id,
                                            'application.review'))
    )
  );

grant select on public.income_verifications to authenticated;
