-- =============================================================================
-- Rentroll — 0016 the public application form
--
-- The form is reachable without a login, which the schema has to account for in
-- two places.
--
-- 1. A RESUME TOKEN.
--
--    The spec requires the form to save progress and survive a bad connection,
--    which means an applicant must be able to come back — possibly on another
--    device — and continue. They have no account, so there is nothing to log in
--    to; the token IS the credential.
--
--    It is a separate random value rather than the application's id, because
--    the id appears in URLs, logs and support conversations. If the id were the
--    credential, quoting it would hand over the application.
--
-- 2. ONE PERSON PER EMAIL, PER ORGANISATION.
--
--    ONE PERSON RECORD THROUGHOUT is the rule, and the public form is where it
--    is most easily broken: the same person applying for a second unit must not
--    become a second party row that has to be reconciled later. `parties`
--    already has a uniqueness index for user_id; this adds the equivalent for
--    the email, which is all an applicant has before they have an account.
-- =============================================================================

-- ----------------------------------------------------------------- resume token

alter table public.applications
  add column resume_token text not null
    default encode(extensions.gen_random_bytes(24), 'hex');

comment on column public.applications.resume_token is
  'The applicant''s only credential. Unguessable, scoped to one application, and '
  'deliberately NOT derived from the id — the id is quoted in URLs and support '
  'threads, and must not double as an access token.';

-- A partial index: only unfinished applications are ever resumed, and this is
-- the exact lookup the public PATCH performs.
create unique index applications_resume_token_idx
  on public.applications (resume_token)
  where status = 'incomplete';

-- ----------------------------------------------------------------- one person per email
--
-- Partial, because email is nullable on parties — `parties_contactable` allows a
-- person to be reachable by phone alone, and several such rows must remain
-- possible. Only rows that actually carry an email are constrained.
--
-- citext, so Ada@example.com and ada@example.com are the same applicant rather
-- than two people the agent has to notice and merge.

create unique index parties_email_unique
  on public.parties (organisation_id, email)
  where email is not null;

comment on index public.parties_email_unique is
  'ONE PERSON RECORD THROUGHOUT. The public form matches a returning applicant '
  'on this, so applying for a second unit advances the same person rather than '
  'creating a duplicate to reconcile at approval time.';
