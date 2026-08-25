-- =============================================================================
-- Rentroll — 0019 fillable documents, initials, and signature binding
--
-- Three things the document module could not previously do, each of which
-- turned out to be load-bearing rather than cosmetic:
--
-- A TEMPLATE COULD NOT BE FILLED IN. `variables text[]` was a list of names the
-- renderer substituted from record facts. Anything the record does not know —
-- the inventory of fixtures, who pays for the generator diesel, a negotiated
-- break clause — had no way in at all. `fields` gives each blank a type, a
-- label and a source, so the product can put a real form in front of an agent
-- instead of asking them to edit prose.
--
-- INITIALS ARE NOT A SIGNATURE. On a tenancy agreement the signature at the end
-- says "I agree to this document"; initials beside a clause say "I read THIS
-- clause and I accept it specifically". They are the mechanism by which a
-- landlord later answers "you never told me about the diesel". So initials are
-- recorded per block with their own timestamp, not as one field on the person.
--
-- A SIGNATURE MUST BE BOUND TO THE BYTES IT SIGNED. Without that, "I never
-- agreed to that clause" is unanswerable: the row says Ada signed on the 4th,
-- and nothing says what the document contained on the 4th. `signed_body_sha256`
-- is taken at the moment of signing, so a document altered afterwards no longer
-- matches its own signatures and the product can say so out loud.
-- =============================================================================

-- ----------------------------------------------------------------- templates

alter table public.document_templates
  add column if not exists fields jsonb not null default '[]'::jsonb,
  add column if not exists initial_blocks jsonb not null default '[]'::jsonb,
  add column if not exists signer_roles jsonb not null default '[]'::jsonb,
  add column if not exists description text;

comment on column public.document_templates.fields is
  'The blanks, as [{key, label, type, required, source, help, placeholder, '
  'options}]. `type` is one of text | textarea | date | money | number | '
  'select | checkbox. `source` is "record" when the value is resolved from the '
  'tenancy or property and "entry" when a person types it — which is the '
  'distinction that lets the form show an agent only the questions the system '
  'genuinely cannot answer for them.';

comment on column public.document_templates.initial_blocks is
  'Clauses requiring separate initials, as [{key, label, help}]. Each has a '
  'matching {{initial:key}} marker in the body. Deliberately NOT the same thing '
  'as a signature: initials evidence that one specific clause was read and '
  'accepted, which is what a dispute about that clause turns on.';

comment on column public.document_templates.signer_roles is
  'Who must sign, as [{key, label, initials}]. `initials` false means that '
  'party signs at the end but is not asked to initial each block — a witness '
  'attests to the signing, they do not accept the terms.';

-- ----------------------------------------------------------------- documents

alter table public.documents
  add column if not exists field_values jsonb not null default '{}'::jsonb,
  add column if not exists body_sha256 text;

comment on column public.documents.field_values is
  'What was actually filled in, keyed by field. Kept separate from '
  'rendered_body so a draft can be re-rendered after a template correction '
  'without the agent re-entering everything — and so the answers stay legible '
  'as data rather than only as prose.';

comment on column public.documents.body_sha256 is
  'Hash of rendered_body as it currently stands. Compared against each '
  'signature''s signed_body_sha256: a mismatch means the text moved after '
  'somebody signed it, and the product must say so rather than presenting the '
  'signature as though it covered the current wording.';

-- ----------------------------------------------------------------- signatures

alter table public.document_signatures
  add column if not exists signer_role text,
  add column if not exists signing_order integer not null default 0,
  add column if not exists initials text,
  add column if not exists signature_method text
    check (signature_method is null or signature_method in ('typed', 'drawn')),
  add column if not exists signature_image_path text,
  add column if not exists initialled jsonb not null default '[]'::jsonb,
  add column if not exists signed_body_sha256 text,
  add column if not exists consent_at timestamptz,
  add column if not exists consent_text_version text,
  add column if not exists user_agent text;

comment on column public.document_signatures.initialled is
  'Which initial blocks this signatory has initialled, as [{key, at}]. Each '
  'carries its own timestamp because the sequence matters: initials collected '
  'in one click at the end evidence nothing about whether the clauses were '
  'read.';

comment on column public.document_signatures.consent_at is
  'When this person agreed to sign electronically. Recorded separately from '
  'signed_at because consent to do business electronically and assent to the '
  'document are two different acts, and a signature without recorded consent '
  'is the first thing challenged.';

comment on column public.document_signatures.signature_image_path is
  'A drawn signature in private Storage. Null for a typed one — where the '
  'typed name IS the signature, and pretending otherwise by rendering it in a '
  'script font would misrepresent what happened.';

/**
 * A COMPLETED SIGNATURE CARRIES ITS OWN EVIDENCE.
 *
 * Enforced as a constraint rather than in the API because a signature row that
 * says "signed" without recording how, on what text, or under what consent, is
 * worse than no row: it looks like proof and is not. An unsigned row (an
 * outstanding request) is unconstrained — none of those facts exist yet.
 */
alter table public.document_signatures
  drop constraint if exists document_signatures_signed_shape;

alter table public.document_signatures
  add constraint document_signatures_signed_shape check (
    signed_at is null
    or (
      signature_method is not null
      and signed_body_sha256 is not null
      and consent_at is not null
      and (signature_method <> 'drawn' or signature_image_path is not null)
    )
  );

create index if not exists document_signatures_pending_idx
  on public.document_signatures (document_id) where signed_at is null;

-- ----------------------------------------------------------------- the check

/**
 * Does every signature on this document still cover the text as it stands?
 *
 * Returns false when anybody signed a version whose bytes no longer match. The
 * API refuses to edit a signed document, so this should never be false in
 * practice — which is exactly why it is worth being able to ask. A silent
 * divergence here would mean the product is showing signatures against wording
 * nobody agreed to.
 */
create or replace function public.document_signatures_intact(p_document_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select not exists (
    select 1
    from public.document_signatures s
    join public.documents d on d.id = s.document_id
    where s.document_id = p_document_id
      and s.signed_at is not null
      and s.signed_body_sha256 is distinct from d.body_sha256
  );
$$;

grant execute on function public.document_signatures_intact(uuid) to authenticated, service_role;

-- ----------------------------------------------------------------- templates, seeded

/**
 * THE PLATFORM TEMPLATE LIBRARY.
 *
 * organisation_id null means these are defaults every customer starts with; an
 * organisation editing one creates its own override rather than changing the
 * default for everybody.
 *
 * Deterministic ids so re-running this migration updates the same rows instead
 * of accumulating duplicates.
 *
 * NOTE ON E-SIGNABILITY: nothing here declares it. Whether a document may be
 * signed electronically is a property of the jurisdiction and the document
 * type, read from jurisdiction_esignable_documents at the moment a document is
 * created. The Nigerian tenancy agreement below is wet-ink for exactly that
 * reason, and no column on this table could change it.
 */
insert into public.document_templates
  (id, organisation_id, jurisdiction_code, document_type, name, description,
   body, variables, fields, initial_blocks, signer_roles, version, active)
values
  -- ---------------------------------------------------------------- NG-LA
  (
    'd0000000-0000-4000-8000-000000000001',
    null, 'NG-LA', 'tenancy_agreement',
    'Lagos tenancy agreement',
    'The standard Lagos letting. Annual rent in advance, with the Nigerian fee stack and a stamp duty note.',
$body$TENANCY AGREEMENT

THIS AGREEMENT is made on {{today}} BETWEEN {{landlord_name}} ("the Landlord")
of the one part AND {{tenant_name}} ("the Tenant") of the other part.

1. THE PROPERTY
   The Landlord lets to the Tenant the premises known as {{unit_label}},
   {{property_name}}, {{property_address}} ("the Property").

2. TERM
   The tenancy runs from {{start_date}} to {{end_date}}.

3. RENT
   The Tenant shall pay {{rent_with_cycle}}, payable in advance.
   {{initial:rent}}

4. CAUTION DEPOSIT
   The Tenant has paid a refundable caution deposit of {{caution_deposit}}.
   It is returned at the end of the tenancy less the cost of making good any
   damage beyond fair wear and tear, itemised in writing.
   {{initial:deposit}}

5. SERVICE CHARGE
   The Tenant shall pay a service charge of {{service_charge}} towards
   {{service_charge_covers}}.
   {{initial:service_charge}}

6. POWER AND WATER
   {{utilities_arrangement}}

7. USE
   The Property shall be used as a private residence only and shall not be
   sublet or assigned without the Landlord's written consent.

8. REPAIRS
   The Landlord shall keep the structure and installations in repair. The
   Tenant shall keep the interior in the condition it was received, fair wear
   and tear excepted, and shall report defects promptly.

9. QUIET ENJOYMENT
   The Tenant shall peaceably hold and enjoy the Property without interruption
   by the Landlord.

10. STAMP DUTY
    This agreement is subject to stamp duty. The parties acknowledge the
    statutory deadline for stamping following execution.
    {{initial:stamp_duty}}

11. NOTICE
    Either party shall give the notice required by the Tenancy Law of Lagos
    State before determining this tenancy.

12. SPECIAL CONDITIONS
    {{special_conditions}}

IN WITNESS OF WHICH the parties have executed this agreement.

Landlord: ______________________    Tenant: ______________________
{{landlord_name}}                   {{tenant_name}}

Witness:  ______________________
$body$,
    array['today','landlord_name','tenant_name','unit_label','property_name',
          'property_address','start_date','end_date','rent_with_cycle'],
    $fields$[
      {"key":"caution_deposit","label":"Caution deposit","type":"money","required":true,
       "source":"entry","help":"Refundable at the end of the tenancy, less itemised damage."},
      {"key":"service_charge","label":"Service charge","type":"money","required":false,
       "source":"entry","help":"Leave blank if this property has none."},
      {"key":"service_charge_covers","label":"The service charge covers","type":"textarea",
       "required":false,"source":"entry",
       "placeholder":"security, cleaning of common areas, waste, the borehole pump"},
      {"key":"utilities_arrangement","label":"Power and water","type":"textarea",
       "required":true,"source":"entry",
       "placeholder":"The Tenant pays for diesel for the generator and for their own PHCN units."},
      {"key":"special_conditions","label":"Special conditions","type":"textarea",
       "required":false,"source":"entry",
       "help":"Anything negotiated that is not covered above. Leave blank if none."}
    ]$fields$::jsonb,
    $blocks$[
      {"key":"rent","label":"Rent and payment cycle",
       "help":"Annual rent paid a year in advance is normal here and is the clause most often disputed later."},
      {"key":"deposit","label":"Caution deposit and how it is returned"},
      {"key":"service_charge","label":"Service charge and what it covers"},
      {"key":"stamp_duty","label":"Stamp duty and its deadline"}
    ]$blocks$::jsonb,
    $roles$[
      {"key":"landlord","label":"Landlord","initials":true},
      {"key":"tenant","label":"Tenant","initials":true},
      {"key":"witness","label":"Witness","initials":false}
    ]$roles$::jsonb,
    1, true
  ),

  -- ---------------------------------------------------------------- US-TX
  (
    'd0000000-0000-4000-8000-000000000002',
    null, 'US-TX', 'lease',
    'Texas residential lease',
    'Monthly tenancy with a security deposit and the itemised-deduction clock on move-out.',
$body$RESIDENTIAL LEASE AGREEMENT

This Lease is entered into on {{today}} between {{landlord_name}} ("Landlord")
and {{tenant_name}} ("Tenant").

1. PREMISES
   Landlord leases to Tenant the premises at {{unit_label}}, {{property_name}},
   {{property_address}} ("the Premises").

2. TERM
   The term begins {{start_date}} and ends {{end_date}}.

3. RENT
   Tenant shall pay {{rent_with_cycle}}, due on the {{rent_due_day}} day of
   each month.
   {{initial:rent}}

4. LATE CHARGES
   {{late_fee_terms}}

5. SECURITY DEPOSIT
   Tenant has paid a security deposit of {{security_deposit}}. Landlord shall
   refund it, or provide a written itemisation of deductions, within the period
   required by Texas law after Tenant surrenders the Premises and provides a
   forwarding address.
   {{initial:deposit}}

6. UTILITIES
   {{utilities_arrangement}}

7. OCCUPANTS
   The Premises shall be occupied only by {{occupants}}.

8. PETS
   {{pets_policy}}
   {{initial:pets}}

9. MAINTENANCE AND REPAIR REQUESTS
   Tenant shall notify Landlord of needed repairs in writing. Landlord shall
   make a diligent effort to repair conditions materially affecting health or
   safety.

10. ENTRY
    Landlord may enter at reasonable times after reasonable notice, except in
    an emergency.

11. SPECIAL PROVISIONS
    {{special_conditions}}

Landlord: ______________________    Tenant: ______________________
{{landlord_name}}                   {{tenant_name}}
$body$,
    array['today','landlord_name','tenant_name','unit_label','property_name',
          'property_address','start_date','end_date','rent_with_cycle'],
    $fields$[
      {"key":"rent_due_day","label":"Rent due on the","type":"select","required":true,
       "source":"entry","options":["1st","2nd","3rd","5th","10th","15th"]},
      {"key":"late_fee_terms","label":"Late charges","type":"textarea","required":true,
       "source":"entry",
       "placeholder":"A late charge of $50 applies if rent is not received by the 3rd day of the month."},
      {"key":"security_deposit","label":"Security deposit","type":"money","required":true,
       "source":"entry","help":"Check the jurisdiction cap before entering a figure."},
      {"key":"utilities_arrangement","label":"Utilities","type":"textarea","required":true,
       "source":"entry","placeholder":"Tenant pays electricity, gas and internet. Landlord pays water and refuse."},
      {"key":"occupants","label":"Permitted occupants","type":"text","required":true,
       "source":"entry","placeholder":"Tenant and two named dependants"},
      {"key":"pets_policy","label":"Pets","type":"textarea","required":true,"source":"entry",
       "placeholder":"No pets without prior written consent."},
      {"key":"special_conditions","label":"Special provisions","type":"textarea",
       "required":false,"source":"entry"}
    ]$fields$::jsonb,
    $blocks$[
      {"key":"rent","label":"Rent, due date and amount"},
      {"key":"deposit","label":"Security deposit and the refund clock",
       "help":"The itemised-deduction requirement is the clause most often litigated."},
      {"key":"pets","label":"Pet policy"}
    ]$blocks$::jsonb,
    $roles$[
      {"key":"landlord","label":"Landlord","initials":true},
      {"key":"tenant","label":"Tenant","initials":true}
    ]$roles$::jsonb,
    1, true
  ),

  -- ---------------------------------------------------------------- notice
  (
    'd0000000-0000-4000-8000-000000000003',
    null, 'NG-LA', 'notice',
    'Notice of rent due',
    'A formal written demand, for when the reminders have not been answered.',
$body$NOTICE OF RENT DUE

To: {{tenant_name}}
Property: {{unit_label}}, {{property_name}}, {{property_address}}
Date: {{today}}

We write regarding rent on the above property.

The rent under your tenancy agreement is {{rent_with_cycle}}.

The sum of {{amount_outstanding}} remains outstanding as at {{as_at_date}}.

{{breakdown}}

Please settle this amount by {{pay_by_date}}, or contact us before that date to
agree arrangements in writing.

If we do not hear from you we may take the steps set out in your tenancy
agreement and permitted by the Tenancy Law of Lagos State.

If you have already paid, please send us the payment reference so that we can
match it to your account.

{{organisation_name}}
$body$,
    array['tenant_name','unit_label','property_name','property_address','today',
          'rent_with_cycle','organisation_name'],
    $fields$[
      {"key":"amount_outstanding","label":"Amount outstanding","type":"money",
       "required":true,"source":"record",
       "help":"Taken from the tenancy ledger. Check it against the record before sending."},
      {"key":"as_at_date","label":"Outstanding as at","type":"date","required":true,"source":"entry"},
      {"key":"breakdown","label":"Breakdown","type":"textarea","required":false,"source":"entry",
       "help":"Which charges make up the total. A demand without a breakdown invites a dispute."},
      {"key":"pay_by_date","label":"Pay by","type":"date","required":true,"source":"entry"}
    ]$fields$::jsonb,
    '[]'::jsonb,
    '[]'::jsonb,
    1, true
  ),

  -- ---------------------------------------------------------------- inventory
  (
    'd0000000-0000-4000-8000-000000000004',
    null, 'NG-LA', 'notice',
    'Inventory and condition schedule',
    'Signed at move-in by both sides. The evidence behind every deposit deduction later.',
$body$INVENTORY AND SCHEDULE OF CONDITION

Property: {{unit_label}}, {{property_name}}, {{property_address}}
Tenant: {{tenant_name}}
Date of inspection: {{inspection_date}}

This schedule records the condition of the property and its contents at the
start of the tenancy. Both parties agree it is an accurate record.

GENERAL CONDITION
{{general_condition}}

FIXTURES AND FITTINGS
{{fixtures}}

APPLIANCES
{{appliances}}

METER READINGS
Electricity: {{electricity_reading}}
Water: {{water_reading}}

KEYS ISSUED
{{keys_issued}}

DEFECTS NOTED AT MOVE-IN
{{defects}}

The Tenant shall return the property in this condition, fair wear and tear
excepted. Deductions from the caution deposit will be itemised in writing and
supported by photographs taken at move-out.
{{initial:condition}}

Landlord/Agent: ________________    Tenant: ________________
$body$,
    array['unit_label','property_name','property_address','tenant_name'],
    $fields$[
      {"key":"inspection_date","label":"Date of inspection","type":"date","required":true,"source":"entry"},
      {"key":"general_condition","label":"General condition","type":"textarea","required":true,
       "source":"entry","placeholder":"Walls newly painted throughout. Floors tiled, no cracks noted."},
      {"key":"fixtures","label":"Fixtures and fittings","type":"textarea","required":true,"source":"entry"},
      {"key":"appliances","label":"Appliances","type":"textarea","required":false,"source":"entry"},
      {"key":"electricity_reading","label":"Electricity meter","type":"text","required":false,"source":"entry"},
      {"key":"water_reading","label":"Water meter","type":"text","required":false,"source":"entry"},
      {"key":"keys_issued","label":"Keys issued","type":"text","required":true,"source":"entry",
       "placeholder":"2 front door, 1 gate, 1 postbox"},
      {"key":"defects","label":"Defects noted","type":"textarea","required":false,"source":"entry",
       "help":"Record everything. An unrecorded defect becomes a deduction argument at move-out."}
    ]$fields$::jsonb,
    $blocks$[
      {"key":"condition","label":"Condition at move-in and how deposits are deducted"}
    ]$blocks$::jsonb,
    $roles$[
      {"key":"landlord","label":"Landlord or agent","initials":true},
      {"key":"tenant","label":"Tenant","initials":true}
    ]$roles$::jsonb,
    1, true
  ),

  -- ---------------------------------------------------------------- guarantor
  (
    'd0000000-0000-4000-8000-000000000005',
    null, 'US-TX', 'notice',
    'Guarantor agreement',
    'Where an applicant needs a co-signer. Note this is itself an adverse action in US jurisdictions.',
$body$GUARANTY OF LEASE

Date: {{today}}
Tenant: {{tenant_name}}
Property: {{unit_label}}, {{property_name}}, {{property_address}}
Guarantor: {{guarantor_name}}
Guarantor address: {{guarantor_address}}

In consideration of {{landlord_name}} entering into a lease with the Tenant
named above, the Guarantor personally guarantees the Tenant's obligations under
that lease.

1. WHAT IS GUARANTEED
   The Guarantor is liable for unpaid rent, and for the cost of damage beyond
   fair wear and tear, up to {{guaranty_cap}}.
   {{initial:extent}}

2. DURATION
   This guaranty continues for {{guaranty_term}}.

3. DEMAND
   The Landlord shall notify the Guarantor in writing before making any demand,
   and shall give the Guarantor the same particulars given to the Tenant.
   {{initial:demand}}

4. INDEPENDENT ADVICE
   The Guarantor confirms they have had the opportunity to take independent
   legal advice before signing.

Guarantor: ______________________
{{guarantor_name}}
$body$,
    array['today','tenant_name','unit_label','property_name','property_address','landlord_name'],
    $fields$[
      {"key":"guarantor_name","label":"Guarantor's full name","type":"text","required":true,"source":"entry"},
      {"key":"guarantor_address","label":"Guarantor's address","type":"textarea","required":true,"source":"entry"},
      {"key":"guaranty_cap","label":"Maximum liability","type":"money","required":true,"source":"entry",
       "help":"An uncapped guaranty is far harder to enforce and far easier to challenge."},
      {"key":"guaranty_term","label":"Duration","type":"text","required":true,"source":"entry",
       "placeholder":"the initial term of the lease and any renewal"}
    ]$fields$::jsonb,
    $blocks$[
      {"key":"extent","label":"What is guaranteed, and the cap"},
      {"key":"demand","label":"Notice before demand"}
    ]$blocks$::jsonb,
    $roles$[
      {"key":"guarantor","label":"Guarantor","initials":true},
      {"key":"landlord","label":"Landlord","initials":false}
    ]$roles$::jsonb,
    1, true
  )

on conflict (id) do update set
  name           = excluded.name,
  description    = excluded.description,
  body           = excluded.body,
  variables      = excluded.variables,
  fields         = excluded.fields,
  initial_blocks = excluded.initial_blocks,
  signer_roles   = excluded.signer_roles,
  active         = excluded.active,
  updated_at     = now();
