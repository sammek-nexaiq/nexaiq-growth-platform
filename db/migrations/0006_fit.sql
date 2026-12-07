-- Phase 6: fit check replies (BUILD_PACK §4.4).
alter table fit_checks add column reply_draft_id text;
alter table fit_checks add column reply_guard jsonb;
create unique index fit_checks_intake_uq on fit_checks (intake_id);
