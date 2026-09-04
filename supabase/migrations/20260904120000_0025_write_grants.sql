-- =============================================================================
-- Rentroll — 0025 write grants for the tables invitations and settings touch
--
-- A ROW LEVEL SECURITY POLICY IS NOT A GRANT, AND A POLICY WITHOUT ITS GRANT IS
-- DEAD CODE.
--
-- 0006 and 0013 wrote write policies for memberships, organisations and
-- organisation_licences, each gated on a permission:
--
--   memberships_write_insert / _update / _delete   user.invite
--   organisations_write                            org.settings
--   organisation_licences_write                    org.settings
--
-- but 0002 granted `authenticated` SELECT on those tables and nothing else.
-- Postgres checks the table privilege BEFORE it evaluates any policy, so every
-- one of those writes was refused with 42501 (insufficient_privilege) and the
-- policies were never reached.
--
-- The symptom was not an authorisation error. lib/errors.ts translates 42501
-- to `not_found`, deliberately, so that a caller cannot map an organisation's
-- existence by probing it — which meant three shipped admin features failed as
-- an unexplained 404:
--
--   PATCH /v1/organisations/:id            editing name, logo, brand colour,
--                                          support email and phone
--   PUT   /v1/organisations/:id/licences   recording LASRERA registration
--   POST  /v1/organisations/:id/members    inviting anyone into the product
--
-- The permission model was correct throughout. Only the grant was missing.
--
-- NOTHING HERE WIDENS ACCESS. RLS is enabled AND forced on all three tables, so
-- every statement these grants make possible is still evaluated against the
-- policy that already gates it: an agent inviting a colleague is refused by
-- memberships_write_insert exactly as designed, and now gets a 403 that says so
-- instead of a 404 that does not.
-- =============================================================================

grant insert, update, delete
  on public.memberships, public.membership_property_scope
  to authenticated;

grant update on public.organisations to authenticated;

grant insert, update, delete on public.organisation_licences to authenticated;

-- -----------------------------------------------------------------------------
-- DELIBERATELY NOT GRANTED, THOUGH THEY HAVE THE SAME MISMATCH:
--
--   fee_types                   write policy gated on fee_rules.edit
--   roles, role_permissions     write policies gated on org.settings
--   organisation_jurisdictions  write policy gated on org.settings
--   users                       update policy for editing your own profile
--
-- Those policies were written ahead of features that do not exist yet — there
-- is no endpoint that writes any of them. Granting now would enable writes no
-- code performs, so the grant belongs in the migration that ships the feature,
-- where it can be tested alongside it. They are listed here so the mismatch is
-- a recorded decision rather than an oversight rediscovered later.
-- -----------------------------------------------------------------------------

comment on table public.memberships is
  'Access-control layer 1 and 3 combined: which organisation a person belongs '
  'to and with which role. Writes require user.invite, enforced by RLS policy '
  'and, since 0025, actually reachable.';
