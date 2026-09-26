# SECURITY_STATUS.md

**Project:** PFVB — PathFinder + VoiceBridge + Assistive Suite
**Last updated:** 2026-09-27
**Scope of this document:** Supabase access-control closure (finding C-1) and the current, honest security posture of the application.

> **This document is not a claim of 100% security.** No such claim is possible.
> It records what was verified, what remains open, and what was deliberately
> accepted. Every statement below is backed by a test or inspection performed
> against the real system (dates and methods noted inline).

---

## 1. C-1 Root Cause

**Original finding (from the full security audit):** `pfvb_users` (device
session identifiers + language preference) and `pfvb_grievances` (complaint
text people filed) were suspected of being publicly readable because the
backend connected with the public `anon` key.

**Corrected root cause (established by live probing, not assumption):**

- **RLS was already enabled** on both tables with **zero permissive
  policies** — anonymous `INSERT` was denied with PostgreSQL error `42501`
  (row-level security violation). Nothing was ever publicly readable.
- Both tables held **0 rows** — so there was **no data exposure**, ever.
- The *actual* defect ran the other way: because RLS denied writes for the
  `anon` key **and the backend also used the `anon` key**, every grievance
  save was silently rejected by the database. The complaint-filing feature
  was **broken in production from launch** (each attempt returned HTTP 500
  via an unguarded `get_or_create_user` call; history was always empty).
- Contributing cause: there was no migration/policy management for Supabase
  at all — the schema existed only as SQL in the README, so nobody had a
  place to state (or verify) the intended access-control model.

## 2. Corrected Architecture

Chosen model — **backend-only privileged access with deny-by-default RLS**:

```
Browser  (holds NO Supabase credential of any kind)
   ↓  HTTPS, bearer-less (session_id in localStorage for UX only)
Next.js frontend  (zero Supabase SDK; single NEXT_PUBLIC_* var = backend URL)
   ↓  HTTPS
FastAPI backend  (holds SUPABASE_SERVICE_ROLE_KEY, server-side only)
   ↓  parameterised PostgREST calls only
Supabase Postgres
   ├── sessions, navigation_events      → RLS with permissive anon policies
   │                                     (non-personal analytics; verified working)
   └── pfvb_users, pfvb_grievances      → RLS enabled, ZERO policies
                                          = deny everyone except service_role
```

Why not per-user RLS policies: the application has no server-issued user
identity (deliberate accessibility trade-off). Inventing an authentication
system to make `USING (auth.uid() = user_id)` policies possible would be a
larger architectural change than the problem requires — and dishonest if the
identity layer doesn't exist. Deny-all direct access + a single trusted
server process is the model that matches the app as it actually is.

## 3. RLS Status

| Table | RLS | Policies | Verified behaviour (live, 2026-09-27) |
|---|---|---|---|
| `pfvb_users` | ✅ enabled | none (deny-by-default) | anon SELECT → 0 rows; INSERT/UPDATE/DELETE denied |
| `pfvb_grievances` | ✅ enabled | none (deny-by-default) | anon SELECT → 0 rows **while a real row existed**; INSERT/UPDATE/DELETE denied |
| `sessions` | ✅ enabled | permissive anon INSERT/SELECT | analytics inserts work; non-personal data only |
| `navigation_events` | ✅ enabled | permissive anon INSERT/SELECT | 463 events; no personal fields |

The formal record of this state lives in
`backend/supabase/migrations/001_rls_hardening.sql` (idempotent; includes an
optional `revoke all … from anon` defence-in-depth step).

## 4. Backend Service-Role Design

- `SUPABASE_SERVICE_ROLE_KEY` is read **only** by
  `backend/services/db.py::_get_client()` — the single Supabase client
  factory in the codebase.
- It takes precedence over `SUPABASE_ANON_KEY` (which remains as a
  local-development fallback). Which privilege level is active is logged as
  a **name only** — a dedicated test asserts the key value never appears in
  any log output.
- The name exists in exactly four files: `.env.example` (empty template),
  `services/db.py`, the migration SQL (comment), and the privilege test.
- Verified absent from: the frontend codebase, all `NEXT_PUBLIC_*`
  variables, the live production JS bundle (8 chunks scanned), every API
  response, all log output, and the entire git history.
- Routers perform **zero** `getenv` calls — environment values never reach
  the HTTP response layer.

## 5. Anonymous Access Test Results (production, 2026-09-27)

Probes executed with the public anon key **while the table provably
contained a real grievance** (created moments earlier through the
authorized backend path):

| Probe | Result |
|---|---|
| anon SELECT `pfvb_grievances` | **PASS** — 0 rows returned despite 1 existing |
| anon SELECT `pfvb_users` | **PASS** — 0 rows returned |
| anon INSERT `pfvb_grievances` | **PASS** — denied (42501) |
| anon UPDATE `pfvb_grievances` | **PASS** — denied (0 rows matched) |
| anon DELETE `pfvb_grievances` | **PASS** — denied (0 rows deleted) |

## 6. Cross-Session Isolation Result

**PASS with a documented boundary.** The history endpoint
(`GET /api/grievance/history?session_id=…`) filters strictly by session_id.
A different session_id returned `[]` for a session that had a stored
grievance. **The boundary is the session_id itself:** whoever knows a
session UUID can read that session's grievance history. There is no
authentication layer above this. See §8/§9 — treat session UUIDs as
bearer credentials; do not share them.

## 7. Secret Exposure Result

- Full git-history scan (all commits, all content): **0** matches for
  AI-key, JWT, service-token, or bearer-token value patterns.
- `.env` is git-ignored and was never committed.
- Live production frontend bundle (all chunks): no `SERVICE_ROLE` string,
  no key-pattern matches.
- Logging audit: no phone numbers, complaint text, transcripts, key values,
  or tokens in any log statement (verified by grep across all routers and
  services; the privilege-selection test enforces the key case).

## 8. Remaining Risks (open, known, tracked)

1. **No user authentication exists.** Anyone with the URL can use every
   feature; grievance history is bounded only by session UUID knowledge
   (§6). This is a deliberate accessibility-first trade-off, not an
   oversight — but it bounds what "secure" means for this app.
2. **`session_id` is the history-access boundary** (see §6). If the app
   ever stores truly sensitive complaint data for real users, an
   authentication layer must be added before this boundary is acceptable.
3. **Backups are not configured** (Supabase free tier). Data loss would be
   permanent for stored grievances.
4. **Monitoring is logs-only** (Railway logs + an Impact dashboard). No
   uptime alerting, no error-rate alerting.
5. **Face-unlock on `/access` is demo-grade** — a printed photo can spoof
   it; stated in the UI and code. It gates convenience features only and
   never locks anyone out of the app.
6. **Rate limiting is in-memory per instance** (slowapi default) — it
   resets on redeploy and does not share state across replicas. A Redis
   URL makes it durable (already supported by the cache layer).

## 9. Accepted Risks (reviewed, consciously not fixed now)

1. **Next.js 14.x is EOL** — `npm audit` reports 23 advisories fixed only
   in Next 15/16 (a breaking major migration, deferred on purpose before
   the hackathon demo). Compensating controls verified in the audit:
   zero `next/image` usage + `images.unoptimized: true` (optimizer CVE
   surface removed), no `middleware.ts`, no Server Actions, no websockets,
   production served by Vercel (Linux), dev server bound to localhost.
   The migration to Next 15/16 is **planned** post-demo.
2. **Gemini free tier** handles sensitive text under Google's free-tier
   data terms — documented trade-off, revisit before real users at scale
   (noted in README and `.env.example`).
3. **`joblib.load` of the committed emotion-classifier artifact** — safe
   because the file is a first-party build artifact, never user input.
4. **In-memory analytics fallback** when Supabase is unavailable — data
   is intentionally discarded rather than queued.

## 10. Next Recommended Security Tasks (priority order)

1. **Add CI** — GitHub Action running `pytest` + `npm run build` on every
   push, so the 30-test suite (including the security-control tests) can
   never be skipped silently.
2. **Uptime + error alerting** — free monitor on `/api/health`
   (e.g. UptimeRobot) and Railway failure notifications.
3. **Next 15/16 migration** — scheduled (post-demo); closes the EOL
   advisory list.
4. **Backup policy** — enable Supabase backups or a scheduled export;
   define a grievance retention period (with a deletion cron) before real
   users depend on the feature.
5. **Authentication decision** — if real users file real grievances,
   choose an auth model (e.g. Supabase phone OTP) so history access can
   move from session-UUID-bound to identity-bound with per-user RLS.
6. **Durable rate limiting** — set `REDIS_URL` on Railway so limiter state
   survives redeploys and spans replicas.

---

## Verification Provenance

| Claim | Method |
|---|---|
| RLS enabled / policies absent | Live anon INSERT probe (42501) + SQL review |
| Anon read/write/update/delete denied | Live probes with the public key against a table containing real data |
| Authorized backend path works | Production `POST /api/grievance` → 200 + structured record; history retrieval → row returned |
| Cross-session isolation | Production history query with a foreign session_id → `[]` |
| No secret in frontend | All 8 live JS chunks scanned (name + value patterns) |
| No secret in git | Full-history content scan, all commits |
| No secret in logs | Code audit + dedicated log-assertion test |
| Privilege selection logic | 4 unit tests (service-role preferred, anon fallback, value never logged, clean error when unconfigured) |

*Status: operationally closed for C-1 on 2026-09-27. Revisit §8/§9 items on
the schedule in §10. This document should be updated whenever the
authentication model, the Supabase schema, or the dependency major versions
change.*
