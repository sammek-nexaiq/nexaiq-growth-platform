-- Stand-in for Supabase Auth on plain Postgres (Railway).
-- 0001_init.sql (unchanged from the build pack) references auth.users and auth.uid();
-- this file provides both, plus magic-link tokens and sessions.

create schema if not exists auth;

create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  created_at timestamptz not null default now(),
  last_sign_in_at timestamptz
);

-- Current user for RLS. Set per transaction by lib/db.ts withUser():
--   select set_config('app.user_id', '<uuid>', true)
create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- Magic-link tokens: only the SHA-256 of the token is stored; single use; short expiry.
create table auth.login_tokens (
  token_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index login_tokens_user on auth.login_tokens (user_id, created_at desc);

-- Sessions: cookie holds a random id; only its SHA-256 is stored.
create table auth.sessions (
  id_hash text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);
create index sessions_user on auth.sessions (user_id);

-- Role used for every user-facing read: no login, select-only on granted tables,
-- subject to RLS (the connecting owner role bypasses RLS, this one does not).
do $$ begin
  create role app_user nologin;
exception when duplicate_object then null;
end $$;
grant app_user to current_user;

revoke all on schema auth from public;
grant usage on schema auth to app_user;
revoke all on function auth.uid() from public;
grant execute on function auth.uid() to app_user;
