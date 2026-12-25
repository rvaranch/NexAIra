-- ============================================================
-- NexAIra — Schema v3: one active session per learner
-- Run this in: Supabase Dashboard → SQL Editor → New Query
--
-- The newest login wins: when a learner signs in on a new device, the
-- portal records that login here and every other device signs out.
-- ============================================================

-- 1. ACTIVE SESSIONS TABLE (one row per learner)
create table if not exists active_sessions (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  session_id text not null,          -- Supabase session id of the current login
  device     text,                   -- browser info, for the trainer's reference
  updated_at timestamptz not null default now()
);

-- RLS: learners can read only their own row. Nobody can write directly;
-- writes go through claim_session(), which takes the session id from the
-- caller's own login token so it can't be faked.
alter table active_sessions enable row level security;

drop policy if exists "Users can read their own active session" on active_sessions;
create policy "Users can read their own active session"
  on active_sessions for select to authenticated
  using (user_id = auth.uid());

-- 2. CLAIM: make the caller's current login the active one
create or replace function claim_session(device_info text default null)
returns void
language sql
security definer
set search_path = public
as $$
  insert into active_sessions (user_id, session_id, device, updated_at)
  values (auth.uid(), auth.jwt() ->> 'session_id', left(device_info, 300), now())
  on conflict (user_id) do update
    set session_id = excluded.session_id,
        device     = excluded.device,
        updated_at = excluded.updated_at;
$$;

revoke all on function claim_session(text) from public, anon;
grant execute on function claim_session(text) to authenticated;

-- 3. REALTIME: lets other devices notice the change within seconds
--    (if this line errors with "already member of publication", ignore it)
alter publication supabase_realtime add table active_sessions;

-- ============================================================
-- Trainer tip: to see who is signed in where:
--   select u.email, a.device, a.updated_at
--   from active_sessions a join auth.users u on u.id = a.user_id
--   order by a.updated_at desc;
-- ============================================================
