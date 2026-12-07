-- Phase 1–2: firm resolution support.

-- A firm merged into another keeps its row (so the next ingest maps its owner
-- number to the keeper) but drops out of signals and lists.
alter table firms add column merged_into uuid references firms(id) on delete set null;
create index firms_merged_into on firms (merged_into) where merged_into is not null;

-- One review row per unordered pair, so re-running resolution never duplicates.
create unique index firm_merge_review_pair
  on firm_merge_review (tenant_id, least(firm_a, firm_b), greatest(firm_a, firm_b));

-- Counts and notes per scoring run (candidates, excluded by reason, tiers).
alter table scoring_runs add column stats jsonb not null default '{}'::jsonb;
create index firm_scores_tenant_run on firm_scores (tenant_id, run_id, score desc);

-- Config-derived exclusion rules are replaced on each sync; manual ones stay.
alter table exclusions add column source text not null default 'manual' check (source in ('config','manual','system'));

create index firm_product_codes_firm on firm_product_codes (firm_id);
create index firm_brands_firm on firm_brands (firm_id);
