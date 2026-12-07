-- Phase 5: spec intake (BUILD_PACK §4.3).

-- An intake is 'uploading' while its files arrive in chunks, then 'received'.
alter table intakes drop constraint intakes_status_check;
alter table intakes add constraint intakes_status_check
  check (status in ('uploading','received','extracted','checked','confirmed','replied','closed'));
alter table intakes add column upload_secret_hash text;
alter table intakes add column ip_hash text;
alter table intakes add column source text;
alter table intakes add column submitted_at timestamptz;
alter table intakes add column buyer_confirmed_at timestamptz;
alter table intakes add column sales_notified_at timestamptz;
create index intakes_tenant_created_idx on intakes (tenant_id, created_at desc);
create index intakes_ip_idx on intakes (ip_hash, created_at);

alter table intake_files add column created_at timestamptz not null default now();
alter table intake_files add column complete boolean not null default false;

-- File bytes (private). Read only by server code after a role check; app_user gets no grant.
create table intake_blobs (
  path text primary key,
  tenant_id uuid not null references tenants(id) on delete cascade,
  intake_id uuid not null references intakes(id) on delete cascade,
  data bytea not null default ''::bytea
);
alter table intake_blobs enable row level security;
create policy operator_write on intake_blobs for all using (is_operator()) with check (is_operator());
