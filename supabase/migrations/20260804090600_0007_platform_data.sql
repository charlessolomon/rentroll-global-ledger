-- =============================================================================
-- Rentroll — 0007 platform data
--
-- Reference data the product cannot start without: the role presets, the law
-- in each jurisdiction, the default fee stacks and the help text.
--
-- This is a MIGRATION, not seed.sql. `supabase db push` does not run seed
-- files, so anything a production environment genuinely requires has to live
-- here. Demo organisations and people live in seed.sql and never ship.
--
-- Every statement is idempotent, so re-running against an environment that
-- already has this data converges rather than failing.
-- =============================================================================

-- ----------------------------------------------------------------- role presets

insert into public.roles (organisation_id, key, label, description, user_class) values
  (null, 'admin',     'Admin',            'Everything, including organisation settings and invites.', 'INTERNAL'),
  (null, 'manager',   'Manager',          'All operations within scope. No organisation settings, no invites.', 'INTERNAL'),
  (null, 'agent',     'Agent',            'Properties and tenancies in scope. Records payments. Cannot void or send statements.', 'INTERNAL'),
  (null, 'finance',   'Finance',          'All money organisation-wide. Read-only properties. Voids payments, sends statements.', 'INTERNAL'),
  (null, 'field',     'Field / Caretaker','Assigned work orders and inspections only. No money at all.', 'INTERNAL'),
  (null, 'owner',     'Owner',            'Sees only what Ownership links to them.', 'EXTERNAL'),
  (null, 'tenant',    'Tenant',           'Sees only their own tenancy.', 'EXTERNAL'),
  (null, 'applicant', 'Applicant',        'Sees only their own application.', 'EXTERNAL'),
  (null, 'vendor',    'Vendor',           'Sees only work orders assigned to them.', 'EXTERNAL')
on conflict (key) where organisation_id is null
do update set label = excluded.label,
              description = excluded.description,
              user_class = excluded.user_class;

-- Permissions are rebuilt wholesale for system presets so that removing a
-- permission from a preset actually removes it, rather than leaving a stale
-- grant behind. Organisation-owned roles are untouched.
delete from public.role_permissions rp
using public.roles r
where r.id = rp.role_id and r.organisation_id is null;

-- The VALUES list below is inferred as text; app_permission is an enum, and
-- Postgres will not coerce between them implicitly on INSERT. Casting here
-- rather than annotating sixty-odd literals keeps the table readable.
insert into public.role_permissions (role_id, permission)
select r.id, p.permission::public.app_permission
from public.roles r
join (values
  -- admin: everything
  ('admin', 'property.view'), ('admin', 'property.create'), ('admin', 'property.edit'),
  ('admin', 'unit.edit'), ('admin', 'tenancy.view'), ('admin', 'tenancy.create'),
  ('admin', 'tenancy.approve'), ('admin', 'payment.view'), ('admin', 'payment.record'),
  ('admin', 'payment.void'), ('admin', 'statement.view'), ('admin', 'statement.send'),
  ('admin', 'application.view'), ('admin', 'application.review'), ('admin', 'workorder.view'),
  ('admin', 'workorder.close'), ('admin', 'inspection.record'), ('admin', 'document.view'),
  ('admin', 'document.send'), ('admin', 'user.invite'), ('admin', 'fee_rules.edit'),
  ('admin', 'org.settings'), ('admin', 'ai.use'), ('admin', 'audit.view'),

  -- manager: all operations within scope, no org settings, no invites
  ('manager', 'property.view'), ('manager', 'property.create'), ('manager', 'property.edit'),
  ('manager', 'unit.edit'), ('manager', 'tenancy.view'), ('manager', 'tenancy.create'),
  ('manager', 'tenancy.approve'), ('manager', 'payment.view'), ('manager', 'payment.record'),
  ('manager', 'payment.void'), ('manager', 'statement.view'), ('manager', 'statement.send'),
  ('manager', 'application.view'), ('manager', 'application.review'), ('manager', 'workorder.view'),
  ('manager', 'workorder.close'), ('manager', 'inspection.record'), ('manager', 'document.view'),
  ('manager', 'document.send'), ('manager', 'ai.use'),

  -- agent: records payments but CANNOT void one or send a statement
  ('agent', 'property.view'), ('agent', 'property.edit'), ('agent', 'unit.edit'),
  ('agent', 'tenancy.view'), ('agent', 'tenancy.create'), ('agent', 'payment.view'),
  ('agent', 'payment.record'), ('agent', 'application.view'), ('agent', 'application.review'),
  ('agent', 'workorder.view'), ('agent', 'document.view'), ('agent', 'ai.use'),

  -- finance: all money org-wide, read-only properties, voids and sends
  ('finance', 'property.view'), ('finance', 'tenancy.view'), ('finance', 'payment.view'),
  ('finance', 'payment.record'), ('finance', 'payment.void'), ('finance', 'statement.view'),
  ('finance', 'statement.send'), ('finance', 'document.view'), ('finance', 'document.send'),
  ('finance', 'ai.use'), ('finance', 'audit.view'),

  -- field: no money at all
  ('field', 'workorder.view'), ('field', 'workorder.close'), ('field', 'inspection.record'),

  -- external classes: access comes from relationships, enforced by RLS
  ('owner', 'property.view'), ('owner', 'tenancy.view'), ('owner', 'statement.view'),
  ('owner', 'document.view'),
  ('tenant', 'payment.view'), ('tenant', 'document.view'), ('tenant', 'workorder.view'),
  -- Their own agreement: the portal shows the term end date and the LASRERA
  -- registration status, and the tenant carries the legal duty to register.
  ('tenant', 'tenancy.view'),
  ('applicant', 'application.view'),
  ('vendor', 'workorder.view'), ('vendor', 'workorder.close')
) as p(role_key, permission) on p.role_key = r.key
where r.organisation_id is null;

-- ----------------------------------------------------------------- places

insert into public.jurisdictions (code, country, label, currency, date_format, default_rent_cycle) values
  ('NG-LA',  'NG', 'Lagos State, Nigeria',                'NGN', 'dd/MM/yyyy', 'annual'),
  ('NG-FCT', 'NG', 'Federal Capital Territory, Nigeria',  'NGN', 'dd/MM/yyyy', 'annual'),
  ('US-TX',  'US', 'Texas, USA',                          'USD', 'MM/dd/yyyy', 'monthly'),
  ('US-FL',  'US', 'Florida, USA',                        'USD', 'MM/dd/yyyy', 'monthly'),
  ('US-CA',  'US', 'California, USA',                     'USD', 'MM/dd/yyyy', 'monthly')
on conflict (code) do update set
  country = excluded.country,
  label = excluded.label,
  currency = excluded.currency,
  date_format = excluded.date_format,
  default_rent_cycle = excluded.default_rent_cycle;

-- ----------------------------------------------------------------- law

-- Deterministic ids so that re-running this migration updates the same rule
-- version rather than creating a competing one that would trip the
-- no-overlap exclusion constraint.
insert into public.jurisdiction_rules (
  id, jurisdiction_code, effective_from, effective_to, notice_period_days,
  deposit_cap_months, advance_rent_cap_months,
  application_fee_cap_amount, application_fee_cap_currency,
  screening_enabled, identity_verification_enabled,
  tenancy_registration_enabled, agent_licensing_enabled,
  retention_years, source_note
) values
  ('a1000000-0000-4000-8000-000000000001', 'NG-LA',  '2024-01-01', null, 180,
    null, 12, null, null,
    false, true, true, true, 6,
    'Lagos State Tenancy Law 2011; LASRERA Law 2021.'),

  ('a1000000-0000-4000-8000-000000000002', 'NG-FCT', '2024-01-01', null, 180,
    null, 24, null, null,
    false, true, false, true, 6,
    'Recovery of Premises Act (FCT).'),

  ('a1000000-0000-4000-8000-000000000003', 'US-TX',  '2024-01-01', null, 30,
    2, 1, null, null,
    true, false, false, false, 5,
    'Texas Property Code ch. 92; FCRA 15 U.S.C. 1681.'),

  ('a1000000-0000-4000-8000-000000000004', 'US-FL',  '2024-01-01', null, 30,
    2, 1, null, null,
    true, false, false, false, 5,
    'Florida Statutes ch. 83 part II; FCRA 15 U.S.C. 1681.'),

  ('a1000000-0000-4000-8000-000000000005', 'US-CA',  '2024-07-01', null, 60,
    1, 1, 62.02, 'USD',
    true, false, false, false, 5,
    'California Civil Code 1950.5 as amended by AB 12 (deposit cap one month from 1 July 2024); screening fee cap per Civ. Code 1950.6, indexed.')
on conflict (id) do update set
  effective_from = excluded.effective_from,
  effective_to = excluded.effective_to,
  notice_period_days = excluded.notice_period_days,
  deposit_cap_months = excluded.deposit_cap_months,
  advance_rent_cap_months = excluded.advance_rent_cap_months,
  application_fee_cap_amount = excluded.application_fee_cap_amount,
  application_fee_cap_currency = excluded.application_fee_cap_currency,
  screening_enabled = excluded.screening_enabled,
  identity_verification_enabled = excluded.identity_verification_enabled,
  tenancy_registration_enabled = excluded.tenancy_registration_enabled,
  agent_licensing_enabled = excluded.agent_licensing_enabled,
  retention_years = excluded.retention_years,
  source_note = excluded.source_note;

-- ----------------------------------------------------------------- deadlines

delete from public.jurisdiction_statutory_deadlines
where jurisdiction_rule_id in (
  'a1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000002',
  'a1000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000004',
  'a1000000-0000-4000-8000-000000000005'
);

insert into public.jurisdiction_statutory_deadlines (jurisdiction_rule_id, key, label, days, anchor) values
  ('a1000000-0000-4000-8000-000000000001', 'stamp_duty',           'Stamp duty payable',                  40, 'signing'),
  ('a1000000-0000-4000-8000-000000000001', 'lasrera_registration', 'LASRERA registration submitted',      30, 'signing'),
  ('a1000000-0000-4000-8000-000000000002', 'stamp_duty',           'Stamp duty payable',                  40, 'signing'),
  ('a1000000-0000-4000-8000-000000000003', 'deposit_return',       'Deposit returned with itemisation',   30, 'move_out'),
  ('a1000000-0000-4000-8000-000000000004', 'deposit_return',       'Deposit returned with itemisation',   15, 'move_out'),
  ('a1000000-0000-4000-8000-000000000005', 'deposit_return',       'Deposit returned with itemisation',   21, 'move_out'),
  ('a1000000-0000-4000-8000-000000000005', 'rent_registry',        'Local rent registry filing',          30, 'signing');

-- ----------------------------------------------------------------- e-signature

delete from public.jurisdiction_esignable_documents
where jurisdiction_rule_id in (
  'a1000000-0000-4000-8000-000000000001', 'a1000000-0000-4000-8000-000000000002',
  'a1000000-0000-4000-8000-000000000003', 'a1000000-0000-4000-8000-000000000004',
  'a1000000-0000-4000-8000-000000000005'
);

-- Nigeria: the tenancy agreement itself is WET INK ONLY. Its absence from this
-- list is what makes the product offer "Print for physical signing" plus a
-- scan upload instead of an e-signature button.
insert into public.jurisdiction_esignable_documents (jurisdiction_rule_id, document_type)
select rule_id, doc::public.document_type_key
from (values
  ('a1000000-0000-4000-8000-000000000001'::uuid, array['receipt','owner_statement','application_form','notice']),
  ('a1000000-0000-4000-8000-000000000002'::uuid, array['receipt','owner_statement','application_form','notice']),
  ('a1000000-0000-4000-8000-000000000003'::uuid, array['lease','receipt','owner_statement','application_form','notice']),
  ('a1000000-0000-4000-8000-000000000004'::uuid, array['lease','receipt','owner_statement','application_form','notice']),
  ('a1000000-0000-4000-8000-000000000005'::uuid, array['lease','receipt','owner_statement','application_form','notice'])
) as v(rule_id, docs), unnest(v.docs) as doc;

-- ----------------------------------------------------------------- fee stacks

insert into public.fee_types (
  id, organisation_id, jurisdiction_code, key, label, help_key,
  basis, value, refundable, payable_by, cap_basis, cap_value, effective_from
) values
  ('b1000000-0000-4000-8000-000000000001', null, 'NG-LA',  'agency_fee',       'Agency fee',            'agency_fee',       'percent_of_rent',  10, false, 'tenant', 'percent_of_rent', 10, '2024-01-01'),
  ('b1000000-0000-4000-8000-000000000002', null, 'NG-LA',  'legal_fee',        'Legal / agreement fee', 'legal_fee',        'percent_of_rent',  10, false, 'tenant', 'percent_of_rent', 10, '2024-01-01'),
  ('b1000000-0000-4000-8000-000000000003', null, 'NG-LA',  'caution_deposit',  'Caution deposit',       'caution_deposit',  'months_of_rent',    1, true,  'tenant', 'months_of_rent',   2, '2024-01-01'),
  ('b1000000-0000-4000-8000-000000000004', null, 'NG-LA',  'service_charge',   'Service charge',        'service_charge',   'fixed',        600000, false, 'tenant', null,            null, '2024-01-01'),
  ('b1000000-0000-4000-8000-000000000005', null, 'NG-FCT', 'agency_fee',       'Agency fee',            'agency_fee',       'percent_of_rent',  10, false, 'tenant', null,            null, '2024-01-01'),
  ('b1000000-0000-4000-8000-000000000006', null, 'NG-FCT', 'legal_fee',        'Legal / agreement fee', 'legal_fee',        'percent_of_rent',   5, false, 'tenant', null,            null, '2024-01-01'),
  ('b1000000-0000-4000-8000-000000000007', null, 'US-TX',  'security_deposit', 'Security deposit',      'security_deposit', 'months_of_rent',    1, true,  'tenant', 'months_of_rent',   2, '2024-01-01'),
  ('b1000000-0000-4000-8000-000000000008', null, 'US-TX',  'admin_fee',        'Administration fee',    null,               'fixed',           150, false, 'tenant', null,            null, '2024-01-01'),
  ('b1000000-0000-4000-8000-000000000009', null, 'US-FL',  'security_deposit', 'Security deposit',      'security_deposit', 'months_of_rent',    1, true,  'tenant', 'months_of_rent',   2, '2024-01-01'),
  ('b1000000-0000-4000-8000-00000000000a', null, 'US-CA',  'security_deposit', 'Security deposit',      'security_deposit', 'months_of_rent',    1, true,  'tenant', 'months_of_rent',   1, '2024-07-01')
on conflict (id) do update set
  label = excluded.label,
  help_key = excluded.help_key,
  basis = excluded.basis,
  value = excluded.value,
  refundable = excluded.refundable,
  payable_by = excluded.payable_by,
  cap_basis = excluded.cap_basis,
  cap_value = excluded.cap_value,
  effective_from = excluded.effective_from;

-- ----------------------------------------------------------------- help text

insert into public.help_terms (key, term, explanation) values
  ('agency_fee', 'Agency fee',
   'A one-off fee the tenant pays the agent for finding and letting the property. In Lagos it is customarily 10% of the annual rent.'),
  ('legal_fee', 'Legal / agreement fee',
   'Covers preparing the tenancy agreement. It is paid once at the start of a tenancy and is not refundable.'),
  ('caution_deposit', 'Caution deposit',
   'Money held against damage beyond fair wear and tear. It is refundable at the end of the tenancy after any deductions are itemised.'),
  ('service_charge', 'Service charge',
   'A recurring contribution to shared running costs such as security, generator diesel, cleaning and water. It is not rent.'),
  ('security_deposit', 'Security deposit',
   'Refundable money held for damage or unpaid rent. State law sets both a cap and a deadline for returning it with itemised deductions.'),
  ('allocation', 'Allocation',
   'Applying a payment to specific charges. A part payment is split across charges, so you can always see exactly what is still owed.'),
  ('stamp_duty', 'Stamp duty',
   'A government duty on the tenancy agreement. In Lagos it falls due within 40 days of signing.'),
  ('adverse_action', 'Adverse action',
   'Any decision less favourable than advertised, a denial, a co-signer requirement, a higher deposit. US law requires written notice when a consumer report was used.')
on conflict (key) do update set
  term = excluded.term,
  explanation = excluded.explanation;

-- ----------------------------------------------------------------- exchange rate

-- A single opening rate so the product is not rate-less on day one. The
-- scheduled job that maintains this table replaces it from the configured
-- source; nothing recomputes a historical statement from a live feed.
insert into public.fx_rates (base_currency, quote_currency, as_of_date, rate, source) values
  ('USD', 'NGN', '2026-08-01', 1580.00000000, 'seed:opening-rate'),
  ('NGN', 'USD', '2026-08-01', 0.00063291,    'seed:opening-rate')
on conflict (base_currency, quote_currency, as_of_date) do nothing;
