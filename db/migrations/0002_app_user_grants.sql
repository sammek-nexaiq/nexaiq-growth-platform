-- Select-only grants for app_user, table by table. Views are deliberately NOT granted:
-- v_firm_signals and v_firm_stage run with their owner's rights and would bypass RLS.
grant usage on schema public to app_user;

do $$
declare t text;
begin
  for t in select unnest(array[
    'tenants','memberships',
    'jobs','ai_calls','audit_log','capability_codes','fda_loads','raw_fda_registration','raw_fda_udi','raw_fda_510k',
    'firms','firm_identifiers','firm_product_codes','firm_brands','firm_merge_review','exclusions','scoring_weights',
    'scoring_runs','firm_scores','web_pages','research_claims','contacts','review_decisions','suppressions',
    'outreach_sequences','outreach_messages','guard_results','replies','intakes','intake_files','intake_specs','fit_checks',
    'pipeline_events','baselines','radar_items','lessons','fda_product_codes'])
  loop
    execute format('grant select on public.%I to app_user', t);
  end loop;
end $$;

-- mailboxes holds encrypted OAuth tokens: app_user may read only non-secret columns.
grant select (id, tenant_id, address, provider, history_id, daily_cap, active) on public.mailboxes to app_user;

-- security definer helpers used by the policies.
grant execute on function public.is_operator() to app_user;
grant execute on function public.has_tenant(uuid) to app_user;
