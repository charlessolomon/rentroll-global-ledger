-- =============================================================================
-- Rentroll — 0018 messaging
--
-- Tenant messaging, owner updates, vendor coordination and the applicant's
-- "request more information" reply, as ONE thread model rather than four
-- inboxes. Three things here decide how it behaves:
--
-- A THREAD HANGS OFF A RECORD. Every conversation points at the tenancy,
-- application, work order or property it concerns. That is what makes the
-- history readable two years later ("what did we tell them about the leak?")
-- and what supplies the access rule below without inventing a second one.
--
-- PARTICIPATION IS THE EXTERNAL ACCESS RULE. Layer 2 says external access comes
-- from relationships, not job titles. A tenant reaches a thread because they are
-- a participant in it, full stop — not because they hold a permission, and not
-- because the thread mentions their unit. Adding someone to a thread is
-- therefore a deliberate act with a visible row, which is the point.
--
-- INTERNAL STAFF READ BY SCOPE, NOT BY MEMBERSHIP OF THE THREAD. An agent
-- scoped to two properties sees the threads on those two properties whether or
-- not anyone added them, because covering for a colleague on leave is normal
-- and a thread nobody can find is a complaint waiting to happen. Scope still
-- bounds it: a thread on a third property is absent, not hidden.
--
-- MESSAGES ARE APPEND-ONLY. There is no update policy on public.messages. A
-- record of what was said to a tenant is worth nothing if it can be edited
-- afterwards, and "I never said that" is exactly the dispute this table exists
-- to settle.
-- =============================================================================

create type public.conversation_kind as enum (
  'tenancy', 'application', 'work_order', 'owner', 'property', 'general'
);

create type public.participant_role as enum (
  'staff', 'tenant', 'owner', 'applicant', 'vendor'
);

-- ----------------------------------------------------------------- grants

-- NOTE ON ORDERING: 0007 rebuilds system-preset permissions wholesale, so it
-- must not be re-run after this migration or these two grants would be dropped.
-- New permissions for system presets belong here, in the migration that
-- introduces the feature.
insert into public.role_permissions (role_id, permission)
select r.id, p.permission::public.app_permission
from public.roles r
join (values
  ('admin', 'message.view'),   ('admin', 'message.send'),
  ('manager', 'message.view'), ('manager', 'message.send'),
  ('agent', 'message.view'),   ('agent', 'message.send'),
  -- Finance chases arrears, so it reads and writes the thread on a tenancy.
  ('finance', 'message.view'), ('finance', 'message.send'),
  -- External classes read and write their OWN threads. The permission is not
  -- what grants that — participation is — but without message.view the API's
  -- own gate would refuse them before RLS ever ran.
  ('owner', 'message.view'),   ('owner', 'message.send'),
  ('tenant', 'message.view'),  ('tenant', 'message.send'),
  ('applicant', 'message.view'), ('applicant', 'message.send'),
  ('vendor', 'message.view'),  ('vendor', 'message.send')
  -- 'field' is deliberately absent. A caretaker closes jobs and photographs
  -- them; a direct line to every tenant is a different job.
) as p(role_key, permission) on p.role_key = r.key
where r.organisation_id is null
on conflict (role_id, permission) do nothing;

-- ----------------------------------------------------------------- conversations

create table public.conversations (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,

  kind            public.conversation_kind not null default 'general',
  subject         text not null check (length(btrim(subject)) between 1 and 200),

  -- What the thread is about. property_id is denormalised from whichever of
  -- these is set, because the internal access rule predicates on it and
  -- resolving it through three left joins on every row check is measurably
  -- worse.
  property_id     uuid references public.properties (id) on delete cascade,
  tenancy_id      uuid references public.tenancies (id) on delete cascade,
  application_id  uuid references public.applications (id) on delete cascade,
  work_order_id   uuid references public.work_orders (id) on delete cascade,

  status          text not null default 'open' check (status in ('open', 'closed')),

  -- Denormalised so an inbox sorts without touching the messages table. Kept
  -- true by a trigger, never by application code.
  last_message_at timestamptz,
  last_message_preview text,

  created_by      uuid references public.users (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.conversations is
  'One thread model for tenant messaging, owner updates, vendor coordination '
  'and applicant follow-ups. A thread hangs off the record it concerns, which '
  'is what supplies the access rule and what makes the history findable.';

create index conversations_inbox_idx
  on public.conversations (organisation_id, last_message_at desc nulls last);
create index conversations_property_idx on public.conversations (property_id)
  where property_id is not null;
create index conversations_tenancy_idx on public.conversations (tenancy_id)
  where tenancy_id is not null;
create index conversations_work_order_idx on public.conversations (work_order_id)
  where work_order_id is not null;
create index conversations_application_idx on public.conversations (application_id)
  where application_id is not null;

create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function app_private.set_updated_at();

/**
 * Every subject a conversation points at must belong to the same organisation,
 * and property_id must agree with whichever subject supplied it.
 *
 * The generic assert_child_organisation cannot do this job: it takes exactly
 * one parent column and raises when that column is null, while a conversation
 * has four optional subjects and may legitimately have none. The denormalised
 * property_id is what the access rule predicates on, so a row where it
 * disagrees with the tenancy it names would be a thread visible to the wrong
 * scope — the one failure this table must not have.
 */
create or replace function app_private.assert_conversation_subjects()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org      uuid;
  v_property uuid;
begin
  if new.tenancy_id is not null then
    select t.organisation_id, t.property_id into v_org, v_property
      from public.tenancies t where t.id = new.tenancy_id;
    if v_org is distinct from new.organisation_id then
      raise exception 'Tenancy % belongs to another organisation.', new.tenancy_id
        using errcode = '23514';
    end if;
    new.property_id := coalesce(new.property_id, v_property);
    if new.property_id is distinct from v_property then
      raise exception 'property_id does not match tenancy %.', new.tenancy_id
        using errcode = '23514';
    end if;
  end if;

  if new.application_id is not null then
    select a.organisation_id, a.property_id into v_org, v_property
      from public.applications a where a.id = new.application_id;
    if v_org is distinct from new.organisation_id then
      raise exception 'Application % belongs to another organisation.', new.application_id
        using errcode = '23514';
    end if;
    new.property_id := coalesce(new.property_id, v_property);
    if new.property_id is distinct from v_property then
      raise exception 'property_id does not match application %.', new.application_id
        using errcode = '23514';
    end if;
  end if;

  if new.work_order_id is not null then
    select w.organisation_id, w.property_id into v_org, v_property
      from public.work_orders w where w.id = new.work_order_id;
    if v_org is distinct from new.organisation_id then
      raise exception 'Work order % belongs to another organisation.', new.work_order_id
        using errcode = '23514';
    end if;
    new.property_id := coalesce(new.property_id, v_property);
    if new.property_id is distinct from v_property then
      raise exception 'property_id does not match work order %.', new.work_order_id
        using errcode = '23514';
    end if;
  end if;

  if new.property_id is not null then
    select p.organisation_id into v_org
      from public.properties p where p.id = new.property_id;
    if v_org is distinct from new.organisation_id then
      raise exception 'Property % belongs to another organisation.', new.property_id
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

create trigger conversations_subject_check
  before insert or update on public.conversations
  for each row execute function app_private.assert_conversation_subjects();

-- ----------------------------------------------------------------- participants

create table public.conversation_participants (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,

  -- Exactly one of these. A staff member is a user; a tenant, owner, applicant
  -- or vendor is a party, and may have no login at all.
  user_id         uuid references public.users (id) on delete cascade,
  party_id        uuid references public.parties (id) on delete cascade,

  role            public.participant_role not null,
  last_read_at    timestamptz,
  muted           boolean not null default false,

  created_at      timestamptz not null default now(),

  constraint conversation_participants_one_identity
    check (num_nonnulls(user_id, party_id) = 1)
);

comment on column public.conversation_participants.last_read_at is
  'Drives the unread count. Per participant, so an agent marking a thread read '
  'does not mark it read for the tenant — the two are answering each other.';

-- Partial uniques rather than one constraint over a coalesce: a person may
-- appear once as a user and once as a party only if they are genuinely both,
-- and in practice they are not.
create unique index conversation_participants_user_unique
  on public.conversation_participants (conversation_id, user_id) where user_id is not null;
create unique index conversation_participants_party_unique
  on public.conversation_participants (conversation_id, party_id) where party_id is not null;
create index conversation_participants_user_idx
  on public.conversation_participants (user_id) where user_id is not null;
create index conversation_participants_party_idx
  on public.conversation_participants (party_id) where party_id is not null;

create constraint trigger conversation_participants_organisation_check
  after insert or update of organisation_id, conversation_id on public.conversation_participants
  deferrable initially immediate
  for each row execute function app_private.assert_child_organisation('conversation_id', 'conversations');

-- ----------------------------------------------------------------- messages

create table public.messages (
  id              uuid primary key default extensions.gen_random_uuid(),
  organisation_id uuid not null references public.organisations (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,

  body            text not null check (length(btrim(body)) between 1 and 8000),

  -- Who said it. A staff message has a user; a tenant replying through the
  -- portal has a party. A system note has neither.
  author_user_id  uuid references public.users (id) on delete set null,
  author_party_id uuid references public.parties (id) on delete set null,
  system_note     boolean not null default false,

  -- How it left the building. in_app is the thread itself; the others record
  -- that a copy was also pushed to a real channel.
  channel         public.notification_channel not null default 'in_app',

  -- Set when the text started as an AI draft. Together with
  -- ai_drafts.edited_before_send this is the whole provenance chain: what was
  -- generated, whether a person changed it, and what actually went out.
  ai_draft_id     uuid references public.ai_drafts (id) on delete set null,

  attachment_paths text[] not null default '{}',

  created_at      timestamptz not null default now(),

  constraint messages_author_shape
    check (system_note or num_nonnulls(author_user_id, author_party_id) = 1)
);

comment on table public.messages is
  'APPEND-ONLY. There is deliberately no update policy: a record of what was '
  'said to a tenant is worth nothing if it can be rewritten afterwards.';

create index messages_conversation_idx on public.messages (conversation_id, created_at);

create constraint trigger messages_organisation_check
  after insert or update of organisation_id, conversation_id on public.messages
  deferrable initially immediate
  for each row execute function app_private.assert_child_organisation('conversation_id', 'conversations');

create trigger messages_audit
  after insert or update or delete on public.messages
  for each row execute function app_private.audit_row('{}', 'Message');

-- Keeps the inbox ordering column true. In a trigger rather than in the API
-- because two code paths write messages — staff and portal — and a
-- denormalised column maintained in one of them is a bug waiting for the
-- other.
create or replace function app_private.touch_conversation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.conversations
     set last_message_at = new.created_at,
         last_message_preview = left(new.body, 160),
         updated_at = now()
   where id = new.conversation_id;
  return new;
end;
$$;

create trigger messages_touch_conversation
  after insert on public.messages
  for each row execute function app_private.touch_conversation();

-- ----------------------------------------------------------------- access

/**
 * Is the caller a participant in this thread?
 *
 * Covers both identities: their user id if they are staff, and their party id
 * in this organisation if they are a tenant, owner, applicant or vendor. One
 * function so that every policy below asks the question the same way.
 */
create or replace function app_private.in_conversation(p_conversation_id uuid, p_organisation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.conversation_participants cp
    where cp.conversation_id = p_conversation_id
      and (
        cp.user_id = app_private.current_user_id()
        or cp.party_id = app_private.party_id_in(p_organisation_id)
      )
  );
$$;

comment on function app_private.in_conversation(uuid, uuid) is
  'Access-control layer 2 for messaging. External access comes from the '
  'relationship — being in the thread — never from a job title.';

grant execute on function app_private.in_conversation(uuid, uuid)
  to authenticated, service_role;

/**
 * May the caller reach this thread at all?
 *
 * Internal staff reach it through property scope, so a colleague can pick up a
 * thread without being added to it. External users reach it only by
 * participating. A thread with no property — a general organisation-wide
 * announcement — is reachable by internal staff with the permission, since
 * there is no property to scope it by.
 */
create or replace function app_private.conversation_visible(
  p_conversation_id uuid,
  p_organisation_id uuid,
  p_property_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    app_private.organisation_visible(p_organisation_id)
    and (
      (
        app_private.is_internal(p_organisation_id)
        and app_private.has_permission(p_organisation_id, 'message.view')
        and (
          p_property_id is null
          or app_private.can_reach_property(p_organisation_id, p_property_id)
        )
      )
      or app_private.in_conversation(p_conversation_id, p_organisation_id)
    );
$$;

grant execute on function app_private.conversation_visible(uuid, uuid, uuid)
  to authenticated, service_role;

-- ----------------------------------------------------------------- RLS

alter table public.conversations              enable row level security;
alter table public.conversations              force  row level security;
alter table public.conversation_participants  enable row level security;
alter table public.conversation_participants  force  row level security;
alter table public.messages                   enable row level security;
alter table public.messages                   force  row level security;

create policy conversations_select on public.conversations
  for select to authenticated
  using (
    (select app_private.conversation_visible(
      conversations.id, conversations.organisation_id, conversations.property_id))
  );

-- Only internal staff open a thread. A tenant with a problem reports it
-- through the portal, which creates a work order and its thread together —
-- letting an external user create arbitrary conversations would be an
-- unmoderated inbound channel with no record of what it concerns.
create policy conversations_insert on public.conversations
  for insert to authenticated
  with check (
    (select app_private.is_internal(conversations.organisation_id))
    and (select app_private.has_permission(conversations.organisation_id, 'message.send'))
    and (
      conversations.property_id is null
      or (select app_private.can_reach_property(
            conversations.organisation_id, conversations.property_id))
    )
  );

create policy conversations_update on public.conversations
  for update to authenticated
  using (
    (select app_private.is_internal(conversations.organisation_id))
    and (select app_private.has_permission(conversations.organisation_id, 'message.send'))
    and (
      conversations.property_id is null
      or (select app_private.can_reach_property(
            conversations.organisation_id, conversations.property_id))
    )
  )
  with check (
    (select app_private.is_internal(conversations.organisation_id))
    and (select app_private.has_permission(conversations.organisation_id, 'message.send'))
  );

create policy conversation_participants_select on public.conversation_participants
  for select to authenticated
  using (
    (select app_private.conversation_visible(
      conversation_participants.conversation_id,
      conversation_participants.organisation_id,
      (select c.property_id from public.conversations c
        where c.id = conversation_participants.conversation_id)))
  );

create policy conversation_participants_write on public.conversation_participants
  for all to authenticated
  using (
    (select app_private.is_internal(conversation_participants.organisation_id))
    and (select app_private.has_permission(
          conversation_participants.organisation_id, 'message.send'))
  )
  with check (
    (select app_private.is_internal(conversation_participants.organisation_id))
    and (select app_private.has_permission(
          conversation_participants.organisation_id, 'message.send'))
  );

-- A participant may mark their OWN row read. Nobody marks anyone else's.
create policy conversation_participants_mark_read on public.conversation_participants
  for update to authenticated
  using (
    conversation_participants.user_id = (select app_private.current_user_id())
    or conversation_participants.party_id =
       (select app_private.party_id_in(conversation_participants.organisation_id))
  )
  with check (
    conversation_participants.user_id = (select app_private.current_user_id())
    or conversation_participants.party_id =
       (select app_private.party_id_in(conversation_participants.organisation_id))
  );

create policy messages_select on public.messages
  for select to authenticated
  using (
    (select app_private.conversation_visible(
      messages.conversation_id,
      messages.organisation_id,
      (select c.property_id from public.conversations c where c.id = messages.conversation_id)))
  );

/**
 * Writing a message.
 *
 * The author must be the caller. Without the second half of this check a tenant
 * could post a message attributed to their agent inside a thread they are
 * legitimately part of — which is a forgery in a record that exists to settle
 * disputes.
 *
 * `system_note` is not writable from here at all: it has no true branch in this
 * policy, so a system note can only be written by the service through an
 * elevated path, which is where they actually originate.
 */
create policy messages_insert on public.messages
  for insert to authenticated
  with check (
    (select app_private.has_permission(messages.organisation_id, 'message.send'))
    and (select app_private.conversation_visible(
          messages.conversation_id,
          messages.organisation_id,
          (select c.property_id from public.conversations c
            where c.id = messages.conversation_id)))
    and not messages.system_note
    and (
      messages.author_user_id = (select app_private.current_user_id())
      or messages.author_party_id =
         (select app_private.party_id_in(messages.organisation_id))
    )
    and exists (
      select 1 from public.conversations c
      where c.id = messages.conversation_id and c.status = 'open'
    )
  );

-- No update policy and no delete policy on public.messages. This is deliberate
-- and is the append-only guarantee.

grant select, insert, update on public.conversations to authenticated;
grant select, insert, update, delete on public.conversation_participants to authenticated;
grant select, insert on public.messages to authenticated;
