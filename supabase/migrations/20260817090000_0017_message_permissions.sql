-- =============================================================================
-- Rentroll — 0017 messaging permissions
--
-- ALTER TYPE ... ADD VALUE cannot be used by anything in the SAME transaction
-- that adds it. The messaging tables in 0018 have policies that call
-- has_permission(org, 'message.view'), which would fail if the value were
-- introduced alongside them. Hence a migration of its own, doing one thing.
--
-- The two presets that gain the new permissions are chosen from what the roles
-- already mean, not from convenience:
--
--   Admin, Manager, Agent  — talk to tenants; that IS the job
--   Finance                — reads the thread on a tenancy in arrears, and may
--                            write on it, because chasing money is theirs
--   Field                  — NOT granted. A caretaker closes jobs and takes
--                            photographs. Giving them a direct line to every
--                            tenant is a different job with different training.
-- =============================================================================

alter type public.app_permission add value if not exists 'message.view';
alter type public.app_permission add value if not exists 'message.send';
