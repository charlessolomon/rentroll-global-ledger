-- =============================================================================
-- Rentroll — 0019 stop the messaging write policy from widening read access
--
-- THE SAME BUG AS 0013, REINTRODUCED. `conversation_participants_write` was
-- declared `FOR ALL`. In Postgres that includes SELECT, and multiple permissive
-- policies are OR'd together — so the write policy was also a second, far more
-- generous read policy sitting beside `conversation_participants_select`.
--
-- The effect is a real leak, not untidiness. The select policy routes through
-- `conversation_visible`, which honours property scope and the participant
-- relationship. The write policy asks only "are you internal staff with
-- message.send?" — so ANY such member could read the participant list of every
-- conversation in the organisation, including ones about properties outside
-- their scope, and see which tenants and staff are talking to whom.
--
-- The fix is 0013's: explicit INSERT, UPDATE and DELETE policies carrying the
-- same expression, leaving SELECT to the policy that actually checks
-- visibility. The regression test in rls.test.ts asserts no policy in `public`
-- is `FOR ALL`, which is what caught this.
-- =============================================================================

drop policy conversation_participants_write on public.conversation_participants;

create policy conversation_participants_write_insert on public.conversation_participants
  for insert to authenticated
  with check (
    (select app_private.is_internal(conversation_participants.organisation_id))
    and (select app_private.has_permission(
           conversation_participants.organisation_id, 'message.send'::app_permission))
  );

create policy conversation_participants_write_update on public.conversation_participants
  for update to authenticated
  using (
    (select app_private.is_internal(conversation_participants.organisation_id))
    and (select app_private.has_permission(
           conversation_participants.organisation_id, 'message.send'::app_permission))
  )
  with check (
    (select app_private.is_internal(conversation_participants.organisation_id))
    and (select app_private.has_permission(
           conversation_participants.organisation_id, 'message.send'::app_permission))
  );

create policy conversation_participants_write_delete on public.conversation_participants
  for delete to authenticated
  using (
    (select app_private.is_internal(conversation_participants.organisation_id))
    and (select app_private.has_permission(
           conversation_participants.organisation_id, 'message.send'::app_permission))
  );
