create table public.income_provider_users (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  party_id        uuid not null references public.parties (id) on delete cascade,

  provider        text not null check (provider in ('plaid', 'mock')),
  provider_user_id text not null check (length(btrim(provider_user_id)) between 1 and 200),

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),

  constraint income_provider_users_once unique (provider, party_id)
);

comment on table public.income_provider_users is
  'The identifier the income provider knows a person by. Plaid permits one user '
  'per client_user_id, so a second application from the same party must reuse '
  'the first user rather than create another. It is keyed by PARTY for that '
  'reason, not by application.';
comment on column public.income_provider_users.provider_user_id is
  'Plaid''s user_id from /user/create. It is read back from here and never '
  'accepted from the browser: the client could otherwise name somebody else''s '
  'user and read their income.';

create index income_provider_users_lookup_idx
  on public.income_provider_users (provider, provider_user_id);

create trigger income_provider_users_set_updated_at
  before update on public.income_provider_users
  for each row execute function app_private.set_updated_at();

alter table public.income_provider_users enable row level security;
alter table public.income_provider_users force row level security;

create policy income_provider_users_select on public.income_provider_users
  for select to authenticated
  using (
    (select app_private.organisation_visible(income_provider_users.organisation_id))
    and (select app_private.has_permission(income_provider_users.organisation_id,
                                           'application.review'))
  );

grant select on public.income_provider_users to authenticated;

alter table public.income_verifications
  add column provider_user_id text,
  add column days_requested integer check (days_requested between 1 and 731);

comment on column public.income_verifications.provider_user_id is
  'The provider user this figure was read for, copied at the time of the check '
  'so the record still makes sense if the mapping is later removed.';
comment on column public.income_verifications.days_requested is
  'How many days of bank history the figure was derived from. Plaid reports a '
  'TOTAL over that window, not a monthly figure, so without this the stored '
  'amount cannot be audited.';
