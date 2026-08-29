-- Rentroll — 0022 online payment collection
--
-- THE AGENCY'S ACCOUNT, NOT OURS.
--
-- Each organisation connects its own Stripe or Paystack account and money
-- settles directly to them. This platform never holds a balance and never
-- remits, which is what keeps it out of money transmission — a state-by-state
-- licensing regime in the USA, not a paperwork detail.
--
-- Two tables. `organisation_payment_gateways` is the connection; it holds
-- credentials that belong to somebody else, so they are stored ENCRYPTED and
-- the plaintext never exists in this database. `payment_intents` is one
-- attempted collection, and it is the idempotency record that stops a replayed
-- webhook crediting a tenant twice.

-- ---------------------------------------------------------------- connections

create table public.organisation_payment_gateways (
  id               uuid primary key default extensions.gen_random_uuid(),
  organisation_id  uuid not null references public.organisations (id) on delete restrict,

  gateway          text not null check (gateway in ('stripe', 'paystack')),

  -- AES-256-GCM, keyed by SECRETS_ENCRYPTION_KEY and bound to the
  -- organisation id as additional authenticated data. Moving a ciphertext to
  -- another organisation's row makes it fail to decrypt, so a write primitive
  -- cannot redirect one agency's collections into another's account.
  secret_key_encrypted     text not null,
  webhook_secret_encrypted text not null,

  -- Last four characters only. Enough for an admin to tell two connected
  -- accounts apart on a settings screen, useless to anyone reading over a
  -- shoulder.
  secret_key_hint  text not null,

  -- A connection can be turned off without being deleted, so an agency
  -- pausing collection does not lose the credential and re-key it.
  active           boolean not null default true,

  connected_by     uuid references public.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),

  -- One connection per provider per organisation. Two live Stripe accounts
  -- would make "which one settles this?" ambiguous at the moment it matters.
  constraint organisation_payment_gateways_unique unique (organisation_id, gateway)
);

comment on table public.organisation_payment_gateways is
  'An organisation''s OWN payment gateway account. Funds settle to the agency; '
  'this platform never holds or remits money and is therefore not a money '
  'transmitter. Credentials are encrypted at rest with a key held by the API '
  'and not by the database.';
comment on column public.organisation_payment_gateways.secret_key_encrypted is
  'AES-256-GCM ciphertext, v1.<iv>.<tag>.<data> base64url, with the '
  'organisation id bound as AAD. Never decrypt outside lib/secrets.ts.';

create index organisation_payment_gateways_org_idx
  on public.organisation_payment_gateways (organisation_id);

create trigger organisation_payment_gateways_set_updated_at
  before update on public.organisation_payment_gateways
  for each row execute function app_private.set_updated_at();

-- -------------------------------------------------------------------- intents

create type public.payment_intent_state as enum (
  'created',    -- redirect issued, payer has not finished
  'succeeded',  -- provider confirmed, ledger written
  'failed',     -- provider confirmed a failure
  'abandoned'   -- expired without a terminal event
);

create table public.payment_intents (
  id               uuid primary key default extensions.gen_random_uuid(),
  organisation_id  uuid not null references public.organisations (id) on delete restrict,
  tenancy_id       uuid not null references public.tenancies (id) on delete restrict,
  party_id         uuid not null references public.parties (id) on delete restrict,

  gateway          text not null check (gateway in ('stripe', 'paystack')),

  -- OUR reference, handed to the provider and returned on the webhook. This is
  -- what ties an event to a tenancy without trusting anything the browser said.
  reference        text not null,
  provider_reference text,

  -- Minor units. The ledger stores decimal strings; a gateway prices in kobo
  -- and cents, and converting in one place stops the two drifting.
  amount_minor     bigint not null check (amount_minor > 0),
  currency         public.currency_code not null,

  state            public.payment_intent_state not null default 'created',

  -- Set when the ledger row is written. Its presence is what makes settlement
  -- idempotent: a replayed webhook finds it already set and does nothing.
  payment_id       uuid references public.payments (id) on delete set null,

  last_error       text,
  created_by       uuid references public.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  settled_at       timestamptz,

  -- THE IDEMPOTENCY GUARANTEE. A provider retries a webhook until it gets a
  -- 200, and a captured event can be replayed deliberately. Our reference is
  -- unique, so a second event for the same collection resolves to the same row
  -- and the settled_at/payment_id check refuses to write a second payment.
  constraint payment_intents_reference_unique unique (reference),

  -- A succeeded intent must have produced a ledger row, and a ledger row must
  -- not exist for one that has not succeeded. Enforced here rather than in the
  -- API because a payment that exists with no intent behind it, or an intent
  -- marked paid with no payment, are both states nobody would notice.
  constraint payment_intents_settled_shape check (
    (state = 'succeeded' and payment_id is not null and settled_at is not null)
    or (state <> 'succeeded' and payment_id is null)
  )
);

comment on table public.payment_intents is
  'One attempted online collection. The unique reference is the idempotency '
  'key: a webhook replayed by the provider, or by an attacker, resolves to the '
  'same row and cannot credit a tenant twice.';
comment on column public.payment_intents.reference is
  'Generated by us, sent to the provider, returned on the webhook. The only '
  'trusted link between a provider event and a tenancy — a browser redirect '
  'claiming success is never trusted.';

create index payment_intents_org_idx on public.payment_intents (organisation_id);
create index payment_intents_tenancy_idx on public.payment_intents (tenancy_id);
-- Finding stale 'created' intents to abandon.
create index payment_intents_open_idx on public.payment_intents (state, created_at)
  where state = 'created';

create trigger payment_intents_set_updated_at
  before update on public.payment_intents
  for each row execute function app_private.set_updated_at();

-- ------------------------------------------------------------------ the ledger

-- Which intent produced a payment, for the payments that came in online. Null
-- for every manually recorded payment, which remains the common case.
alter table public.payments
  add column if not exists payment_intent_id uuid
    references public.payment_intents (id) on delete set null;

comment on column public.payments.payment_intent_id is
  'Set when the payment arrived through an online collection. Null for money '
  'recorded by hand, which is still how most Nigerian rent arrives.';

-- --------------------------------------------------------------------- policies

alter table public.organisation_payment_gateways enable row level security;
alter table public.organisation_payment_gateways force row level security;
alter table public.payment_intents enable row level security;
alter table public.payment_intents force row level security;

-- CREDENTIALS ARE NOT READABLE BY MEMBERS AT LARGE.
--
-- Even encrypted, the ciphertext should not be selectable by every member: it
-- is the input to an offline attack if the key ever leaks. Only org.settings —
-- which also requires a second factor at the API — reaches this table.
--
-- Split by command rather than FOR ALL. `FOR ALL` includes SELECT, and
-- permissive policies are OR'd, so a write policy declared FOR ALL silently
-- becomes a second and far more generous read policy. That exact mistake is
-- what migration 0013 existed to undo; it is not being reintroduced here.
create policy organisation_payment_gateways_select on public.organisation_payment_gateways
  for select to authenticated
  using (
    (select app_private.has_permission(
       organisation_payment_gateways.organisation_id, 'org.settings'))
  );

create policy organisation_payment_gateways_insert on public.organisation_payment_gateways
  for insert to authenticated
  with check (
    (select app_private.has_permission(
       organisation_payment_gateways.organisation_id, 'org.settings'))
  );

create policy organisation_payment_gateways_update on public.organisation_payment_gateways
  for update to authenticated
  using (
    (select app_private.has_permission(
       organisation_payment_gateways.organisation_id, 'org.settings'))
  )
  with check (
    (select app_private.has_permission(
       organisation_payment_gateways.organisation_id, 'org.settings'))
  );

-- A TENANT MUST SEE THEIR OWN COLLECTIONS, because "did my payment go
-- through?" is the question this feature creates. Staff see the
-- organisation's, subject to the same permission as any other money read.
create policy payment_intents_select on public.payment_intents
  for select to authenticated
  using (
    (select app_private.organisation_visible(payment_intents.organisation_id))
    and (
      (select app_private.has_permission(payment_intents.organisation_id, 'payment.view'))
      or payment_intents.party_id
         = (select app_private.party_id_in(payment_intents.organisation_id))
    )
  );

-- A tenant may start a collection against their OWN tenancy; staff may start
-- one on their behalf.
create policy payment_intents_insert on public.payment_intents
  for insert to authenticated
  with check (
    (select app_private.organisation_visible(payment_intents.organisation_id))
    and (
      (select app_private.has_permission(payment_intents.organisation_id, 'payment.record'))
      or payment_intents.party_id
         = (select app_private.party_id_in(payment_intents.organisation_id))
    )
  );

-- Deliberately no UPDATE policy for anyone.
--
-- Settlement runs from the webhook, which is unauthenticated and therefore
-- elevated — it has no user to be. Leaving UPDATE unpolicied means no
-- authenticated caller can mark their own intent succeeded, which is exactly
-- the write an attacker would want.
