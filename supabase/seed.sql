-- =============================================================================
-- Rentroll — demo dataset
--
-- The spec requires the seed to cover BOTH markets, because a bug that only
-- appears in one of them is the whole risk of this product:
--
--   two Lagos properties  annual rent in naira, full Nigerian fee stack
--                         (agency, legal, caution deposit, service charge)
--   two US properties     monthly rent in dollars, security deposit
--   one US-based owner    who owns a Lagos property — the core customer
--
-- This file is NOT run by `supabase db push`. Apply it deliberately:
--   psql "$DATABASE_URL" -f supabase/seed.sql
--
-- It is idempotent: re-running replaces the demo rows rather than duplicating
-- them. Every id is fixed and prefixed so the whole dataset can be removed
-- again without touching real records.
--
-- SIGN-IN. Demo accounts use the password below. They are real auth.users
-- rows, so the full authentication path is exercised — not bypassed.
--   password: RentrollDemo!2026
-- =============================================================================

begin;

-- ----------------------------------------------------------------- clean slate

-- Ordered by dependency. Deleting the organisations would cascade most of
-- this, but several tables are ON DELETE RESTRICT on purpose (you should not
-- be able to erase a ledger by deleting a customer), so they go first.
-- payment_intents is ON DELETE RESTRICT against tenancies, so it has to go
-- before them. It was missed when online collection was added, which made the
-- seed non-idempotent in a way that only appeared once someone had exercised
-- payments: `npm run smoke` records an intent, and every later `npm run seed`
-- then failed on payment_intents_tenancy_id_fkey. Running the documented tests
-- broke the documented reset.
delete from public.payment_intents       where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.expenses                 where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.owner_statements         where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.allocations           where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.payments              where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.charges               where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.sales_contracts          where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.compliance_tasks      where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.tenancy_registrations where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.tenancies             where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.applications          where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.work_order_events     where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.work_orders           where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.vendors               where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.ownerships            where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.media_assets          where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.units                 where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.properties            where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.parties               where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.membership_property_scope where membership_id in (
  select id from public.memberships where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b'));
delete from public.memberships           where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.organisation_jurisdictions where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.organisation_licences where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');
delete from public.ai_settings           where organisation_id in ('d0000000-0000-4000-8000-00000000000a','d0000000-0000-4000-8000-00000000000b');

-- THE ORGANISATIONS AND USERS ARE NOT DELETED, AND CANNOT BE.
--
-- `audit_entries.organisation_id` is ON DELETE RESTRICT, and audit_entries is
-- append-only — `audit_entries_append_only` rejects DELETE for every role,
-- including the owner. So once a single audited write has happened against a
-- demo organisation, the two constraints interlock:
--
--   delete the organisation  -> restricted by its audit rows
--   delete the audit rows    -> rejected by the append-only trigger
--
-- That is the audit trail behaving exactly as designed ("you should not be able
-- to erase a ledger by deleting a customer"), so the seed bends instead. The
-- rows below are UPSERTED, and everything that hangs off them is deleted and
-- rebuilt as before. Re-running therefore leaves the audit trail intact and
-- growing, which is the honest record: each reseed genuinely did happen.
--
-- An earlier version of this file deleted both, and could only ever succeed
-- against a virgin database.

-- ----------------------------------------------------------------- auth users

-- Real GoTrue rows, so sign-in exercises the true path. email_confirmed_at is
-- set because there is no inbox to click a link in.
--
-- THE EMPTY STRINGS ARE LOAD-BEARING. GoTrue scans confirmation_token,
-- recovery_token, email_change and email_change_token_new into non-nullable Go
-- strings. Left NULL — which is what a plain INSERT does, since the columns are
-- nullable — every sign-in fails with a 500 "Database error querying schema"
-- that names none of these columns. Inserting into auth.users by hand is only
-- safe if you fill them.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change, email_change_token_new,
  email_change_token_current, phone_change, phone_change_token, reauthentication_token
)
select
  '00000000-0000-0000-0000-000000000000',
  v.id, 'authenticated', 'authenticated', v.email,
  extensions.crypt('RentrollDemo!2026', extensions.gen_salt('bf')),
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  jsonb_build_object('name', v.name),
  now(), now(),
  '', '', '', '', '', '', '', ''
from (values
  ('c0000000-0000-4000-8000-000000000001'::uuid, 'adaeze@ashgroveestates.ng',  'Adaeze Nwankwo'),
  ('c0000000-0000-4000-8000-000000000002'::uuid, 'segun@ashgroveestates.ng',   'Segun Oyelaran'),
  ('c0000000-0000-4000-8000-000000000003'::uuid, 'marissa@ashgroveestates.com','Marissa Cole'),
  ('c0000000-0000-4000-8000-000000000004'::uuid, 'bode@ashgroveestates.ng',    'Bode Ilesanmi'),
  ('c0000000-0000-4000-8000-000000000005'::uuid, 'tolu.adebayo@example.com',   'Tolu Adebayo'),
  ('c0000000-0000-4000-8000-000000000006'::uuid, 'chika.umeh@example.com',     'Chika Umeh'),
  ('c0000000-0000-4000-8000-000000000007'::uuid, 'dan.okafor@ashgroveestates.ng','Daniel Okafor')
) as v(id, email, name)
-- Re-running resets the demo password rather than failing on the primary key.
on conflict (id) do update set
  email              = excluded.email,
  encrypted_password = excluded.encrypted_password,
  email_confirmed_at = excluded.email_confirmed_at,
  raw_user_meta_data = excluded.raw_user_meta_data,
  updated_at         = now();

insert into public.users (id, name, email, phone, avatar_url, user_class) values
  ('c0000000-0000-4000-8000-000000000001','Adaeze Nwankwo','adaeze@ashgroveestates.ng','+234 802 100 2201','https://i.pravatar.cc/400?u=adaeze','INTERNAL'),
  ('c0000000-0000-4000-8000-000000000002','Segun Oyelaran','segun@ashgroveestates.ng','+234 803 552 8890','https://i.pravatar.cc/400?u=segun','INTERNAL'),
  ('c0000000-0000-4000-8000-000000000003','Marissa Cole','marissa@ashgroveestates.com','+1 713 555 0148','https://i.pravatar.cc/400?u=marissa','INTERNAL'),
  ('c0000000-0000-4000-8000-000000000004','Bode Ilesanmi','bode@ashgroveestates.ng','+234 806 771 3320','https://i.pravatar.cc/400?u=bode','INTERNAL'),
  ('c0000000-0000-4000-8000-000000000005','Tolu Adebayo','tolu.adebayo@example.com','+1 832 555 0119','https://i.pravatar.cc/400?u=tolu','EXTERNAL'),
  ('c0000000-0000-4000-8000-000000000006','Chika Umeh','chika.umeh@example.com','+234 812 908 4410','https://i.pravatar.cc/400?u=chika','EXTERNAL'),
  ('c0000000-0000-4000-8000-000000000007','Daniel Okafor','dan.okafor@ashgroveestates.ng','+234 807 665 2210','https://i.pravatar.cc/400?u=daniel','INTERNAL')
on conflict (id) do update set
  name       = excluded.name,
  email      = excluded.email,
  phone      = excluded.phone,
  avatar_url = excluded.avatar_url,
  user_class = excluded.user_class;

-- ----------------------------------------------------------------- organisations

insert into public.organisations (id, slug, name, legal_name, logo_url, brand_color, country, reporting_currency, support_email, support_phone) values
  ('d0000000-0000-4000-8000-00000000000a','ashgrove','Ashgrove Estates','Ashgrove Estates & Property Partners Ltd',null,'#1F5C4A','NG','NGN','care@ashgroveestates.ng','+234 802 449 1180'),
  ('d0000000-0000-4000-8000-00000000000b','katampe','Katampe Realty','Katampe Realty Services Ltd',null,'#8A4B22','NG','NGN','hello@katamperealty.ng','+234 809 220 7741')
on conflict (id) do update set
  slug               = excluded.slug,
  name               = excluded.name,
  legal_name         = excluded.legal_name,
  logo_url           = excluded.logo_url,
  brand_color        = excluded.brand_color,
  country            = excluded.country,
  reporting_currency = excluded.reporting_currency,
  support_email      = excluded.support_email,
  support_phone      = excluded.support_phone,
  archived_at        = null;

insert into public.organisation_jurisdictions (organisation_id, jurisdiction_code) values
  ('d0000000-0000-4000-8000-00000000000a','NG-LA'),
  ('d0000000-0000-4000-8000-00000000000a','US-TX'),
  ('d0000000-0000-4000-8000-00000000000a','US-FL'),
  ('d0000000-0000-4000-8000-00000000000b','NG-FCT');

insert into public.organisation_licences (organisation_id, body, registration_number, expires_on) values
  ('d0000000-0000-4000-8000-00000000000a','LASRERA','LSR/2024/00918','2026-10-14');

insert into public.ai_settings (organisation_id) values
  ('d0000000-0000-4000-8000-00000000000a'),
  ('d0000000-0000-4000-8000-00000000000b');

-- ----------------------------------------------------------------- memberships

insert into public.memberships (id, organisation_id, user_id, role_id, title, scope_all) values
  ('e0000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','c0000000-0000-4000-8000-000000000001',(select id from public.roles where key='admin'   and organisation_id is null),'Managing Partner',true),
  -- Segun is SCOPED to two properties. He is the proof that layer 4 works:
  -- everything he sees anywhere is filtered to these.
  ('e0000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','c0000000-0000-4000-8000-000000000002',(select id from public.roles where key='agent'   and organisation_id is null),'Letting Agent, Lagos',false),
  ('e0000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a','c0000000-0000-4000-8000-000000000003',(select id from public.roles where key='finance' and organisation_id is null),'Finance Lead',true),
  ('e0000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a','c0000000-0000-4000-8000-000000000004',(select id from public.roles where key='manager' and organisation_id is null),'Portfolio Manager',true),
  ('e0000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-00000000000a','c0000000-0000-4000-8000-000000000007',(select id from public.roles where key='field'   and organisation_id is null),'Caretaker',false),
  ('e0000000-0000-4000-8000-000000000006','d0000000-0000-4000-8000-00000000000a','c0000000-0000-4000-8000-000000000005',(select id from public.roles where key='owner'   and organisation_id is null),null,true),
  ('e0000000-0000-4000-8000-000000000007','d0000000-0000-4000-8000-00000000000a','c0000000-0000-4000-8000-000000000006',(select id from public.roles where key='tenant'  and organisation_id is null),null,true),
  -- Adaeze also consults for a second organisation. She is the proof that a
  -- person may belong to several and that the two never merge.
  ('e0000000-0000-4000-8000-000000000008','d0000000-0000-4000-8000-00000000000b','c0000000-0000-4000-8000-000000000001',(select id from public.roles where key='manager' and organisation_id is null),'Consulting Manager',true);

-- ----------------------------------------------------------------- properties

insert into public.properties (id, organisation_id, jurisdiction_code, name, address_line, city, region, property_type, cover_photo_url, year_built, description, application_fee_mode, application_fee_amount, application_fee_currency, application_slug) values
  ('f0000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','NG-LA','Adeniyi Jones Apartments','14 Adeniyi Jones Avenue','Ikeja','Lagos','apartment_block','https://picsum.photos/seed/adeniyi-cover/1200/675',2019,'Six serviced three-bedroom flats behind a gated compound, with borehole, inverter backup and 24-hour security.','none',null,null,'adeniyi-jones'),
  ('f0000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','NG-LA','Lekki Phase 1 Terraces','8B Admiralty Way','Lekki','Lagos','terrace','https://picsum.photos/seed/lekki-cover/1200/675',2021,'Four four-bedroom terraces with private parking, treated water and a shared generator.','fixed',25000,'NGN','lekki-phase-1'),
  ('f0000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a','US-TX','Westheimer Lofts','4412 Westheimer Road','Houston','Texas','condo','https://picsum.photos/seed/westheimer-cover/1200/675',2016,'Twelve one- and two-bedroom lofts close to the Galleria, with covered parking.','fixed',60,'USD','westheimer-lofts'),
  ('f0000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a','US-FL','Coral Way Residences','2200 Coral Way','Miami','Florida','condo','https://picsum.photos/seed/coralway-cover/1200/675',2018,'Eight two-bedroom units with a pool deck and assigned parking.','none',null,null,'coral-way');

-- Segun's scope: the two Lagos properties only.
insert into public.membership_property_scope (membership_id, property_id) values
  ('e0000000-0000-4000-8000-000000000002','f0000000-0000-4000-8000-000000000001'),
  ('e0000000-0000-4000-8000-000000000002','f0000000-0000-4000-8000-000000000002'),
  ('e0000000-0000-4000-8000-000000000005','f0000000-0000-4000-8000-000000000001'),
  ('e0000000-0000-4000-8000-000000000005','f0000000-0000-4000-8000-000000000002');

-- ----------------------------------------------------------------- units

insert into public.units (id, organisation_id, property_id, label, bedrooms, bathrooms, size_sqm, market_rent_amount, market_rent_currency, rent_cycle, amenities, status) values
  ('a2000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000001','Flat 1',3,3,140,4500000,'NGN','annual','{"Borehole","Inverter","24h security"}','occupied'),
  ('a2000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000001','Flat 2',3,3,140,4500000,'NGN','annual','{"Borehole","Inverter","24h security"}','vacant'),
  ('a2000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000002','Terrace A',4,4,220,9000000,'NGN','annual','{"Private parking","Treated water","Shared generator"}','occupied'),
  ('a2000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000002','Terrace B',4,4,220,9000000,'NGN','annual','{"Private parking","Treated water"}','vacant'),
  ('a2000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000003','Loft 204',1,1,58,1850,'USD','monthly','{"Covered parking","In-unit laundry"}','occupied'),
  ('a2000000-0000-4000-8000-000000000006','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000003','Loft 310',2,2,86,2400,'USD','monthly','{"Covered parking","Balcony"}','vacant'),
  ('a2000000-0000-4000-8000-000000000007','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000004','Unit 5C',2,2,92,2750,'USD','monthly','{"Pool deck","Assigned parking"}','occupied');

-- ----------------------------------------------------------------- notification templates
--
-- PLATFORM DEFAULTS (organisation_id null). An organisation edits one of these
-- and gets its own override row; the default is never mutated, because it
-- belongs to every other customer too.
--
-- The ladder is deliberately long for annual rent. A Lagos tenant paying
-- ₦4,500,000 once a year cannot be told 14 days out — they need 90 and 60 to
-- assemble the money. Monthly rent gets 14 and 3, because a month's rent out of
-- a salary is a different problem.
--
-- Channels follow the market: email and WhatsApp for Nigeria, email and SMS for
-- the USA. Both are seeded; which actually fires is a per-organisation toggle.

delete from public.notification_templates where organisation_id is null;

insert into public.notification_templates (organisation_id, alert_key, channel, locale, subject, body) values
  (null,'rent_due_90','email','en','Your rent is due in 90 days','Hello {{tenant_name}}, your rent of {{amount}} for {{property}} {{unit}} is due on {{due_date}}. That is 90 days away — we are letting you know early so there are no surprises.'),
  (null,'rent_due_60','email','en','Your rent is due in 60 days','Hello {{tenant_name}}, a reminder that {{amount}} is due on {{due_date}} for {{property}} {{unit}}.'),
  (null,'rent_due_30','email','en','Your rent is due in 30 days','Hello {{tenant_name}}, {{amount}} is due on {{due_date}}. Please get in touch if you would like to discuss payment.'),
  (null,'rent_due_30','whatsapp','en',null,'Hello {{tenant_name}}, your rent of {{amount}} for {{property}} {{unit}} is due on {{due_date}}. Reply here if you need anything. — {{organisation_name}}'),
  (null,'rent_due_14','email','en','Your rent is due in 14 days','Hello {{tenant_name}}, {{amount}} is due on {{due_date}} for {{property}} {{unit}}.'),
  (null,'rent_due_7','email','en','Your rent is due next week','Hello {{tenant_name}}, {{amount}} is due on {{due_date}}. Please let us know if there is a problem.'),
  (null,'rent_due_7','whatsapp','en',null,'Hi {{tenant_name}}, a reminder that {{amount}} is due on {{due_date}}. — {{organisation_name}}'),
  (null,'rent_due_7','sms','en',null,'{{organisation_name}}: {{amount}} is due {{due_date}} for {{unit}}. Questions? {{support_phone}}'),
  (null,'rent_due_3','sms','en',null,'{{organisation_name}}: {{amount}} is due in 3 days ({{due_date}}).'),
  (null,'payment_received','email','en','Receipt for your payment','Thank you {{tenant_name}}. We have received {{amount}} on {{received_date}}. Your receipt reference is {{reference}}.'),
  (null,'payment_received','whatsapp','en',null,'Thank you {{tenant_name}} — {{amount}} received on {{received_date}}. Reference {{reference}}. — {{organisation_name}}'),
  (null,'part_payment_received','email','en','Part payment received','Thank you {{tenant_name}}. We have received {{amount}}, leaving {{balance}} outstanding. Reference {{reference}}.'),
  (null,'tenancy_expiring_120','email','en','Your agreement ends in 120 days','Hello {{tenant_name}}, your agreement for {{property}} {{unit}} ends on {{end_date}}. Let us know if you would like to renew.'),
  (null,'tenancy_expiring_90','email','en','Your agreement ends in 90 days','Hello {{tenant_name}}, your agreement ends on {{end_date}}. Please tell us your plans so we can prepare the paperwork.'),
  (null,'tenancy_expiring_60','email','en','Your agreement ends in 60 days','Hello {{tenant_name}}, your agreement ends on {{end_date}}. Notice periods apply from here, so please get in touch.'),
  (null,'application_incomplete_24','email','en','You did not finish your application','Hello {{applicant_name}}, your application for {{property}} is saved but not submitted. Pick up where you left off: {{link}}'),
  (null,'application_incomplete_72','email','en','Your application is still waiting','Hello {{applicant_name}}, your application for {{property}} is still unfinished. It takes a few minutes: {{link}}'),
  (null,'work_order_status','email','en','Update on your repair','Hello {{tenant_name}}, your report "{{title}}" ({{reference}}) is now {{status}}.'),
  (null,'work_order_status','whatsapp','en',null,'Update on {{reference}}: "{{title}}" is now {{status}}. — {{organisation_name}}'),
  (null,'compliance_due_30','email','en','A compliance deadline in 30 days','{{task}} for {{property}} is due on {{due_date}}.'),
  (null,'compliance_due_7','email','en','A compliance deadline next week','{{task}} for {{property}} is due on {{due_date}}. This one is close.');

-- ----------------------------------------------------------------- exchange rates
--
-- THE CORE CUSTOMER lives in the USA and owns in Lagos: their headline figure
-- is in dollars while the property operates in naira. That conversion needs a
-- rate WITH A DATE, and the rate is stored rather than fetched, so a statement
-- reproduces years later exactly as the owner was shown it.
--
-- Without at least one row here the owner screen has no rate to work from and
-- correctly declines to convert, showing native figures only.

insert into public.fx_rates (base_currency, quote_currency, as_of_date, rate, source) values
  ('NGN','USD','2026-01-31',0.000655,'demo'),
  ('NGN','USD','2026-04-30',0.000648,'demo'),
  ('NGN','USD','2026-07-31',0.000641,'demo'),
  ('NGN','USD','2026-08-01',0.000640,'demo'),
  ('USD','NGN','2026-01-31',1527.00,'demo'),
  ('USD','NGN','2026-04-30',1543.00,'demo'),
  ('USD','NGN','2026-07-31',1560.00,'demo'),
  ('USD','NGN','2026-08-01',1562.50,'demo')
on conflict (base_currency, quote_currency, as_of_date) do update set
  rate = excluded.rate, source = excluded.source, captured_at = now();

-- ----------------------------------------------------------------- photography
--
-- The spec treats photography as content, not decoration: every property has a
-- gallery beyond its cover, and every unit has its own photos. picsum seeds are
-- stable across reloads, so a screenshot taken today still matches tomorrow.

insert into public.media_assets (id, organisation_id, property_id, unit_id, storage_path, caption, sort_order) values
  -- Adeniyi Jones Apartments
  ('a4000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000001',null,'https://picsum.photos/seed/adeniyi-compound/1200/675','Gated compound and driveway',1),
  ('a4000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000001',null,'https://picsum.photos/seed/adeniyi-lobby/1200/675','Entrance lobby',2),
  ('a4000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000001',null,'https://picsum.photos/seed/adeniyi-generator/1200/675','Inverter and generator housing',3),
  -- Lekki Phase 1 Terraces
  ('a4000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000002',null,'https://picsum.photos/seed/lekki-frontage/1200/675','Terrace frontage',1),
  ('a4000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000002',null,'https://picsum.photos/seed/lekki-parking/1200/675','Private parking bays',2),
  -- Westheimer Lofts
  ('a4000000-0000-4000-8000-000000000006','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000003',null,'https://picsum.photos/seed/westheimer-court/1200/675','Interior courtyard',1),
  ('a4000000-0000-4000-8000-000000000007','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000003',null,'https://picsum.photos/seed/westheimer-garage/1200/675','Covered parking',2),
  -- Coral Way Residences
  ('a4000000-0000-4000-8000-000000000008','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000004',null,'https://picsum.photos/seed/coralway-pool/1200/675','Pool deck',1),
  ('a4000000-0000-4000-8000-000000000009','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000004',null,'https://picsum.photos/seed/coralway-lobby/1200/675','Lobby',2),
  -- Units
  ('a4000000-0000-4000-8000-000000000010','d0000000-0000-4000-8000-00000000000a',null,'a2000000-0000-4000-8000-000000000001','https://picsum.photos/seed/unit-flat1-a/1200/675','Living room',1),
  ('a4000000-0000-4000-8000-000000000011','d0000000-0000-4000-8000-00000000000a',null,'a2000000-0000-4000-8000-000000000001','https://picsum.photos/seed/unit-flat1-b/1200/675','Kitchen',2),
  ('a4000000-0000-4000-8000-000000000012','d0000000-0000-4000-8000-00000000000a',null,'a2000000-0000-4000-8000-000000000002','https://picsum.photos/seed/unit-flat2-a/1200/675','Living room',1),
  ('a4000000-0000-4000-8000-000000000013','d0000000-0000-4000-8000-00000000000a',null,'a2000000-0000-4000-8000-000000000003','https://picsum.photos/seed/unit-terracea-a/1200/675','Reception',1),
  ('a4000000-0000-4000-8000-000000000014','d0000000-0000-4000-8000-00000000000a',null,'a2000000-0000-4000-8000-000000000004','https://picsum.photos/seed/unit-terraceb-a/1200/675','Reception',1),
  ('a4000000-0000-4000-8000-000000000015','d0000000-0000-4000-8000-00000000000a',null,'a2000000-0000-4000-8000-000000000005','https://picsum.photos/seed/unit-loft204-a/1200/675','Open-plan loft',1),
  ('a4000000-0000-4000-8000-000000000016','d0000000-0000-4000-8000-00000000000a',null,'a2000000-0000-4000-8000-000000000006','https://picsum.photos/seed/unit-loft310-a/1200/675','Balcony outlook',1),
  ('a4000000-0000-4000-8000-000000000017','d0000000-0000-4000-8000-00000000000a',null,'a2000000-0000-4000-8000-000000000007','https://picsum.photos/seed/unit-5c-a/1200/675','Living area',1);

-- ----------------------------------------------------------------- parties

insert into public.parties (id, organisation_id, user_id, name, email, phone, avatar_url, stage, country, reporting_currency, employer, monthly_income_amount, monthly_income_currency) values
  -- THE CORE CUSTOMER: lives and earns in the USA, owns in Lagos. Reports in
  -- dollars while the property operates in naira.
  ('b2000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','c0000000-0000-4000-8000-000000000005','Tolu Adebayo','tolu.adebayo@example.com','+1 832 555 0119','https://i.pravatar.cc/400?u=tolu','owner','US','USD',null,null,null),
  ('b2000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','c0000000-0000-4000-8000-000000000006','Chika Umeh','chika.umeh@example.com','+234 812 908 4410','https://i.pravatar.cc/400?u=chika','tenant','NG','NGN','Sterling Bank',850000,'NGN'),
  ('b2000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a',null,'Ibrahim Musa','ibrahim.musa@example.com','+234 805 331 7788','https://i.pravatar.cc/400?u=ibrahim','tenant','NG','NGN','Dangote Group',1200000,'NGN'),
  ('b2000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a',null,'Dana Whitfield','dana.whitfield@example.com','+1 713 555 0182','https://i.pravatar.cc/400?u=dana','tenant','US','USD','Memorial Hermann',6200,'USD'),
  ('b2000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-00000000000a',null,'Marcus Reyes','marcus.reyes@example.com','+1 305 555 0143','https://i.pravatar.cc/400?u=marcus','tenant','US','USD','Royal Caribbean',7100,'USD'),
  ('b2000000-0000-4000-8000-000000000006','d0000000-0000-4000-8000-00000000000a',null,'Ngozi Eze','ngozi.eze@example.com','+234 803 992 1140','https://i.pravatar.cc/400?u=ngozi','applicant','NG','NGN','Access Bank',940000,'NGN'),
  ('b2000000-0000-4000-8000-000000000007','d0000000-0000-4000-8000-00000000000a',null,'Emeka Obi','emeka.obi@example.com','+234 807 445 2210','https://i.pravatar.cc/400?u=emeka','vendor','NG','NGN',null,null,null);

-- Tolu owns the Lagos property outright; the Houston block is co-owned to
-- prove co-ownership sums correctly.
insert into public.ownerships (id, organisation_id, party_id, property_id, share_percent, from_date) values
  ('b3000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','b2000000-0000-4000-8000-000000000001','f0000000-0000-4000-8000-000000000001',100,'2019-06-01'),
  ('b3000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','b2000000-0000-4000-8000-000000000001','f0000000-0000-4000-8000-000000000003',60,'2021-03-15');

-- ----------------------------------------------------------------- tenancies

insert into public.tenancies (id, organisation_id, property_id, unit_id, party_id, rent_amount, rent_currency, rent_cycle, start_date, end_date, status, deposit_held_amount, deposit_held_currency, jurisdiction_rule_id, signed_on) values
  -- Lagos, annual rent paid a year in advance. Expiring inside 120 days.
  ('c2000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000002',4500000,'NGN','annual','2025-11-01','2026-10-31','active',4500000,'NGN','a1000000-0000-4000-8000-000000000001','2025-10-20'),
  ('c2000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000002','a2000000-0000-4000-8000-000000000003','b2000000-0000-4000-8000-000000000003',9000000,'NGN','annual','2026-02-01','2027-01-31','active',9000000,'NGN','a1000000-0000-4000-8000-000000000001','2026-01-18'),
  -- USA, monthly rent with a security deposit.
  ('c2000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000003','a2000000-0000-4000-8000-000000000005','b2000000-0000-4000-8000-000000000004',1850,'USD','monthly','2026-01-01','2026-12-31','active',1850,'USD','a1000000-0000-4000-8000-000000000003','2025-12-15'),
  ('c2000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000004','a2000000-0000-4000-8000-000000000007','b2000000-0000-4000-8000-000000000005',2750,'USD','monthly','2026-03-01','2027-02-28','active',2750,'USD','a1000000-0000-4000-8000-000000000004','2026-02-14');

insert into public.tenancy_registrations (organisation_id, tenancy_id, body, status, reference, submitted_on, registered_on) values
  ('d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000001','LASRERA','registered','LSR/TEN/2025/44120','2025-10-28','2025-11-12'),
  ('d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000002','LASRERA','submitted','LSR/TEN/2026/00871','2026-02-06',null);

-- ----------------------------------------------------------------- charges

-- Lagos move-in: rent plus the full Nigerian fee stack. Each fee PINS the
-- fee_types version it was calculated from.
insert into public.charges (id, organisation_id, tenancy_id, kind, fee_type_id, label, amount, currency, due_date, period_start, period_end, refundable) values
  ('e2000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000001','rent',          null,                                   'Annual rent 2025/26',   4500000,'NGN','2025-11-01','2025-11-01','2026-10-31',false),
  ('e2000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000001','fee',           'b1000000-0000-4000-8000-000000000001','Agency fee',             450000,'NGN','2025-11-01',null,null,false),
  ('e2000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000001','fee',           'b1000000-0000-4000-8000-000000000002','Legal / agreement fee',  450000,'NGN','2025-11-01',null,null,false),
  ('e2000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000001','deposit',       'b1000000-0000-4000-8000-000000000003','Caution deposit',       4500000,'NGN','2025-11-01',null,null,true),
  ('e2000000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000001','service_charge','b1000000-0000-4000-8000-000000000004','Service charge',         600000,'NGN','2025-11-01','2025-11-01','2026-10-31',false),
  -- Second Lagos tenancy, part paid.
  ('e2000000-0000-4000-8000-000000000006','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000002','rent',          null,                                   'Annual rent 2026/27',   9000000,'NGN','2026-02-01','2026-02-01','2027-01-31',false),
  ('e2000000-0000-4000-8000-000000000007','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000002','fee',           'b1000000-0000-4000-8000-000000000001','Agency fee',             900000,'NGN','2026-02-01',null,null,false),
  ('e2000000-0000-4000-8000-000000000008','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000003','deposit',       'b1000000-0000-4000-8000-000000000007','Security deposit',         1850,'USD','2026-01-01',null,null,true);

-- ------------------------------------------------- monthly rent, generated
--
-- WHY THIS IS GENERATED RATHER THAN LISTED.
--
-- These two tenancies used to carry a hand-picked handful of monthly charges —
-- June, July and August for one, August alone for the other — with the months
-- in between simply absent. The intent was to stage a small arrears story. The
-- effect was a demo whose arithmetic did not close: a tenancy running since
-- January showed three rent charges, and every "outstanding" figure derived
-- from it was correspondingly too small.
--
-- It read as a live under-billing defect. A QA pass against this data reported
-- it as exactly that, as a financial data-integrity failure affecting real
-- tenants, and traced it to a charge-generation job that does not exist. Both
-- real code paths — POST /tenancies, and now the CSV import — raise the whole
-- term's schedule up front and always did. The gap was only ever here.
--
-- So the schedule is generated from the tenancy's own term, exactly as the
-- application would generate it: one charge per month, due on the first of the
-- period it covers. Demo data that cannot be reconciled against the product's
-- own rules teaches whoever reads it the wrong thing about the product.
insert into public.charges
  (organisation_id, tenancy_id, kind, label, amount, currency, due_date, period_start, period_end, refundable)
select
  t.organisation_id,
  t.id,
  'rent',
  'Rent ' || to_char(months.period, 'FMMonth YYYY'),
  t.rent_amount,
  t.rent_currency,
  months.period,
  months.period,
  least((months.period + interval '1 month' - interval '1 day')::date, t.end_date),
  false
from public.tenancies t
cross join lateral (
  select generate_series(t.start_date, t.end_date, interval '1 month')::date as period
) months
where t.rent_cycle = 'monthly'
  and t.organisation_id = 'd0000000-0000-4000-8000-00000000000a'
  and months.period <= t.end_date;

-- ----------------------------------------------------------------- payments

insert into public.payments (id, organisation_id, tenancy_id, party_id, amount, currency, received_on, method, reference, recorded_by, note) values
  ('f2000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000002',10500000,'NGN','2025-10-29','transfer','ASH-2025-000411','c0000000-0000-4000-8000-000000000002','Move-in total, bank transfer'),
  -- A PART PAYMENT that must split across rent and fees.
  ('f2000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000002','b2000000-0000-4000-8000-000000000003', 6000000,'NGN','2026-01-30','transfer','ASH-2026-000102','c0000000-0000-4000-8000-000000000002','Part payment; balance agreed for March'),
  ('f2000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000003','b2000000-0000-4000-8000-000000000004',    1850,'USD','2025-12-20','ach','ASH-2025-000455','c0000000-0000-4000-8000-000000000003','Security deposit'),
  ('f2000000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a','c2000000-0000-4000-8000-000000000003','b2000000-0000-4000-8000-000000000004',    3700,'USD','2026-06-01','card','ASH-2026-000388','c0000000-0000-4000-8000-000000000003','June and July rent');

-- ------------------------------------- monthly rent received, generated
--
-- Paired with the generated schedule above. Two stories, both drawn from real
-- arrears shapes rather than staged by leaving charges out:
--
--   DANA WHITFIELD paid January through May on the first of each month, then
--   June and July together on one card payment (written by hand above). August
--   and September are unpaid, so she is two months down — the ordinary case a
--   collections screen exists for.
--
--   MARCUS REYES paid March through July in full and then made a part payment
--   against August, leaving $900 of it short. September is untouched. That
--   makes him PART PAID AND OVERDUE at once, which is the state the ledger
--   ranks as overdue and which the rent timeline used to draw as though
--   nothing had been received at all.
insert into public.payments
  (id, organisation_id, tenancy_id, party_id, amount, currency, received_on, method, reference, recorded_by, note)
select
  md5(t.id::text || ':' || to_char(period, 'YYYY-MM'))::uuid,
  t.organisation_id,
  t.id,
  t.party_id,
  case
    when t.id = 'c2000000-0000-4000-8000-000000000004' and period = date '2026-08-01'
      then t.rent_amount - 900
    else t.rent_amount
  end,
  t.rent_currency,
  period,
  'ach',
  -- A prefix of its own. The allocation below selects these rows by reference,
  -- and the hand-written payments above are already 'ASH-2026-…' — matching on
  -- that would have swept up the June/July card payment as well and
  -- over-allocated it against a charge it had already settled.
  -- right(), not left(): every tenancy uuid in this seed begins 'c2000000', so
  -- the leading characters are identical and two tenants would share a payment
  -- reference for the same month.
  'ASH-RENT-' || to_char(period, 'YYYY-MM') || '-' || right(t.id::text, 4),
  'c0000000-0000-4000-8000-000000000003',
  'Rent for ' || to_char(period, 'FMMonth YYYY')
from public.tenancies t
cross join lateral (
  select generate_series(
    t.start_date,
    case
      when t.id = 'c2000000-0000-4000-8000-000000000003' then date '2026-05-01'
      else date '2026-08-01'
    end,
    interval '1 month'
  )::date as period
) months
where t.rent_cycle = 'monthly'
  and t.organisation_id = 'd0000000-0000-4000-8000-00000000000a';

-- Allocations. The triggers recompute charges.allocated_amount from these, so
-- nothing here sets a balance by hand.
insert into public.allocations (organisation_id, payment_id, charge_id, amount, created_by) values
  -- ₦10,500,000 across the Lagos move-in stack, oldest first.
  ('d0000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000001',4500000,'c0000000-0000-4000-8000-000000000002'),
  ('d0000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000002', 450000,'c0000000-0000-4000-8000-000000000002'),
  ('d0000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000003', 450000,'c0000000-0000-4000-8000-000000000002'),
  ('d0000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000004',4500000,'c0000000-0000-4000-8000-000000000002'),
  ('d0000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000001','e2000000-0000-4000-8000-000000000005', 600000,'c0000000-0000-4000-8000-000000000002'),
  -- Part payment: fee cleared, rent left short. The rent charge becomes
  -- part_paid and, being past its due date, reads as overdue.
  ('d0000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000002','e2000000-0000-4000-8000-000000000007', 900000,'c0000000-0000-4000-8000-000000000002'),
  ('d0000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000002','e2000000-0000-4000-8000-000000000006',5100000,'c0000000-0000-4000-8000-000000000002'),
  ('d0000000-0000-4000-8000-00000000000a','f2000000-0000-4000-8000-000000000003','e2000000-0000-4000-8000-000000000008',   1850,'c0000000-0000-4000-8000-000000000003');

-- Each generated payment against the rent period it was for, matched on the
-- period rather than on a hand-copied charge id — the schedule above is
-- generated, so there are no literal ids here to keep in step with it.
insert into public.allocations (organisation_id, payment_id, charge_id, amount, created_by)
select p.organisation_id, p.id, c.id, p.amount, 'c0000000-0000-4000-8000-000000000003'
from public.payments p
join public.charges c
  on c.tenancy_id = p.tenancy_id
 and c.kind = 'rent'
 and c.period_start = p.received_on
where p.organisation_id = 'd0000000-0000-4000-8000-00000000000a'
  and p.reference like 'ASH-RENT-%';

insert into public.allocations (organisation_id, payment_id, charge_id, amount, created_by)
select c.organisation_id, 'f2000000-0000-4000-8000-000000000004', c.id, c.amount,
       'c0000000-0000-4000-8000-000000000003'
from public.charges c
where c.tenancy_id = 'c2000000-0000-4000-8000-000000000003'
  and c.kind = 'rent'
  and c.period_start in (date '2026-06-01', date '2026-07-01');

-- ----------------------------------------------------------------- operations

insert into public.vendors (id, organisation_id, party_id, name, trade, phone, rate_amount, rate_currency, rate_unit) values
  ('a4000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','b2000000-0000-4000-8000-000000000007','Emeka Obi','Plumbing','+234 807 445 2210',35000,'NGN','visit'),
  ('a4000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a',null,'BrightSpark Electrical','Electrical','+234 802 118 6640',50000,'NGN','visit');

-- closed_at is set in the INSERT, not patched afterwards:
-- work_orders_closed_shape is a plain CHECK and fires immediately, so a closed
-- work order without a closing timestamp never exists even momentarily.
insert into public.work_orders (id, organisation_id, property_id, unit_id, reference, title, description, category, urgency, status, vendor_id, reported_by_party_id, closed_at, close_note) values
  ('a5000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000001','a2000000-0000-4000-8000-000000000001','WO-1041','Kitchen tap leaking','Steady drip from the mixer tap, worse in the morning.','Plumbing','normal','assigned','a4000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000002',null,null),
  ('a5000000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000002','a2000000-0000-4000-8000-000000000003','WO-1042','Generator will not start','Shared generator failed during last outage.','Electrical','high','open','a4000000-0000-4000-8000-000000000002',null,null,null),
  ('a5000000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000003','a2000000-0000-4000-8000-000000000005','WO-1043','Air conditioning service','Annual service due.','HVAC','low','closed',null,null, now() - interval '9 days','Serviced and filters replaced.');

insert into public.applications (id, organisation_id, property_id, unit_id, party_id, status, fee_status, fee_amount, fee_currency, submitted_on) values
  ('a6000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a','f0000000-0000-4000-8000-000000000002','a2000000-0000-4000-8000-000000000004','b2000000-0000-4000-8000-000000000006','submitted','paid',25000,'NGN', now() - interval '3 days');

-- ----------------------------------------------------------------- compliance

insert into public.compliance_tasks (organisation_id, jurisdiction_code, tenancy_id, key, label, help_key, status, due_date) values
  ('d0000000-0000-4000-8000-00000000000a','NG-LA','c2000000-0000-4000-8000-000000000001','agreement_issued','Agreement issued to tenant',null,'done','2025-11-05'),
  ('d0000000-0000-4000-8000-00000000000a','NG-LA','c2000000-0000-4000-8000-000000000001','stamp_duty','Stamp duty paid','stamp_duty','done','2025-11-29'),
  ('d0000000-0000-4000-8000-00000000000a','NG-LA','c2000000-0000-4000-8000-000000000002','stamp_duty','Stamp duty paid','stamp_duty','not_started','2026-02-27'),
  ('d0000000-0000-4000-8000-00000000000a','NG-LA','c2000000-0000-4000-8000-000000000002','lasrera_registration','LASRERA registration submitted',null,'in_progress','2026-02-17');

insert into public.sales_contracts
  (id, organisation_id, property_id, unit_id, buyer_party_id, reference, status,
   price_amount, price_currency, contract_date, completion_target)
values
  ('a5000000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a',
   'f0000000-0000-4000-8000-000000000002', null,
   'b2000000-0000-4000-8000-000000000001',
   'ASH-OFP-2026-001','exchanged',
   145000000, 'NGN', current_date - interval '120 days', current_date + interval '240 days');

insert into public.instalment_plans
  (id, organisation_id, sales_contract_id, deposit_amount, instalment_count,
   frequency, first_due_date, generated_at)
values
  ('a5100000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001', 29000000, 8, 'quarterly',
   current_date - interval '120 days', now());

insert into public.charges
  (id, organisation_id, sales_contract_id, kind, label, amount, currency, due_date)
values
  ('a5200000-0000-4000-8000-000000000000','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','deposit','Deposit',
   29000000,'NGN', current_date - interval '120 days'),
  ('a5200000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','other','Instalment 1 of 8',
   14500000,'NGN', current_date - interval '120 days'),
  ('a5200000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','other','Instalment 2 of 8',
   14500000,'NGN', current_date - interval '30 days'),
  ('a5200000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','other','Instalment 3 of 8',
   14500000,'NGN', current_date + interval '60 days'),
  ('a5200000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','other','Instalment 4 of 8',
   14500000,'NGN', current_date + interval '150 days'),
  ('a5200000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','other','Instalment 5 of 8',
   14500000,'NGN', current_date + interval '240 days'),
  ('a5200000-0000-4000-8000-000000000006','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','other','Instalment 6 of 8',
   14500000,'NGN', current_date + interval '330 days'),
  ('a5200000-0000-4000-8000-000000000007','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','other','Instalment 7 of 8',
   14500000,'NGN', current_date + interval '420 days'),
  ('a5200000-0000-4000-8000-000000000008','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','other','Instalment 8 of 8',
   14500000,'NGN', current_date + interval '510 days');

insert into public.sale_milestones
  (id, organisation_id, sales_contract_id, label, sequence, status, due_date, completed_at, charge_id)
values
  ('a5300000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','Foundation complete',0,'verified',
   current_date - interval '90 days', current_date - interval '95 days',
   'a5200000-0000-4000-8000-000000000001'),
  ('a5300000-0000-4000-8000-000000000002','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','Frame and roofing',1,'complete',
   current_date - interval '20 days', current_date - interval '18 days',
   'a5200000-0000-4000-8000-000000000002'),
  ('a5300000-0000-4000-8000-000000000003','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','Mechanical and electrical first fix',2,'in_progress',
   current_date + interval '60 days', null,
   'a5200000-0000-4000-8000-000000000003'),
  ('a5300000-0000-4000-8000-000000000004','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','Finishes and snagging',3,'pending',
   current_date + interval '180 days', null, null),
  ('a5300000-0000-4000-8000-000000000005','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001','Handover and Governor''s Consent',4,'pending',
   current_date + interval '240 days', null, null);

insert into public.payments
  (id, organisation_id, sales_contract_id, party_id, amount, currency, method, reference, received_on)
values
  ('a5400000-0000-4000-8000-000000000001','d0000000-0000-4000-8000-00000000000a',
   'a5000000-0000-4000-8000-000000000001',
   'b2000000-0000-4000-8000-000000000001', 43500000, 'NGN', 'transfer',
   'ASH-OFP-DEP-001', current_date - interval '118 days');

insert into public.allocations (organisation_id, payment_id, charge_id, amount)
values
  ('d0000000-0000-4000-8000-00000000000a','a5400000-0000-4000-8000-000000000001',
   'a5200000-0000-4000-8000-000000000000', 29000000),
  ('d0000000-0000-4000-8000-00000000000a','a5400000-0000-4000-8000-000000000001',
   'a5200000-0000-4000-8000-000000000001', 14500000);


commit;

-- ----------------------------------------------------------------- check

-- The ledger must agree with itself. If the triggers in 0009 are correct,
-- allocated_amount equals the sum of live allocations for every charge.
do $$
declare
  v_bad integer;
begin
  select count(*) into v_bad
  from public.charges c
  where c.allocated_amount <> coalesce((
    select sum(a.amount) from public.allocations a
    join public.payments p on p.id = a.payment_id
    where a.charge_id = c.id and p.voided_at is null), 0);

  if v_bad > 0 then
    raise exception 'Ledger inconsistent: % charges disagree with their allocations.', v_bad;
  end if;

  raise notice 'Seed complete. Ledger consistent across % charges.',
    (select count(*) from public.charges);
end $$;
