-- =============================================================================
-- Rentroll — 0024 the application contact confirmation code
--
-- WHY THIS TABLE EXISTS.
--
-- The spec requires the public form to confirm contact details with a code sent
-- by email or WhatsApp before the application proper begins. That step was
-- never built, and its absence was not a cosmetic gap — it was the only thing
-- that would have stopped `POST /public/apply/:slug/start` treating "knows the
-- email address" as proof of identity.
--
-- Concretely, before this migration: anyone holding a property's PUBLIC slug
-- (it is printed on the property page and meant to be shared) who also guessed
-- an applicant's email was handed back that applicant's saved answers — income,
-- employer, previous landlord, household — together with their resume token,
-- which is write access to the application an agent later decides on.
--
-- So the code is not a formality. It is the applicant's proof that they control
-- the address, and nothing about an application may be created or returned
-- before it is presented.
--
-- WHY A SEPARATE TABLE RATHER THAN COLUMNS ON `applications`.
--
-- The check has to happen BEFORE an application exists, otherwise requesting a
-- code would itself create the row an attacker is fishing for and the hole
-- would simply move. Keying on (property, email) lets a code be issued for a
-- person who has no party row, no application and no account.
--
-- WHAT IS DELIBERATELY NOT STORED.
--
-- Never the code. Only a SHA-256 hash of it, exactly as a password would be
-- treated — a leaked backup of this table must not let anyone resume a stranger's
-- application. Nothing here is shown to staff and nothing is returned over HTTP.
-- =============================================================================

create table public.application_contact_codes (
  id              uuid primary key default extensions.gen_random_uuid(),

  -- Both taken from the SLUG lookup, server-side. A caller cannot name either,
  -- which is the same rule the rest of the public surface follows.
  organisation_id uuid not null references public.organisations (id) on delete restrict,
  property_id     uuid not null references public.properties (id) on delete cascade,

  -- The address the code was sent to, and the channel it went by. Lower-cased
  -- on write so Ada@example.com and ada@example.com are one applicant, matching
  -- `parties_email_unique`.
  email           text not null,
  channel         text not null default 'email',

  -- SHA-256 of the code. Never the code itself.
  code_hash       text not null,

  -- Short-lived by design: a confirmation code that is valid for a day is a
  -- password with a bad memory.
  expires_at      timestamptz not null,

  -- Bounded guessing. Six digits is a million possibilities, which is ample
  -- against five attempts and useless without a ceiling.
  attempts        smallint not null default 0,

  consumed_at     timestamptz,
  created_at      timestamptz not null default now(),

  constraint application_contact_codes_channel
    check (channel in ('email', 'whatsapp')),
  constraint application_contact_codes_attempts
    check (attempts >= 0 and attempts <= 5),
  constraint application_contact_codes_email_lower
    check (email = lower(email))
);

comment on table public.application_contact_codes is
  'Confirmation codes for the public application form. One live code per '
  'property and email address. Holds a hash, never the code, and is never '
  'exposed over HTTP in either direction.';

-- One live code per person per property. Re-requesting REPLACES rather than
-- accumulating, so a mailbox full of old codes cannot be worked through and the
-- attempt ceiling cannot be reset by asking again.
create unique index application_contact_codes_property_email_idx
  on public.application_contact_codes (property_id, email);

-- The expiry sweep's index. Codes are deleted rather than kept: a consumed or
-- expired code has no evidential value, and the row still carries the email of
-- someone who may never have applied.
create index application_contact_codes_expires_idx
  on public.application_contact_codes (expires_at);

-- --------------------------------------------------------------------- RLS
--
-- Enabled AND forced, like every other table here. There is no policy, and
-- that is deliberate: no role reaches this table through RLS at all.
--
-- The public form has no JWT, so it already runs elevated and is the only
-- reader or writer. Staff have no business reading confirmation codes, and
-- writing one would be issuing a credential to somebody else's mailbox. A
-- table with RLS forced and no policy denies everyone, which is exactly the
-- intent — the absence of a policy here is the access rule, not an oversight.

alter table public.application_contact_codes enable row level security;
alter table public.application_contact_codes force row level security;

comment on index public.application_contact_codes_property_email_idx is
  'One live code per applicant per property. Requesting another replaces it, so '
  'the attempt ceiling cannot be reset by simply asking for a fresh code.';
