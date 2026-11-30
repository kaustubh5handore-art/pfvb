#!/usr/bin/env bash
# PFVB restore-drill verification (Phase C).
#
# Run AFTER pg_restore has loaded a backup into a DISPOSABLE/staging
# database — NEVER against production. Checks that the restored target
# is a faithful, safe PFVB schema:
#
#   1. all four application tables exist
#   2. RLS is enabled on all four application tables (pfvb_users, pfvb_grievances,
#      sessions, navigation_events)
#   3. the policy set is EMPTY (deny-by-default; zero policies is
#      the intended final state across all application tables — no "USING (true)"
#      permissiveness or public anon access)
#   4. pfvb_users.session_secret_hash exists
#   5. every stored secret digest matches the Phase B format
#      ^sha256$[0-9a-f]{64}$  (i.e. no plaintext secrets were stored)
#   6. reports grievance/user/session/event row counts (informational)
#
# Usage (connection taken from the standard libpq environment):
#   PGHOST=... PGPORT=5432 PGUSER=... PGPASSWORD=... PGDATABASE=... \
#     ./scripts/backup/verify_restore.sh
#
# Exits non-zero on the first failed check.

set -euo pipefail

: "${PGHOST:?set PGHOST to the staging database host}"
: "${PGUSER:?set PGUSER}"
: "${PGDATABASE:?set PGDATABASE}"

psqlq() {
  # -X: ignore psqlrc; -q: quiet; -A -t: unaligned tuples-only output
  command psql -X -q -A -t -v ON_ERROR_STOP=1 "$@"
}

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS: $*"; }

# --- 1. tables exist ---------------------------------------------------------
for t in sessions navigation_events pfvb_users pfvb_grievances; do
  n="$(psqlq -c "select count(*) from information_schema.tables \
                 where table_schema='public' and table_name='${t}'")"
  [ "${n}" = "1" ] || fail "table ${t} missing from restored schema"
  pass "table ${t} exists"
done

# --- 2. RLS enabled on all application tables --------------------------------
for t in pfvb_users pfvb_grievances sessions navigation_events; do
  rls="$(psqlq -c "select c.relrowsecurity from pg_class c \
                   join pg_namespace n on n.oid = c.relnamespace \
                   where n.nspname='public' and c.relname='${t}'")"
  [ "${rls}" = "t" ] || fail "RLS not enabled on ${t}"
  pass "RLS enabled on ${t}"
done

# --- 3. deny-by-default policy set (must be EMPTY across all tables) ----------
policies="$(psqlq -c "select count(*) from pg_policies \
                      where schemaname='public' \
                        and tablename in ('pfvb_users','pfvb_grievances','sessions','navigation_events')")"
[ "${policies}" = "0" ] || fail "found ${policies} RLS policy/policies on application tables — deny-by-default violated"
pass "zero RLS policies on all four tables (deny-by-default intact)"

# --- 4. Phase B column exists -------------------------------------------------
col="$(psqlq -c "select count(*) from information_schema.columns \
                 where table_schema='public' and table_name='pfvb_users' \
                   and column_name='session_secret_hash'")"
[ "${col}" = "1" ] || fail "pfvb_users.session_secret_hash missing"
pass "pfvb_users.session_secret_hash exists"

# --- 5. no plaintext session secrets anywhere in the digest column -----------
# The regex travels via a psql variable (single-quoted in bash, so nothing is
# expanded by the shell): Postgres receives ^sha256\$[0-9a-f]{64}$ — a literal
# "sha256$" prefix, 64 hex chars, end anchor.
DIGEST_RE='^sha256\$[0-9a-f]{64}$'
bad="$(psqlq -v digest_re="${DIGEST_RE}" -c "select count(*) from pfvb_users \
                 where session_secret_hash is not null \
                   and session_secret_hash !~ :'digest_re'")"
[ "${bad}" = "0" ] || fail "${bad} pfvb_users rows have a session_secret_hash that is not a Phase B digest — plaintext secret suspected"
pass "every non-null session_secret_hash is a sha256-hex digest (no plaintext secrets)"

# --- 6. recoverable data (informational) -------------------------------------
users="$(psqlq -c "select count(*) from pfvb_users")"
grievances="$(psqlq -c "select count(*) from pfvb_grievances")"
sessions="$(psqlq -c "select count(*) from sessions")"
events="$(psqlq -c "select count(*) from navigation_events")"
echo "INFO: restored row counts — pfvb_users=${users}, pfvb_grievances=${grievances}, sessions=${sessions}, navigation_events=${events}"

echo ""
echo "RESTORE VERIFICATION: ALL CHECKS PASSED"
