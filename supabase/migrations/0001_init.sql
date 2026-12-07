-- NexaIQ Growth Platform: initial schema
-- Every business table carries tenant_id and is protected by row-level security.

create extension if not exists pg_trgm;
create extension if not exists pgcrypto;
create extension if not exists unaccent;

-- ───────────── Tenancy and access ─────────────
create table tenants (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  config jsonb not null default '{}'::jsonb,
  outreach_paused boolean not null default false,
  created_at timestamptz not null default now()
);

create table memberships (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  tenant_id uuid references tenants(id) on delete cascade, -- null for operator
  role text not null check (role in ('operator','client_admin','client_approver','client_viewer'))
);
create unique index memberships_unique on memberships (user_id, coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid));

create or replace function is_operator() returns boolean language sql stable security definer as $$
  select exists (select 1 from memberships where user_id = auth.uid() and role = 'operator')
$$;
create or replace function has_tenant(t uuid) returns boolean language sql stable security definer as $$
  select is_operator() or exists (select 1 from memberships where user_id = auth.uid() and tenant_id = t)
$$;

-- ───────────── Infrastructure ─────────────
create table jobs (
  id bigserial primary key,
  tenant_id uuid references tenants(id) on delete cascade,
  type text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued','running','done','failed','cancelled')),
  run_after timestamptz not null default now(),
  attempts int not null default 0,
  max_attempts int not null default 5,
  last_error text,
  idempotency_key text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (type, idempotency_key)
);
create index jobs_ready on jobs (status, run_after) where status = 'queued';

create table ai_calls (
  id bigserial primary key,
  tenant_id uuid references tenants(id) on delete cascade,
  agent text not null,
  model text not null,
  prompt_version text not null,
  input_hash text not null,
  input_tokens int, output_tokens int, cache_read_tokens int,
  cost_usd numeric(10,5),
  latency_ms int,
  status text not null check (status in ('ok','invalid_output','error','budget_blocked')),
  error text,
  ref_table text, ref_id text,
  created_at timestamptz not null default now()
);
create index ai_calls_tenant_month on ai_calls (tenant_id, created_at);

create table audit_log (
  id bigserial primary key,
  tenant_id uuid references tenants(id) on delete cascade,
  actor uuid, actor_kind text not null default 'user', -- user | system | agent
  action text not null, entity text, entity_id text, detail jsonb,
  created_at timestamptz not null default now()
);

-- ───────────── Tenant capability (seeded from config) ─────────────
create table capability_codes (
  tenant_id uuid not null references tenants(id) on delete cascade,
  product_code text not null,          -- FDA product code
  strength numeric(3,2) not null check (strength between 0 and 1),
  label text,
  primary key (tenant_id, product_code)
);

-- ───────────── Raw FDA data ─────────────
create table fda_loads (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null check (source in ('registrationlisting','udi','510k','classification')),
  query text not null,
  records int not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create table raw_fda_registration (
  id bigserial primary key, load_id bigint references fda_loads(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  record jsonb not null, record_key text not null,           -- registration_number or fei
  unique (tenant_id, load_id, record_key)
);
create table raw_fda_udi (
  id bigserial primary key, load_id bigint references fda_loads(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  record jsonb not null, record_key text not null,           -- primary DI
  unique (tenant_id, load_id, record_key)
);
create table raw_fda_510k (
  id bigserial primary key, load_id bigint references fda_loads(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  record jsonb not null, record_key text not null,           -- k_number
  unique (tenant_id, load_id, record_key)
);
create table fda_product_codes (
  product_code text primary key, device_name text, device_class text, medical_specialty text
);

-- ───────────── Firms ─────────────
create table firms (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  name_norm text not null,
  country text,
  state text,
  city text,
  domain text,
  owner_operator_number text,
  establishment_types text[] not null default '{}',
  active boolean not null default true,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  unique (tenant_id, owner_operator_number)
);
create index firms_name_trgm on firms using gin (name_norm gin_trgm_ops);
create table firm_identifiers (
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  kind text not null check (kind in ('fei','registration','duns','k_applicant','udi_company')),
  value text not null,
  primary key (tenant_id, kind, value)
);
create table firm_product_codes (
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  product_code text not null,
  first_listed date,
  source text not null,
  primary key (tenant_id, firm_id, product_code)
);
create table firm_brands (
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  brand text not null,
  primary key (tenant_id, firm_id, brand)
);
create table firm_merge_review (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_a uuid not null references firms(id) on delete cascade,
  firm_b uuid not null references firms(id) on delete cascade,
  similarity numeric(4,3) not null,
  decision text check (decision in ('merge','keep_separate')),
  decided_by uuid, decided_at timestamptz
);
create table exclusions (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid references firms(id) on delete cascade,
  domain text, name_pattern text,
  reason text not null check (reason in ('customer','agent_network','competitor','suppressed','inactive','manual')),
  note text,
  created_at timestamptz not null default now()
);

-- ───────────── Scoring ─────────────
create table scoring_weights (
  tenant_id uuid not null references tenants(id) on delete cascade,
  version int not null,
  weights jsonb not null,          -- {"overlap":35,"buyer_type":30,"activity":15,"brands":10,"market":10}
  approved_by uuid, approved_at timestamptz not null default now(),
  primary key (tenant_id, version)
);

create or replace view v_firm_signals as
with codes as (
  select f.tenant_id, f.id firm_id,
         count(fpc.product_code) n_codes,
         coalesce(sum(cc.strength),0) strength_sum,
         count(*) filter (where fpc.first_listed >= date '2024-01-01') new_listings
  from firms f
  left join firm_product_codes fpc on fpc.firm_id = f.id and fpc.tenant_id = f.tenant_id
  left join capability_codes cc on cc.tenant_id = f.tenant_id and cc.product_code = fpc.product_code
  group by 1,2
), brands as (
  select tenant_id, firm_id, count(*) n_brands from firm_brands group by 1,2
)
select f.tenant_id, f.id firm_id,
  least(1, case when c.n_codes = 0 then 0 else c.strength_sum / c.n_codes end)::numeric(4,3) as overlap,
  (case
     when f.establishment_types && array['Relabel','Repack','Specification Developer','Private Label Distributor']::text[] then 1.0
     when not (f.establishment_types && array['Manufacture','Contract Manufacture']::text[]) then 0.7
     else 0.2 end)::numeric(4,3) as buyer_type,            -- VERIFY exact establishment strings and map in code
  least(1, c.new_listings / 3.0)::numeric(4,3) as activity,
  least(1, coalesce(b.n_brands,0) / 5.0)::numeric(4,3) as brands,
  (case when f.country = 'US' then 1.0 when f.country in ('GB','DE','FR','IT','ES','NL','IE','BE','SE','DK','AT','PL') then 0.5 else 0.3 end)::numeric(4,3) as market,
  c.n_codes, c.new_listings, coalesce(b.n_brands,0) n_brands
from firms f
join codes c on c.firm_id = f.id
left join brands b on b.firm_id = f.id
where f.active;

create table scoring_runs (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  weights_version int not null,
  ran_at timestamptz not null default now()
);
create table firm_scores (
  run_id bigint not null references scoring_runs(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  score numeric(5,2) not null,
  tier text not null check (tier in ('A','B','C')),
  signals jsonb not null,
  reasons text not null,
  primary key (run_id, firm_id)
);

-- ───────────── Research and contacts ─────────────
create table web_pages (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  url text not null, kind text, status int, text_content text, fetched_at timestamptz not null default now()
);
create table research_claims (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  claim text not null,
  category text not null check (category in ('own_brand_product','category_match','manufacturing_location','recent_launch','sourcing_signal','other')),
  url text not null, quote text not null,
  quote_verified boolean not null default false,
  confidence numeric(3,2),
  ai_call_id bigint references ai_calls(id),
  checked_by uuid, check_result text check (check_result in ('correct','wrong')),
  created_at timestamptz not null default now()
);
create table contacts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  full_name text, title text, role_bucket text check (role_bucket in ('sourcing','supply_chain','operations','product','executive','other')),
  email text, email_status text not null default 'guess' check (email_status in ('verified','risky','guess','invalid')),
  source text not null check (source in ('team_page','hunter','pattern','manual')),
  source_url text,
  created_at timestamptz not null default now(),
  unique (tenant_id, email)
);
create table review_decisions (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  decision text not null check (decision in ('good','wrong_fit','bad_data')),
  reason text, decided_by uuid, decided_at timestamptz not null default now()
);

-- ───────────── Outreach ─────────────
create table mailboxes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  address text not null, provider text not null default 'gmail',
  oauth_token_enc bytea, history_id text,
  daily_cap int not null default 10,
  active boolean not null default true
);
create table suppressions (
  tenant_id uuid not null references tenants(id) on delete cascade,
  value text not null,                       -- email or domain
  kind text not null check (kind in ('email','domain')),
  reason text not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, kind, value)
);
create table outreach_sequences (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  mailbox_id uuid references mailboxes(id),
  status text not null default 'active' check (status in ('active','replied','stopped','completed')),
  intake_token text unique not null default encode(gen_random_bytes(12),'hex'),
  unsubscribe_token text unique not null default encode(gen_random_bytes(12),'hex'),
  created_at timestamptz not null default now()
);
create table outreach_messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  sequence_id uuid not null references outreach_sequences(id) on delete cascade,
  step int not null check (step in (1,2,3)),
  due_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','drafted','blocked','in_gmail','sent','cancelled')),
  subject text, body text, sent_subject text, sent_body text,
  fact_claim_id bigint references research_claims(id),
  tenant_claim_ids text[] not null default '{}',
  gmail_draft_id text, gmail_message_id text, gmail_thread_id text,
  ai_call_id bigint references ai_calls(id),
  sent_at timestamptz,
  unique (sequence_id, step)
);
create table guard_results (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  message_id uuid not null references outreach_messages(id) on delete cascade,
  passed boolean not null,
  failures jsonb not null default '[]'::jsonb,
  checked_at timestamptz not null default now()
);
create table replies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  sequence_id uuid references outreach_sequences(id) on delete set null,
  gmail_message_id text unique not null,
  from_email text, received_at timestamptz,
  body_text text,
  label text check (label in ('interested','question','later','not_interested','unsubscribe','out_of_office','bounce','other')),
  asks jsonb, ai_call_id bigint references ai_calls(id),
  suggested_draft_id text
);

-- ───────────── Intake and fit ─────────────
create table intakes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  door text not null check (door in ('range','design')),
  firm_id uuid references firms(id),
  sequence_id uuid references outreach_sequences(id),
  contact_name text not null, company text not null, email text not null, country text,
  form jsonb not null,
  status text not null default 'received' check (status in ('received','extracted','checked','confirmed','replied','closed')),
  created_at timestamptz not null default now()
);
create table intake_files (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  intake_id uuid not null references intakes(id) on delete cascade,
  storage_path text not null, filename text not null, mime text, bytes int,
  sent_to_model boolean not null default false
);
create table intake_specs (
  intake_id uuid primary key references intakes(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  spec jsonb not null, missing text[] not null default '{}',
  ai_call_id bigint references ai_calls(id),
  created_at timestamptz not null default now()
);
create table fit_checks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  intake_id uuid not null references intakes(id) on delete cascade,
  verdict text not null check (verdict in ('fit','partial','no_fit')),
  result jsonb not null,                       -- reasons, missing, risks, engineer_brief, draft_reply
  confirmed_verdict text check (confirmed_verdict in ('fit','partial','no_fit')),
  override_reason text, confirmed_by uuid, confirmed_at timestamptz,
  ai_call_id bigint references ai_calls(id),
  created_at timestamptz not null default now()
);

-- ───────────── Pipeline and metrics ─────────────
create table pipeline_events (
  id bigserial primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  firm_id uuid not null references firms(id) on delete cascade,
  stage text not null check (stage in ('candidate','researched','approved','contacted','replied','intake','fit_confirmed','quoted','sample_requested','validation','ordered','lost')),
  value_usd numeric(12,2), lost_reason text check (lost_reason in ('price','delivery','capability','no_reply','project_cancelled','other')),
  note text, actor uuid,
  occurred_at timestamptz not null default now()
);
create or replace view v_firm_stage as
select distinct on (tenant_id, firm_id) tenant_id, firm_id, stage, occurred_at
from pipeline_events order by tenant_id, firm_id, occurred_at desc;

create table baselines (
  tenant_id uuid not null references tenants(id) on delete cascade,
  metric text not null, value numeric not null, unit text, note text,
  recorded_at timestamptz not null default now(),
  primary key (tenant_id, metric)
);

-- ───────────── Radar ─────────────
create table radar_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  source text not null check (source in ('patent_new','patent_term','clearance_510k')),
  external_id text not null, title text, data jsonb not null,
  card jsonb, decision text check (decision in ('interested','not_for_us')),
  decided_by uuid, created_at timestamptz not null default now(),
  unique (tenant_id, source, external_id)
);

-- ───────────── Learning ─────────────
create table lessons (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  kind text not null check (kind in ('tone','content','capability','scoring')),
  text text not null, evidence jsonb,
  status text not null default 'proposed' check (status in ('proposed','accepted','rejected')),
  decided_by uuid, decided_at timestamptz,
  created_at timestamptz not null default now()
);

-- ───────────── Row-level security ─────────────
do $$
declare t text;
begin
  for t in select unnest(array[
    'jobs','ai_calls','audit_log','capability_codes','fda_loads','raw_fda_registration','raw_fda_udi','raw_fda_510k',
    'firms','firm_identifiers','firm_product_codes','firm_brands','firm_merge_review','exclusions','scoring_weights',
    'scoring_runs','firm_scores','web_pages','research_claims','contacts','review_decisions','mailboxes','suppressions',
    'outreach_sequences','outreach_messages','guard_results','replies','intakes','intake_files','intake_specs','fit_checks',
    'pipeline_events','baselines','radar_items','lessons'])
  loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant_read on %I for select using (has_tenant(tenant_id))', t);
    execute format('create policy operator_write on %I for all using (is_operator()) with check (is_operator())', t);
  end loop;
end $$;

alter table tenants enable row level security;
create policy tenant_read on tenants for select using (has_tenant(id));
create policy operator_write on tenants for all using (is_operator()) with check (is_operator());
alter table memberships enable row level security;
create policy own_rows on memberships for select using (user_id = auth.uid() or is_operator());

-- Client write paths (approver/admin actions) go through server routes using the service role
-- after checking membership role in code; that keeps policies simple and auditable.
-- mailboxes.oauth_token_enc is never selected by client-facing queries.
