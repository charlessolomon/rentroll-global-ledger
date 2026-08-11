-- =============================================================================
-- Rentroll — 0013 stop write policies from widening read access
--
-- THE BUG. Thirty-two policies were declared `FOR ALL`. In Postgres that
-- includes SELECT, and multiple permissive policies are OR'd together — so
-- every `_write` policy was also a second, far more generous read policy
-- sitting beside its `_select` policy.
--
-- The effect was a scope leak, not merely an untidy grant. An Agent scoped to
-- two Lagos properties holds `tenancy.create`, so `charges_write` matched every
-- charge in the organisation and their arrears total included US properties
-- they cannot open. Confirmed against real data: their dashboard reported
-- USD 4,600 owed across two properties that are absent from their own
-- property list.
--
-- THE FIX. Each `FOR ALL` policy becomes explicit INSERT, UPDATE and DELETE
-- policies with the same expressions. SELECT is then governed solely by the
-- `_select` policies, where the scope and relationship checks actually live.
--
-- The bodies below were generated from pg_policies so that each expression is
-- exactly what was deployed, rather than retyped and subtly altered.
-- =============================================================================

drop policy adverse_actions_write on public.adverse_actions;
create policy adverse_actions_write_insert on public.adverse_actions
  for insert to authenticated
  with check (( SELECT app_private.has_permission(adverse_actions.organisation_id, 'application.review'::app_permission) AS has_permission));
create policy adverse_actions_write_update on public.adverse_actions
  for update to authenticated
  using (( SELECT app_private.has_permission(adverse_actions.organisation_id, 'application.review'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(adverse_actions.organisation_id, 'application.review'::app_permission) AS has_permission));
create policy adverse_actions_write_delete on public.adverse_actions
  for delete to authenticated
  using (( SELECT app_private.has_permission(adverse_actions.organisation_id, 'application.review'::app_permission) AS has_permission));

drop policy ai_drafts_write on public.ai_drafts;
create policy ai_drafts_write_insert on public.ai_drafts
  for insert to authenticated
  with check (( SELECT app_private.has_permission(ai_drafts.organisation_id, 'ai.use'::app_permission) AS has_permission));
create policy ai_drafts_write_update on public.ai_drafts
  for update to authenticated
  using (( SELECT app_private.has_permission(ai_drafts.organisation_id, 'ai.use'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(ai_drafts.organisation_id, 'ai.use'::app_permission) AS has_permission));
create policy ai_drafts_write_delete on public.ai_drafts
  for delete to authenticated
  using (( SELECT app_private.has_permission(ai_drafts.organisation_id, 'ai.use'::app_permission) AS has_permission));

drop policy ai_settings_write on public.ai_settings;
create policy ai_settings_write_insert on public.ai_settings
  for insert to authenticated
  with check (( SELECT app_private.has_permission(ai_settings.organisation_id, 'org.settings'::app_permission) AS has_permission));
create policy ai_settings_write_update on public.ai_settings
  for update to authenticated
  using (( SELECT app_private.has_permission(ai_settings.organisation_id, 'org.settings'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(ai_settings.organisation_id, 'org.settings'::app_permission) AS has_permission));
create policy ai_settings_write_delete on public.ai_settings
  for delete to authenticated
  using (( SELECT app_private.has_permission(ai_settings.organisation_id, 'org.settings'::app_permission) AS has_permission));

drop policy allocations_write on public.allocations;
create policy allocations_write_insert on public.allocations
  for insert to authenticated
  with check (( SELECT app_private.has_permission(allocations.organisation_id, 'payment.record'::app_permission) AS has_permission));
create policy allocations_write_update on public.allocations
  for update to authenticated
  using (( SELECT app_private.has_permission(allocations.organisation_id, 'payment.record'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(allocations.organisation_id, 'payment.record'::app_permission) AS has_permission));
create policy allocations_write_delete on public.allocations
  for delete to authenticated
  using (( SELECT app_private.has_permission(allocations.organisation_id, 'payment.record'::app_permission) AS has_permission));

drop policy applications_write on public.applications;
create policy applications_write_insert on public.applications
  for insert to authenticated
  with check (( SELECT app_private.has_permission(applications.organisation_id, 'application.review'::app_permission) AS has_permission));
create policy applications_write_update on public.applications
  for update to authenticated
  using (( SELECT app_private.has_permission(applications.organisation_id, 'application.review'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(applications.organisation_id, 'application.review'::app_permission) AS has_permission));
create policy applications_write_delete on public.applications
  for delete to authenticated
  using (( SELECT app_private.has_permission(applications.organisation_id, 'application.review'::app_permission) AS has_permission));

drop policy charges_write on public.charges;
create policy charges_write_insert on public.charges
  for insert to authenticated
  with check (( SELECT app_private.has_permission(charges.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy charges_write_update on public.charges
  for update to authenticated
  using (( SELECT app_private.has_permission(charges.organisation_id, 'tenancy.create'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(charges.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy charges_write_delete on public.charges
  for delete to authenticated
  using (( SELECT app_private.has_permission(charges.organisation_id, 'tenancy.create'::app_permission) AS has_permission));

drop policy compliance_tasks_write on public.compliance_tasks;
create policy compliance_tasks_write_insert on public.compliance_tasks
  for insert to authenticated
  with check (( SELECT app_private.has_permission(compliance_tasks.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy compliance_tasks_write_update on public.compliance_tasks
  for update to authenticated
  using (( SELECT app_private.has_permission(compliance_tasks.organisation_id, 'tenancy.create'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(compliance_tasks.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy compliance_tasks_write_delete on public.compliance_tasks
  for delete to authenticated
  using (( SELECT app_private.has_permission(compliance_tasks.organisation_id, 'tenancy.create'::app_permission) AS has_permission));

drop policy document_signatures_write on public.document_signatures;
create policy document_signatures_write_insert on public.document_signatures
  for insert to authenticated
  with check (( SELECT app_private.has_permission(document_signatures.organisation_id, 'document.send'::app_permission) AS has_permission));
create policy document_signatures_write_update on public.document_signatures
  for update to authenticated
  using (( SELECT app_private.has_permission(document_signatures.organisation_id, 'document.send'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(document_signatures.organisation_id, 'document.send'::app_permission) AS has_permission));
create policy document_signatures_write_delete on public.document_signatures
  for delete to authenticated
  using (( SELECT app_private.has_permission(document_signatures.organisation_id, 'document.send'::app_permission) AS has_permission));

drop policy document_templates_write on public.document_templates;
create policy document_templates_write_insert on public.document_templates
  for insert to authenticated
  with check (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(document_templates.organisation_id, 'org.settings'::app_permission) AS has_permission)));
create policy document_templates_write_update on public.document_templates
  for update to authenticated
  using (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(document_templates.organisation_id, 'org.settings'::app_permission) AS has_permission)))
  with check (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(document_templates.organisation_id, 'org.settings'::app_permission) AS has_permission)));
create policy document_templates_write_delete on public.document_templates
  for delete to authenticated
  using (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(document_templates.organisation_id, 'org.settings'::app_permission) AS has_permission)));

drop policy documents_write on public.documents;
create policy documents_write_insert on public.documents
  for insert to authenticated
  with check (( SELECT app_private.has_permission(documents.organisation_id, 'document.send'::app_permission) AS has_permission));
create policy documents_write_update on public.documents
  for update to authenticated
  using (( SELECT app_private.has_permission(documents.organisation_id, 'document.send'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(documents.organisation_id, 'document.send'::app_permission) AS has_permission));
create policy documents_write_delete on public.documents
  for delete to authenticated
  using (( SELECT app_private.has_permission(documents.organisation_id, 'document.send'::app_permission) AS has_permission));

drop policy fee_types_write_own on public.fee_types;
create policy fee_types_write_own_insert on public.fee_types
  for insert to authenticated
  with check (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(fee_types.organisation_id, 'fee_rules.edit'::app_permission) AS has_permission)));
create policy fee_types_write_own_update on public.fee_types
  for update to authenticated
  using (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(fee_types.organisation_id, 'fee_rules.edit'::app_permission) AS has_permission)))
  with check (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(fee_types.organisation_id, 'fee_rules.edit'::app_permission) AS has_permission)));
create policy fee_types_write_own_delete on public.fee_types
  for delete to authenticated
  using (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(fee_types.organisation_id, 'fee_rules.edit'::app_permission) AS has_permission)));

drop policy identity_verifications_write on public.identity_verifications;
create policy identity_verifications_write_insert on public.identity_verifications
  for insert to authenticated
  with check (( SELECT app_private.has_permission(identity_verifications.organisation_id, 'application.review'::app_permission) AS has_permission));
create policy identity_verifications_write_update on public.identity_verifications
  for update to authenticated
  using (( SELECT app_private.has_permission(identity_verifications.organisation_id, 'application.review'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(identity_verifications.organisation_id, 'application.review'::app_permission) AS has_permission));
create policy identity_verifications_write_delete on public.identity_verifications
  for delete to authenticated
  using (( SELECT app_private.has_permission(identity_verifications.organisation_id, 'application.review'::app_permission) AS has_permission));

drop policy inspections_write on public.inspections;
create policy inspections_write_insert on public.inspections
  for insert to authenticated
  with check (( SELECT app_private.has_permission(inspections.organisation_id, 'inspection.record'::app_permission) AS has_permission));
create policy inspections_write_update on public.inspections
  for update to authenticated
  using (( SELECT app_private.has_permission(inspections.organisation_id, 'inspection.record'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(inspections.organisation_id, 'inspection.record'::app_permission) AS has_permission));
create policy inspections_write_delete on public.inspections
  for delete to authenticated
  using (( SELECT app_private.has_permission(inspections.organisation_id, 'inspection.record'::app_permission) AS has_permission));

drop policy media_assets_write on public.media_assets;
create policy media_assets_write_insert on public.media_assets
  for insert to authenticated
  with check (( SELECT app_private.has_permission(media_assets.organisation_id, 'property.edit'::app_permission) AS has_permission));
create policy media_assets_write_update on public.media_assets
  for update to authenticated
  using (( SELECT app_private.has_permission(media_assets.organisation_id, 'property.edit'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(media_assets.organisation_id, 'property.edit'::app_permission) AS has_permission));
create policy media_assets_write_delete on public.media_assets
  for delete to authenticated
  using (( SELECT app_private.has_permission(media_assets.organisation_id, 'property.edit'::app_permission) AS has_permission));

drop policy membership_property_scope_write on public.membership_property_scope;
create policy membership_property_scope_write_insert on public.membership_property_scope
  for insert to authenticated
  with check ((EXISTS ( SELECT 1
   FROM memberships m
  WHERE ((m.id = membership_property_scope.membership_id) AND ( SELECT app_private.has_permission(m.organisation_id, 'user.invite'::app_permission) AS has_permission)))));
create policy membership_property_scope_write_update on public.membership_property_scope
  for update to authenticated
  using ((EXISTS ( SELECT 1
   FROM memberships m
  WHERE ((m.id = membership_property_scope.membership_id) AND ( SELECT app_private.has_permission(m.organisation_id, 'user.invite'::app_permission) AS has_permission)))))
  with check ((EXISTS ( SELECT 1
   FROM memberships m
  WHERE ((m.id = membership_property_scope.membership_id) AND ( SELECT app_private.has_permission(m.organisation_id, 'user.invite'::app_permission) AS has_permission)))));
create policy membership_property_scope_write_delete on public.membership_property_scope
  for delete to authenticated
  using ((EXISTS ( SELECT 1
   FROM memberships m
  WHERE ((m.id = membership_property_scope.membership_id) AND ( SELECT app_private.has_permission(m.organisation_id, 'user.invite'::app_permission) AS has_permission)))));

drop policy memberships_write on public.memberships;
create policy memberships_write_insert on public.memberships
  for insert to authenticated
  with check (( SELECT app_private.has_permission(memberships.organisation_id, 'user.invite'::app_permission) AS has_permission));
create policy memberships_write_update on public.memberships
  for update to authenticated
  using (( SELECT app_private.has_permission(memberships.organisation_id, 'user.invite'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(memberships.organisation_id, 'user.invite'::app_permission) AS has_permission));
create policy memberships_write_delete on public.memberships
  for delete to authenticated
  using (( SELECT app_private.has_permission(memberships.organisation_id, 'user.invite'::app_permission) AS has_permission));

drop policy notification_templates_write on public.notification_templates;
create policy notification_templates_write_insert on public.notification_templates
  for insert to authenticated
  with check (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(notification_templates.organisation_id, 'org.settings'::app_permission) AS has_permission)));
create policy notification_templates_write_update on public.notification_templates
  for update to authenticated
  using (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(notification_templates.organisation_id, 'org.settings'::app_permission) AS has_permission)))
  with check (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(notification_templates.organisation_id, 'org.settings'::app_permission) AS has_permission)));
create policy notification_templates_write_delete on public.notification_templates
  for delete to authenticated
  using (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(notification_templates.organisation_id, 'org.settings'::app_permission) AS has_permission)));

drop policy organisation_jurisdictions_write on public.organisation_jurisdictions;
create policy organisation_jurisdictions_write_insert on public.organisation_jurisdictions
  for insert to authenticated
  with check (( SELECT app_private.has_permission(organisation_jurisdictions.organisation_id, 'org.settings'::app_permission) AS has_permission));
create policy organisation_jurisdictions_write_update on public.organisation_jurisdictions
  for update to authenticated
  using (( SELECT app_private.has_permission(organisation_jurisdictions.organisation_id, 'org.settings'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(organisation_jurisdictions.organisation_id, 'org.settings'::app_permission) AS has_permission));
create policy organisation_jurisdictions_write_delete on public.organisation_jurisdictions
  for delete to authenticated
  using (( SELECT app_private.has_permission(organisation_jurisdictions.organisation_id, 'org.settings'::app_permission) AS has_permission));

drop policy organisation_licences_write on public.organisation_licences;
create policy organisation_licences_write_insert on public.organisation_licences
  for insert to authenticated
  with check (( SELECT app_private.has_permission(organisation_licences.organisation_id, 'org.settings'::app_permission) AS has_permission));
create policy organisation_licences_write_update on public.organisation_licences
  for update to authenticated
  using (( SELECT app_private.has_permission(organisation_licences.organisation_id, 'org.settings'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(organisation_licences.organisation_id, 'org.settings'::app_permission) AS has_permission));
create policy organisation_licences_write_delete on public.organisation_licences
  for delete to authenticated
  using (( SELECT app_private.has_permission(organisation_licences.organisation_id, 'org.settings'::app_permission) AS has_permission));

drop policy owner_statements_write on public.owner_statements;
create policy owner_statements_write_insert on public.owner_statements
  for insert to authenticated
  with check (( SELECT app_private.has_permission(owner_statements.organisation_id, 'statement.send'::app_permission) AS has_permission));
create policy owner_statements_write_update on public.owner_statements
  for update to authenticated
  using (( SELECT app_private.has_permission(owner_statements.organisation_id, 'statement.send'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(owner_statements.organisation_id, 'statement.send'::app_permission) AS has_permission));
create policy owner_statements_write_delete on public.owner_statements
  for delete to authenticated
  using (( SELECT app_private.has_permission(owner_statements.organisation_id, 'statement.send'::app_permission) AS has_permission));

drop policy ownerships_write on public.ownerships;
create policy ownerships_write_insert on public.ownerships
  for insert to authenticated
  with check (( SELECT app_private.has_permission(ownerships.organisation_id, 'property.edit'::app_permission) AS has_permission));
create policy ownerships_write_update on public.ownerships
  for update to authenticated
  using (( SELECT app_private.has_permission(ownerships.organisation_id, 'property.edit'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(ownerships.organisation_id, 'property.edit'::app_permission) AS has_permission));
create policy ownerships_write_delete on public.ownerships
  for delete to authenticated
  using (( SELECT app_private.has_permission(ownerships.organisation_id, 'property.edit'::app_permission) AS has_permission));

drop policy parties_write on public.parties;
create policy parties_write_insert on public.parties
  for insert to authenticated
  with check (( SELECT app_private.has_permission(parties.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy parties_write_update on public.parties
  for update to authenticated
  using (( SELECT app_private.has_permission(parties.organisation_id, 'tenancy.create'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(parties.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy parties_write_delete on public.parties
  for delete to authenticated
  using (( SELECT app_private.has_permission(parties.organisation_id, 'tenancy.create'::app_permission) AS has_permission));

drop policy property_documents_write on public.property_documents;
create policy property_documents_write_insert on public.property_documents
  for insert to authenticated
  with check (( SELECT app_private.has_permission(property_documents.organisation_id, 'property.edit'::app_permission) AS has_permission));
create policy property_documents_write_update on public.property_documents
  for update to authenticated
  using (( SELECT app_private.has_permission(property_documents.organisation_id, 'property.edit'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(property_documents.organisation_id, 'property.edit'::app_permission) AS has_permission));
create policy property_documents_write_delete on public.property_documents
  for delete to authenticated
  using (( SELECT app_private.has_permission(property_documents.organisation_id, 'property.edit'::app_permission) AS has_permission));

drop policy role_permissions_write on public.role_permissions;
create policy role_permissions_write_insert on public.role_permissions
  for insert to authenticated
  with check ((EXISTS ( SELECT 1
   FROM roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(r.organisation_id, 'org.settings'::app_permission) AS has_permission)))));
create policy role_permissions_write_update on public.role_permissions
  for update to authenticated
  using ((EXISTS ( SELECT 1
   FROM roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(r.organisation_id, 'org.settings'::app_permission) AS has_permission)))))
  with check ((EXISTS ( SELECT 1
   FROM roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(r.organisation_id, 'org.settings'::app_permission) AS has_permission)))));
create policy role_permissions_write_delete on public.role_permissions
  for delete to authenticated
  using ((EXISTS ( SELECT 1
   FROM roles r
  WHERE ((r.id = role_permissions.role_id) AND (r.organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(r.organisation_id, 'org.settings'::app_permission) AS has_permission)))));

drop policy roles_write_own_organisation on public.roles;
create policy roles_write_own_organisation_insert on public.roles
  for insert to authenticated
  with check (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(roles.organisation_id, 'org.settings'::app_permission) AS has_permission)));
create policy roles_write_own_organisation_update on public.roles
  for update to authenticated
  using (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(roles.organisation_id, 'org.settings'::app_permission) AS has_permission)))
  with check (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(roles.organisation_id, 'org.settings'::app_permission) AS has_permission)));
create policy roles_write_own_organisation_delete on public.roles
  for delete to authenticated
  using (((organisation_id IS NOT NULL) AND ( SELECT app_private.has_permission(roles.organisation_id, 'org.settings'::app_permission) AS has_permission)));

drop policy screening_criteria_write on public.screening_criteria;
create policy screening_criteria_write_insert on public.screening_criteria
  for insert to authenticated
  with check (( SELECT app_private.has_permission(screening_criteria.organisation_id, 'org.settings'::app_permission) AS has_permission));
create policy screening_criteria_write_update on public.screening_criteria
  for update to authenticated
  using (( SELECT app_private.has_permission(screening_criteria.organisation_id, 'org.settings'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(screening_criteria.organisation_id, 'org.settings'::app_permission) AS has_permission));
create policy screening_criteria_write_delete on public.screening_criteria
  for delete to authenticated
  using (( SELECT app_private.has_permission(screening_criteria.organisation_id, 'org.settings'::app_permission) AS has_permission));

drop policy tenancies_write on public.tenancies;
create policy tenancies_write_insert on public.tenancies
  for insert to authenticated
  with check (( SELECT app_private.has_permission(tenancies.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy tenancies_write_update on public.tenancies
  for update to authenticated
  using ((( SELECT app_private.has_permission(tenancies.organisation_id, 'tenancy.create'::app_permission) AS has_permission) AND ( SELECT app_private.can_reach_property(tenancies.organisation_id, tenancies.property_id) AS can_reach_property)))
  with check (( SELECT app_private.has_permission(tenancies.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy tenancies_write_delete on public.tenancies
  for delete to authenticated
  using ((( SELECT app_private.has_permission(tenancies.organisation_id, 'tenancy.create'::app_permission) AS has_permission) AND ( SELECT app_private.can_reach_property(tenancies.organisation_id, tenancies.property_id) AS can_reach_property)));

drop policy tenancy_registrations_write on public.tenancy_registrations;
create policy tenancy_registrations_write_insert on public.tenancy_registrations
  for insert to authenticated
  with check (( SELECT app_private.has_permission(tenancy_registrations.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy tenancy_registrations_write_update on public.tenancy_registrations
  for update to authenticated
  using (( SELECT app_private.has_permission(tenancy_registrations.organisation_id, 'tenancy.create'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(tenancy_registrations.organisation_id, 'tenancy.create'::app_permission) AS has_permission));
create policy tenancy_registrations_write_delete on public.tenancy_registrations
  for delete to authenticated
  using (( SELECT app_private.has_permission(tenancy_registrations.organisation_id, 'tenancy.create'::app_permission) AS has_permission));

drop policy units_write on public.units;
create policy units_write_insert on public.units
  for insert to authenticated
  with check (( SELECT app_private.has_permission(units.organisation_id, 'unit.edit'::app_permission) AS has_permission));
create policy units_write_update on public.units
  for update to authenticated
  using ((( SELECT app_private.has_permission(units.organisation_id, 'unit.edit'::app_permission) AS has_permission) AND ( SELECT app_private.can_reach_property(units.organisation_id, units.property_id) AS can_reach_property)))
  with check (( SELECT app_private.has_permission(units.organisation_id, 'unit.edit'::app_permission) AS has_permission));
create policy units_write_delete on public.units
  for delete to authenticated
  using ((( SELECT app_private.has_permission(units.organisation_id, 'unit.edit'::app_permission) AS has_permission) AND ( SELECT app_private.can_reach_property(units.organisation_id, units.property_id) AS can_reach_property)));

drop policy vendors_write on public.vendors;
create policy vendors_write_insert on public.vendors
  for insert to authenticated
  with check (( SELECT app_private.has_permission(vendors.organisation_id, 'workorder.close'::app_permission) AS has_permission));
create policy vendors_write_update on public.vendors
  for update to authenticated
  using (( SELECT app_private.has_permission(vendors.organisation_id, 'workorder.close'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(vendors.organisation_id, 'workorder.close'::app_permission) AS has_permission));
create policy vendors_write_delete on public.vendors
  for delete to authenticated
  using (( SELECT app_private.has_permission(vendors.organisation_id, 'workorder.close'::app_permission) AS has_permission));

drop policy work_order_events_write on public.work_order_events;
create policy work_order_events_write_insert on public.work_order_events
  for insert to authenticated
  with check (( SELECT app_private.has_permission(work_order_events.organisation_id, 'workorder.close'::app_permission) AS has_permission));
create policy work_order_events_write_update on public.work_order_events
  for update to authenticated
  using (( SELECT app_private.has_permission(work_order_events.organisation_id, 'workorder.close'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(work_order_events.organisation_id, 'workorder.close'::app_permission) AS has_permission));
create policy work_order_events_write_delete on public.work_order_events
  for delete to authenticated
  using (( SELECT app_private.has_permission(work_order_events.organisation_id, 'workorder.close'::app_permission) AS has_permission));

drop policy work_orders_write on public.work_orders;
create policy work_orders_write_insert on public.work_orders
  for insert to authenticated
  with check (( SELECT app_private.has_permission(work_orders.organisation_id, 'workorder.close'::app_permission) AS has_permission));
create policy work_orders_write_update on public.work_orders
  for update to authenticated
  using (( SELECT app_private.has_permission(work_orders.organisation_id, 'workorder.close'::app_permission) AS has_permission))
  with check (( SELECT app_private.has_permission(work_orders.organisation_id, 'workorder.close'::app_permission) AS has_permission));
create policy work_orders_write_delete on public.work_orders
  for delete to authenticated
  using (( SELECT app_private.has_permission(work_orders.organisation_id, 'workorder.close'::app_permission) AS has_permission));
