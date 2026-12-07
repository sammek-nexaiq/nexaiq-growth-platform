-- Phase 4: outreach (BUILD_PACK §4.2).

-- One sequence per contact: a re-run of outreach-start can never start a second one.
create unique index outreach_sequences_contact_uq on outreach_sequences (tenant_id, contact_id);
create index outreach_sequences_firm_idx on outreach_sequences (firm_id);

-- One row per connected mailbox address.
create unique index mailboxes_address_uq on mailboxes (tenant_id, lower(address));
alter table mailboxes add column connected_at timestamptz;
alter table mailboxes add column last_error text;

-- Drafts: when the recipient's office-hours window opens (the draft is created at once, the approver sends then).
alter table outreach_messages add column send_after timestamptz;
alter table outreach_messages add column note text;
alter table outreach_messages add column drafted_at timestamptz;
create index outreach_messages_thread_idx on outreach_messages (gmail_thread_id) where gmail_thread_id is not null;
create index outreach_messages_due_idx on outreach_messages (status, due_at);

-- Replies: thread and triage results.
alter table replies add column gmail_thread_id text;
alter table replies add column summary text;
alter table replies add column wants_samples boolean;
alter table replies add column follow_up_after date;
alter table replies add column needs_human_input jsonb;
alter table replies add column triaged_at timestamptz;
alter table replies add column guard_failures jsonb;
alter table replies add column triage_source text check (triage_source in ('agent','keyword'));
create index replies_sequence_idx on replies (sequence_id);

-- app_user reads mailboxes column by column (the token column stays hidden).
grant select (connected_at, last_error) on public.mailboxes to app_user;
