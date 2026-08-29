-- Rentroll — 0023 table privileges for the payment tables
--
-- 0022 created the tables, enabled RLS and wrote the policies, and stopped
-- there. RLS narrows what a role may see; it does not grant the role the right
-- to look. Both are required, and missing the GRANT fails as
-- `42501 insufficient_privilege`, which translatePgError maps to a 404 — so the
-- symptom is an admin being told a record does not exist, with no hint that a
-- privilege is missing.
--
-- Caught by calling the endpoint as an admin. Nothing in the schema itself
-- looks wrong without doing that.

grant select, insert, update on public.organisation_payment_gateways to authenticated;

-- No DELETE. A connection is deactivated rather than removed: `active = false`
-- keeps the credential so an agency pausing collection does not have to
-- re-key it, and keeps the row that a historic payment_intent points at.
-- Deleting the connection behind a settled payment would orphan the record of
-- how that money arrived.

grant select, insert on public.payment_intents to authenticated;

-- Deliberately no UPDATE or DELETE for authenticated, matching 0022's decision
-- to write no UPDATE policy. Settlement runs from the webhook, which is
-- unauthenticated and therefore elevated. Marking your own intent succeeded is
-- exactly the write an attacker would want, and no signed-in caller has it.
