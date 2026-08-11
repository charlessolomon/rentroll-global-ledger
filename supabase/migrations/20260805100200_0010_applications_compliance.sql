-- =============================================================================
-- Rentroll — 0010 applications, verification, screening and compliance
--
-- THREE GOVERNMENT TOUCHPOINTS, THREE SEPARATE SYSTEMS. They are about
-- different subjects and must not be collapsed into one "verification" table:
--
--   identity_verifications   about the PERSON,        during application (NIN)
--   tenancy_registrations    about the AGREEMENT,     after signing  (in 0009)
--   organisation_licences    about OUR CUSTOMER,      at onboarding  (in 0002)
--
-- THE NIN IS NEVER STORED. Not in a column, not in a payload, not in the audit
-- trail. There is deliberately no place to put it: only the outcome, which
-- fields matched, the provider, its reference, and the consent record.
-- =============================================================================

create type public.application_status as enum (
  'incomplete', 'submitted', 'in_review', 'approved', 'declined', 'info_requested', 'withdrawn'
);

create type public.application_fee_status as enum ('not_required', 'unpaid', 'paid', 'waived');

create type public.verification_outcome as enum ('pending', 'verified', 'not_verified', 'error');

create type public.adverse_action_reason as enum (
  'denial', 'cosigner_required', 'increased_deposit', 'less_favourable_terms'
);

create type public.adverse_action_stage as enum ('pre_adverse', 'final');

-- ----------------------------------------------------------------- applications

create table public.applications (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  property_id     uuid not null references public.properties (id) on delete restrict,
  unit_id         uuid references public.units (id) on delete set null,
  party_id        uuid not null references public.parties (id) on delete restrict,

  status          public.application_status not null default 'incomplete',
  fee_status      public.application_fee_status not null default 'not_required',
  fee_amount      public.money_amount check (fee_amount >= 0),
  fee_currency    public.currency_code,

  -- The public form saves progress and works on a bad connection, so partial
  -- answers must survive between visits.
  answers         jsonb not null default '{}'::jsonb,
  current_step    text,

  submitted_on    timestamptz,
  decided_on      timestamptz,
  decided_by      uuid references public.users (id) on delete set null,
  decision_note   text,

  -- The screening criteria VERSION applied to this decision. Required by law
  -- in US jurisdictions and simply good practice everywhere: it proves the
  -- same written standard was applied to every applicant.
  screening_criteria_id uuid,

  last_reminder_at timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint applications_fee_paired check (num_nulls(fee_amount, fee_currency) <> 1),
  constraint applications_decided_shape
    check (status not in ('approved', 'declined') or decided_on is not null)
);

comment on table public.applications is
  'A person''s application for a unit. The applicant is a PARTY, not a second '
  'user record: approving this advances party.stage and flows into the new '
  'tenancy wizard with details prefilled.';
comment on column public.applications.answers is
  'Form answers as submitted. Regulated identifiers are NOT permitted here — '
  'the NIN in particular is passed to the verification adapter and discarded, '
  'never persisted.';

create index applications_property_idx on public.applications (property_id, status);
create index applications_party_idx on public.applications (party_id);
create index applications_org_status_idx on public.applications (organisation_id, status);
-- Powers the abandoned-application reminders at 24 and 72 hours.
create index applications_incomplete_idx on public.applications (updated_at)
  where status = 'incomplete';

create trigger applications_set_updated_at
  before update on public.applications
  for each row execute function app_private.set_updated_at();

create trigger applications_audit
  after insert or update or delete on public.applications
  for each row execute function app_private.audit_row('{answers}', 'Application');

comment on trigger applications_audit on public.applications is
  'The answers blob is REDACTED from the audit trail. It carries income, '
  'employment and household detail; the trail needs to record that a decision '
  'was made and by whom, not to duplicate the applicant''s private life on '
  'every keystroke.';

-- ----------------------------------------------------------------- identity

create table public.identity_verifications (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  party_id        uuid not null references public.parties (id) on delete cascade,
  application_id  uuid references public.applications (id) on delete set null,

  -- 'NIMC' today. An adapter interface, so a second provider is a row.
  provider        text not null,
  provider_reference text,
  outcome         public.verification_outcome not null default 'pending',

  -- WHICH FIELDS MATCHED, never the values. 'name', 'date_of_birth', 'phone'.
  matched_fields  text[] not null default '{}',

  -- The consent record. Who consented, when, and to what text.
  consent_given   boolean not null default false,
  consent_at      timestamptz,
  consent_text_version text,

  checked_at      timestamptz,
  created_at      timestamptz not null default now(),

  constraint identity_verifications_consent_shape
    check (not consent_given or (consent_at is not null and consent_text_version is not null)),
  -- A check may only be recorded against a consent that was actually given.
  constraint identity_verifications_requires_consent
    check (outcome = 'pending' or consent_given)
);

comment on table public.identity_verifications is
  'NIMC / NIN identity verification, about the PERSON, during application. '
  'THERE IS NO COLUMN FOR THE NIN AND THERE MUST NEVER BE ONE. Nor for an ID '
  'photograph. The number is sent to the provider and discarded; this row '
  'records only the outcome, which fields matched, the provider reference and '
  'the consent.';
comment on column public.identity_verifications.matched_fields is
  'Field NAMES only. Storing the matched values would recreate the identity '
  'record this design exists to avoid holding.';

create index identity_verifications_party_idx on public.identity_verifications (party_id);
create index identity_verifications_application_idx
  on public.identity_verifications (application_id) where application_id is not null;

create trigger identity_verifications_audit
  after insert or update or delete on public.identity_verifications
  for each row execute function app_private.audit_row('{}', 'IdentityVerification');

-- ----------------------------------------------------------------- screening

create table public.screening_criteria (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  property_id     uuid references public.properties (id) on delete cascade,

  version         integer not null check (version >= 1),
  -- The written standard. Applied consistently to every applicant.
  body            text not null check (length(btrim(body)) >= 10),
  income_multiple numeric(6,2) check (income_multiple > 0),
  minimum_credit_score integer check (minimum_credit_score between 0 and 1000),

  effective_from  date not null,
  effective_to    date,
  published_by    uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),

  constraint screening_criteria_period check (effective_to is null or effective_to > effective_from),
  constraint screening_criteria_version_unique
    unique (organisation_id, property_id, version)
);

comment on table public.screening_criteria is
  'Written, versioned screening standards, US jurisdictions only. A published '
  'version is IMMUTABLE — publishing a change means a new version — because '
  'every decision records the version it was judged against, and a criteria '
  'row edited after the fact would make that record a lie.';

create index screening_criteria_lookup_idx
  on public.screening_criteria (organisation_id, property_id, effective_from desc);

alter table public.applications
  add constraint applications_screening_criteria_fk
  foreign key (screening_criteria_id) references public.screening_criteria (id) on delete restrict;

-- Published criteria are append-only in substance: the standard itself cannot
-- be rewritten, only superseded.
create or replace function app_private.reject_criteria_rewrite()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.body <> old.body
     or new.income_multiple is distinct from old.income_multiple
     or new.minimum_credit_score is distinct from old.minimum_credit_score
     or new.effective_from <> old.effective_from then
    raise exception
      'Screening criteria version % is published and cannot be altered. '
      'Publish a new version instead — decisions reference this one.', old.version
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger screening_criteria_immutable
  before update on public.screening_criteria
  for each row execute function app_private.reject_criteria_rewrite();

-- ----------------------------------------------------------------- adverse action

create table public.adverse_actions (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  application_id  uuid not null references public.applications (id) on delete cascade,

  reason          public.adverse_action_reason not null,
  stage           public.adverse_action_stage not null,

  -- Required in the notice when a consumer report was relied on.
  consumer_report_used boolean not null default false,
  reporting_agency_name    text,
  reporting_agency_contact text,

  screening_criteria_id uuid references public.screening_criteria (id) on delete restrict,
  evidence_note   text,

  -- Delivery is part of the legal record, not a nicety.
  delivered_via   text,
  delivered_on    timestamptz,
  notice_storage_path text,

  created_by      uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),

  -- The two-step workflow exists precisely because a report was used. If one
  -- was, the notice must name the agency and say it did not make the decision.
  constraint adverse_actions_agency_required check (
    not consumer_report_used
    or (reporting_agency_name is not null and reporting_agency_contact is not null)
  )
);

comment on table public.adverse_actions is
  'US jurisdictions. Triggered by ANY less favourable outcome — denial, a '
  'co-signer requirement, an increased deposit, or terms worse than '
  'advertised — not by denial alone. Where a consumer report was used the '
  'workflow is two-step: a pre-adverse notice with a copy of the report and a '
  'waiting period, then a final notice.';
comment on column public.adverse_actions.evidence_note is
  'What was relied on. ARREST RECORDS ARE NEVER A DECISION INPUT and must not '
  'appear here.';

create index adverse_actions_application_idx on public.adverse_actions (application_id, stage);

create trigger adverse_actions_audit
  after insert or update or delete on public.adverse_actions
  for each row execute function app_private.audit_row('{}', 'AdverseAction');

-- ----------------------------------------------------------------- documents

create table public.document_templates (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid references public.organisations (id) on delete cascade,
  jurisdiction_code text references public.jurisdictions (code) on delete restrict,

  document_type   public.document_type_key not null,
  name            text not null,
  body            text not null,
  variables       text[] not null default '{}',

  version         integer not null default 1,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.document_templates is
  'Template library. Whether a document may be E-SIGNED is NOT a property of '
  'the template — it is a property of the jurisdiction and the document type, '
  'read from jurisdiction_esignable_documents. A template cannot grant itself '
  'e-signability, which is what stops a Lagos tenancy agreement acquiring an '
  'e-signature button because someone ticked a box.';

create index document_templates_org_idx on public.document_templates (organisation_id)
  where organisation_id is not null;

create trigger document_templates_set_updated_at
  before update on public.document_templates
  for each row execute function app_private.set_updated_at();

create table public.documents (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  template_id     uuid references public.document_templates (id) on delete set null,

  tenancy_id      uuid references public.tenancies (id) on delete cascade,
  property_id     uuid references public.properties (id) on delete cascade,
  application_id  uuid references public.applications (id) on delete cascade,
  party_id        uuid references public.parties (id) on delete set null,

  document_type   public.document_type_key not null,
  title           text not null,
  storage_path    text,
  rendered_body   text,

  -- Resolved from the jurisdiction at creation and pinned, so a document
  -- issued as wet-ink stays wet-ink even if the rule changes later.
  e_signable      boolean not null,
  signed_at       timestamptz,
  executed_copy_storage_path text,

  created_by      uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint documents_one_subject
    check (num_nonnulls(tenancy_id, property_id, application_id) >= 1)
);

comment on column public.documents.e_signable is
  'Pinned at creation from jurisdiction_esignable_documents. Where false the '
  'product offers "Print for physical signing" and an upload slot for the '
  'scanned executed copy — never an e-signature button.';

create index documents_tenancy_idx on public.documents (tenancy_id) where tenancy_id is not null;
create index documents_org_idx on public.documents (organisation_id, document_type);

create trigger documents_set_updated_at
  before update on public.documents
  for each row execute function app_private.set_updated_at();

create trigger documents_audit
  after insert or update or delete on public.documents
  for each row execute function app_private.audit_row('{rendered_body}', 'Document');

create table public.document_signatures (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  document_id     uuid not null references public.documents (id) on delete cascade,
  party_id        uuid references public.parties (id) on delete set null,
  user_id         uuid references public.users (id) on delete set null,

  signer_name     text not null,
  signer_email    extensions.citext,
  signed_at       timestamptz,
  reminder_count  integer not null default 0,
  last_reminder_at timestamptz,
  ip_address      inet,

  created_at      timestamptz not null default now()
);

comment on table public.document_signatures is
  'Who has signed and who has not, plus reminders sent. One row per required '
  'signatory so the signature status view can show both sides of an agreement.';

create index document_signatures_document_idx on public.document_signatures (document_id);

-- ----------------------------------------------------------------- compliance

create table public.compliance_tasks (
  id                uuid primary key default extensions.gen_random_uuid(),
  organisation_id   uuid not null references public.organisations (id) on delete restrict,
  jurisdiction_code text not null references public.jurisdictions (code) on delete restrict,

  tenancy_id        uuid references public.tenancies (id) on delete cascade,
  property_id       uuid references public.properties (id) on delete cascade,

  key               text not null,
  label             text not null,
  help_key          text,
  status            text not null default 'not_started'
                    check (status in ('not_started', 'in_progress', 'done', 'waived')),
  owner_user_id     uuid references public.users (id) on delete set null,
  due_date          date,
  completed_at      timestamptz,
  waived_reason     text,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint compliance_tasks_one_subject
    check (num_nonnulls(tenancy_id, property_id) >= 1),
  constraint compliance_tasks_waived_shape
    check (status <> 'waived' or waived_reason is not null)
);

comment on table public.compliance_tasks is
  'Jurisdiction-driven checklist rows. Note there is no "overdue" status: '
  'overdue is due_date < today on an incomplete task, derived at read time for '
  'the same reason charge status is. Presented to the agent as PROTECTION, not '
  'as admin.';

create index compliance_tasks_tenancy_idx on public.compliance_tasks (tenancy_id)
  where tenancy_id is not null;
create index compliance_tasks_due_idx on public.compliance_tasks (organisation_id, due_date)
  where status in ('not_started', 'in_progress');

create trigger compliance_tasks_set_updated_at
  before update on public.compliance_tasks
  for each row execute function app_private.set_updated_at();

create trigger compliance_tasks_audit
  after insert or update or delete on public.compliance_tasks
  for each row execute function app_private.audit_row('{}', 'ComplianceTask');

-- ----------------------------------------------------------------- RLS

alter table public.applications           enable row level security;
alter table public.applications           force  row level security;
alter table public.identity_verifications enable row level security;
alter table public.identity_verifications force  row level security;
alter table public.screening_criteria     enable row level security;
alter table public.screening_criteria     force  row level security;
alter table public.adverse_actions        enable row level security;
alter table public.adverse_actions        force  row level security;
alter table public.document_templates     enable row level security;
alter table public.document_templates     force  row level security;
alter table public.documents              enable row level security;
alter table public.documents              force  row level security;
alter table public.document_signatures    enable row level security;
alter table public.document_signatures    force  row level security;
alter table public.compliance_tasks       enable row level security;
alter table public.compliance_tasks       force  row level security;

create policy applications_select on public.applications
  for select to authenticated
  using (
    (select app_private.organisation_visible(applications.organisation_id))
    and (
      -- An applicant sees their own application and nothing else.
      applications.party_id = (select app_private.party_id_in(applications.organisation_id))
      or (
        (select app_private.has_permission(applications.organisation_id, 'application.view'))
        and (select app_private.can_reach_property(applications.organisation_id,
                                                    applications.property_id))
      )
    )
  );

create policy applications_write on public.applications
  for all to authenticated
  using ((select app_private.has_permission(applications.organisation_id, 'application.review')))
  with check ((select app_private.has_permission(applications.organisation_id, 'application.review')));

create policy identity_verifications_select on public.identity_verifications
  for select to authenticated
  using (
    identity_verifications.party_id
      = (select app_private.party_id_in(identity_verifications.organisation_id))
    or (select app_private.has_permission(identity_verifications.organisation_id, 'application.view'))
  );

create policy identity_verifications_write on public.identity_verifications
  for all to authenticated
  using ((select app_private.has_permission(identity_verifications.organisation_id, 'application.review')))
  with check ((select app_private.has_permission(identity_verifications.organisation_id, 'application.review')));

create policy screening_criteria_select on public.screening_criteria
  for select to authenticated
  using ((select app_private.organisation_visible(screening_criteria.organisation_id)));

create policy screening_criteria_write on public.screening_criteria
  for all to authenticated
  using ((select app_private.has_permission(screening_criteria.organisation_id, 'org.settings')))
  with check ((select app_private.has_permission(screening_criteria.organisation_id, 'org.settings')));

create policy adverse_actions_select on public.adverse_actions
  for select to authenticated
  using (exists (select 1 from public.applications a where a.id = adverse_actions.application_id));

create policy adverse_actions_write on public.adverse_actions
  for all to authenticated
  using ((select app_private.has_permission(adverse_actions.organisation_id, 'application.review')))
  with check ((select app_private.has_permission(adverse_actions.organisation_id, 'application.review')));

create policy document_templates_select on public.document_templates
  for select to authenticated
  using (
    organisation_id is null
    or (select app_private.organisation_visible(document_templates.organisation_id))
  );

create policy document_templates_write on public.document_templates
  for all to authenticated
  using (
    organisation_id is not null
    and (select app_private.has_permission(document_templates.organisation_id, 'org.settings'))
  )
  with check (
    organisation_id is not null
    and (select app_private.has_permission(document_templates.organisation_id, 'org.settings'))
  );

create policy documents_select on public.documents
  for select to authenticated
  using (
    (select app_private.organisation_visible(documents.organisation_id))
    and (select app_private.has_permission(documents.organisation_id, 'document.view'))
    and (
      documents.party_id = (select app_private.party_id_in(documents.organisation_id))
      or documents.property_id is null
      or (select app_private.can_reach_property(documents.organisation_id, documents.property_id))
    )
  );

create policy documents_write on public.documents
  for all to authenticated
  using ((select app_private.has_permission(documents.organisation_id, 'document.send')))
  with check ((select app_private.has_permission(documents.organisation_id, 'document.send')));

create policy document_signatures_select on public.document_signatures
  for select to authenticated
  using (exists (select 1 from public.documents d where d.id = document_signatures.document_id));

create policy document_signatures_write on public.document_signatures
  for all to authenticated
  using ((select app_private.has_permission(document_signatures.organisation_id, 'document.send')))
  with check ((select app_private.has_permission(document_signatures.organisation_id, 'document.send')));

create policy compliance_tasks_select on public.compliance_tasks
  for select to authenticated
  using (
    (select app_private.organisation_visible(compliance_tasks.organisation_id))
    and (
      compliance_tasks.property_id is null
      or (select app_private.can_reach_property(compliance_tasks.organisation_id,
                                                 compliance_tasks.property_id))
      or exists (select 1 from public.tenancies t where t.id = compliance_tasks.tenancy_id)
    )
  );

create policy compliance_tasks_write on public.compliance_tasks
  for all to authenticated
  using ((select app_private.has_permission(compliance_tasks.organisation_id, 'tenancy.create')))
  with check ((select app_private.has_permission(compliance_tasks.organisation_id, 'tenancy.create')));

-- ----------------------------------------------------------------- grants

grant select, insert, update, delete on
  public.applications, public.identity_verifications, public.screening_criteria,
  public.adverse_actions, public.document_templates, public.documents,
  public.document_signatures, public.compliance_tasks
  to authenticated, service_role;
