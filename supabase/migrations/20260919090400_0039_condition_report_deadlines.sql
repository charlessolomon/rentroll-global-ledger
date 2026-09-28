insert into public.jurisdiction_statutory_deadlines (jurisdiction_rule_id, key, label, days, anchor)
select r.id, d.key, d.label, 7, d.anchor::public.deadline_anchor
  from public.jurisdictions j
  cross join lateral public.jurisdiction_rule_at(j.code, current_date) r
  cross join (values
    ('move_in_condition_report', 'Tenant move-in condition report submitted', 'move_in'),
    ('move_out_condition_report', 'Tenant move-out condition report submitted', 'move_out')
  ) as d(key, label, anchor)
 where r.id is not null
on conflict (jurisdiction_rule_id, key) do nothing;

with due as (
  select i.id,
         anchor.anchor_date + d.days as due_on
    from public.inspections i
    join public.tenancies t on t.id = i.tenancy_id
    join public.properties p on p.id = t.property_id
    cross join lateral (
      select case when i.kind = 'move_in' then t.start_date
                  else coalesce(t.ended_on, t.end_date) end as anchor_date
    ) anchor
    cross join lateral public.jurisdiction_rule_at(p.jurisdiction_code, anchor.anchor_date) r
    join public.jurisdiction_statutory_deadlines d
      on d.jurisdiction_rule_id = r.id
     and d.key = i.kind || '_condition_report'
   where i.kind in ('move_in', 'move_out')
     and i.submission_due_on is null
)
update public.inspections i
   set submission_due_on = due.due_on
  from due
 where due.id = i.id;
