-- Phase 8: radar cards, lesson proposals, settings.

alter table radar_items
  add column if not exists ai_call_id bigint references ai_calls(id),
  add column if not exists matching_firms int,
  add column if not exists decided_at timestamptz,
  add column if not exists card_error text;

alter table lessons
  add column if not exists week date;

-- The weekly reflector proposes a given tone/content lesson once per tenant.
create unique index if not exists lessons_text_once
  on lessons (tenant_id, kind, md5(lower(text))) where kind in ('tone', 'content');

-- radar_items and lessons already have table-level select for app_user (0002).
