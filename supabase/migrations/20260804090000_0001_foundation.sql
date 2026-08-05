-- =============================================================================
-- Rentroll — 0001 foundation
--
-- Schemas, extensions, shared enumerations, the money representation and the
-- triggers every later migration relies on.
--
-- CONVENTIONS ESTABLISHED HERE, ENFORCED EVERYWHERE AFTER
--
--   1. Tables live in `public` so PostgREST can serve authenticated reads.
--      Helpers that RLS depends on live in `app_private`, which is never
--      exposed through the API.
--
--   2. Every tenant-owned table carries `organisation_id uuid not null` and
--      has RLS enabled AND forced. No exceptions, including for the table
--      owner.
--
--   3. Money is never a float and never a single column. It is always a pair:
--        <thing>_amount    public.money_amount   -- numeric(20,4)
--        <thing>_currency  public.currency_code
--      Converted figures additionally carry <thing>_fx_rate / <thing>_fx_date
--      so no converted number can ever be displayed rate-less.
--
--   4. Anything that varies by place is a ROW with an effective range, never a
--      constant. Records produced by such a rule pin the exact rule version
--      that produced them.
-- =============================================================================

-- ----------------------------------------------------------------- schemas

create schema if not exists app_private;

comment on schema app_private is
  'Internal routines: RLS predicate helpers and privileged domain operations. '
  'Deliberately excluded from the PostgREST schema list so nothing here is '
  'reachable as an RPC endpoint.';

-- Callable, but nothing inside is selectable or creatable by API roles.
grant usage on schema app_private to authenticated, anon, service_role;
revoke create on schema app_private from public;

-- ----------------------------------------------------------------- extensions

create extension if not exists pgcrypto with schema extensions;
create extension if not exists btree_gist with schema extensions;
create extension if not exists citext with schema extensions;

-- ----------------------------------------------------------------- money

create domain public.money_amount as numeric(20, 4);

comment on domain public.money_amount is
  'Exact decimal. numeric(20,4) holds NGN in whole naira and USD to the cent '
  'with four places of headroom for percentage-derived fees, without ever '
  'introducing binary floating point into the ledger.';

create domain public.fx_rate as numeric(20, 8) check (value > 0);

comment on domain public.fx_rate is
  'Units of the quote currency per one unit of the base currency. Always '
  'stored beside the date it was observed.';

create type public.currency_code as enum ('NGN', 'USD');

comment on type public.currency_code is
  'Closed set. Adding a currency is a deliberate migration because money '
  'formatting rules in the client are keyed on it.';

create type public.country_code as enum ('NG', 'US');

-- ----------------------------------------------------------------- domain enums

create type public.rent_cycle as enum ('annual', 'biannual', 'quarterly', 'monthly');

comment on type public.rent_cycle is
  'Rent is an amount PLUS a cycle. Annual rent paid a year in advance is '
  'normal in Nigeria; nothing in this database may assume monthly.';

create type public.user_class as enum ('INTERNAL', 'EXTERNAL');

comment on type public.user_class is
  'Access-control layer 2. INTERNAL is staff. EXTERNAL access derives from a '
  'relationship (ownership, tenancy, work-order assignment), never from a job '
  'title.';

create type public.app_permission as enum (
  'property.view',
  'property.create',
  'property.edit',
  'unit.edit',
  'tenancy.view',
  'tenancy.create',
  'tenancy.approve',
  'payment.view',
  'payment.record',
  'payment.void',
  'statement.view',
  'statement.send',
  'application.view',
  'application.review',
  'workorder.view',
  'workorder.close',
  'inspection.record',
  'document.view',
  'document.send',
  'user.invite',
  'fee_rules.edit',
  'org.settings',
  'ai.use',
  'audit.view'
);

comment on type public.app_permission is
  'Access-control layer 3, as verb.object strings. Mirrors the Permission '
  'union in src/types/index.ts exactly; the two must be changed together.';

create type public.fee_basis as enum ('percent_of_rent', 'fixed', 'months_of_rent');

create type public.fee_payer as enum ('tenant', 'owner');

create type public.deadline_anchor as enum ('signing', 'move_out', 'due_date');

create type public.document_type_key as enum (
  'tenancy_agreement',
  'lease',
  'receipt',
  'owner_statement',
  'application_form',
  'notice',
  'certificate_of_occupancy',
  'governors_consent',
  'broker_licence',
  'registration_pack'
);

-- ----------------------------------------------------------------- triggers

create or replace function app_private.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

comment on function app_private.set_updated_at() is
  'Row-level updated_at maintenance. Attached by every table that has the '
  'column so application code can never forget to bump it.';

-- Blocks UPDATE and DELETE at the row level. Used by append-only tables, in
-- addition to revoking the privileges, so that even a SECURITY DEFINER routine
-- or the table owner cannot rewrite history by accident.
create or replace function app_private.reject_mutation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  raise exception
    'Table %.% is append-only; % is not permitted.',
    tg_table_schema, tg_table_name, tg_op
    using errcode = '42501';
end;
$$;

comment on function app_private.reject_mutation() is
  'Append-only guard for the audit trail and other immutable records.';

-- ----------------------------------------------------------------- api posture

-- PostgREST must never hand out rows to unauthenticated callers by default.
-- Public surfaces (the application form) are opened explicitly, table by table,
-- in the stage that introduces them.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on tables from authenticated;
