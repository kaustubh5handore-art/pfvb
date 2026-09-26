-- ============================================================
-- PFVB RLS hardening — pfvb_users / pfvb_grievances
--
-- Run this in the Supabase SQL Editor (Dashboard → SQL Editor).
-- Idempotent: safe to run more than once.
--
-- VERIFIED CURRENT STATE (live probe, 2026-09-27):
--   RLS is ALREADY ENABLED on both tables and there are NO permissive
--   policies — anonymous INSERT is denied with 42501. This migration makes
--   that state explicit and adds one defence-in-depth revoke.
--
-- Architecture decision: the tables are deny-by-default for every role
-- except service_role (which always bypasses RLS). The FastAPI backend is
-- the ONLY intended writer/reader, using SUPABASE_SERVICE_ROLE_KEY kept
-- server-side. The browser never receives any Supabase credential.
--
-- There are deliberately NO "USING (true)" / "WITH CHECK (true)" policies
-- here: the app has no server-issued user identity, so per-user RLS policies
-- cannot be expressed honestly. Deny-all for direct access + a single
-- trusted server process is the correct model for this application.
-- ============================================================

-- 1. Ensure RLS is enabled (no-op if already on — it is, verified live).
alter table pfvb_users enable row level security;
alter table pfvb_grievances enable row level security;

-- 2. Force the policy set to be EMPTY (deny-by-default). If any policy was
--    ever added by mistake, this removes it. Running with zero policies is
--    the intended final state.
drop policy if exists pfvb_users_anon_all on pfvb_users;
drop policy if exists pfvb_grievances_anon_all on pfvb_grievances;
drop policy if exists pfvb_users_public_read on pfvb_users;
drop policy if exists pfvb_grievances_public_read on pfvb_grievances;

-- 3. Defence-in-depth (optional but recommended): remove the anon role's
--    direct table grants entirely. service_role is unaffected (it bypasses
--    RLS and keeps its own grants), so the backend keeps working.
revoke all on pfvb_users from anon;
revoke all on pfvb_grievances from anon;

-- 4. Verification queries (run after the migration + after the Railway
--    service_role swap; expected results in comments):
-- select count(*) from pfvb_users;        -- as anon via SQL editor "anon" role: 0 rows / permission error
-- select count(*) from pfvb_grievances;   -- same
-- Then through the deployed backend: POST /api/grievance must return 200
-- and GET /api/grievance/history?session_id=... must return the filed row.
