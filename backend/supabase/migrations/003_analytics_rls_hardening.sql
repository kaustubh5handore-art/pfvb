-- ============================================================
-- PFVB RLS hardening — sessions / navigation_events (Phase C)
--
-- Run this in the Supabase SQL Editor (Dashboard → SQL Editor).
-- Idempotent: safe to run more than once.
--
-- ARCHITECTURE DECISION:
--   The browser never talks to Supabase directly (zero frontend SDK).
--   The FastAPI backend is the ONLY reader and writer, using
--   SUPABASE_SERVICE_ROLE_KEY server-side, which bypasses RLS.
--   Direct PostgREST access via the public anon key must be closed to:
--     1. Prevent unauthenticated enumeration of session UUIDs and timestamps.
--     2. Prevent unauthenticated enumeration of navigation telemetry and latencies.
--     3. Prevent arbitrary insertion or spam of synthetic sessions/events.
--     4. Prevent unauthenticated deletion or truncation of analytics.
--
--   Deny-by-default with zero policies matches the security model
--   already established for pfvb_users and pfvb_grievances in 001.
-- ============================================================

-- 1. Ensure RLS is enabled on sessions and navigation_events
alter table if exists sessions enable row level security;
alter table if exists navigation_events enable row level security;

-- 2. Drop any existing permissive anon/public policies (empty policy set = deny-by-default)
drop policy if exists sessions_anon_all on sessions;
drop policy if exists sessions_anon_insert on sessions;
drop policy if exists sessions_anon_select on sessions;
drop policy if exists sessions_public_read on sessions;

drop policy if exists navigation_events_anon_all on navigation_events;
drop policy if exists navigation_events_anon_insert on navigation_events;
drop policy if exists navigation_events_anon_select on navigation_events;
drop policy if exists navigation_events_public_read on navigation_events;

-- Also remove any other policy defined on these tables in public schema
do $$
declare
    pol record;
begin
    for pol in (
        select schemaname, tablename, policyname
        from pg_policies
        where schemaname = 'public' and tablename in ('sessions', 'navigation_events')
    ) loop
        execute format('drop policy if exists %I on %I.%I', pol.policyname, pol.schemaname, pol.tablename);
    end loop;
end $$;

-- 3. Defence-in-depth: revoke all direct table privileges from the anon role.
--    service_role is unaffected (it bypasses RLS and keeps full grants).
revoke all on sessions from anon;
revoke all on navigation_events from anon;
