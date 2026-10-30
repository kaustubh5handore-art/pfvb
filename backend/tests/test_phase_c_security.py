"""Phase C security-hardening and backup verification tests.

Covers:
1. Migration 003: Analytics tables (sessions, navigation_events) RLS hardening.
   Enables RLS, drops permissive anon policies, revokes anon privileges, ensuring
   backend-only, deny-by-default access model across all 4 application tables.
2. Verification script (verify_restore.sh):
   Checks all four application tables for existence, RLS enablement, empty policy set
   (deny-by-default), and session_secret_hash integrity.
3. Backup & Restore Drill Workflows:
   - Tooling versions (PostgreSQL 17, age).
   - Safe artifact resolution (workflow_run.id).
   - Privilege and secret boundaries (staging-only restore target, no unencrypted leaks).
"""

from pathlib import Path
import re


def test_migration_003_hardens_analytics_rls():
    backend_dir = Path(__file__).resolve().parents[1]
    migration_path = backend_dir / "supabase" / "migrations" / "003_analytics_rls_hardening.sql"
    assert migration_path.exists(), "003_analytics_rls_hardening.sql must exist"

    content = migration_path.read_text(encoding="utf-8")

    # Must enable RLS on both analytics tables
    assert "ALTER TABLE IF EXISTS SESSIONS ENABLE ROW LEVEL SECURITY" in content.upper()
    assert "ALTER TABLE IF EXISTS NAVIGATION_EVENTS ENABLE ROW LEVEL SECURITY" in content.upper()

    # Must revoke permissions from anon
    assert "REVOKE ALL ON SESSIONS FROM ANON" in content.upper()
    assert "REVOKE ALL ON NAVIGATION_EVENTS FROM ANON" in content.upper()

    # Must drop permissive policies
    assert "DROP POLICY IF EXISTS SESSIONS_ANON" in content.upper()
    assert "DROP POLICY IF EXISTS NAVIGATION_EVENTS_ANON" in content.upper()

    # Must NOT weaken existing tables
    assert "DISABLE ROW LEVEL" not in content.upper()
    assert "CREATE POLICY" not in content.upper()


def test_migrations_chain_preserves_all_tables_deny_by_default():
    backend_dir = Path(__file__).resolve().parents[1]
    migrations_dir = backend_dir / "supabase" / "migrations"

    m001 = (migrations_dir / "001_rls_hardening.sql").read_text(encoding="utf-8")
    m002 = (migrations_dir / "002_session_secret_hash.sql").read_text(encoding="utf-8")
    m003 = (migrations_dir / "003_analytics_rls_hardening.sql").read_text(encoding="utf-8")

    # 001 covers users and grievances
    assert "ALTER TABLE PFVB_USERS ENABLE ROW LEVEL SECURITY" in m001.upper()
    assert "ALTER TABLE PFVB_GRIEVANCES ENABLE ROW LEVEL SECURITY" in m001.upper()
    assert "REVOKE ALL ON PFVB_USERS FROM ANON" in m001.upper()
    assert "REVOKE ALL ON PFVB_GRIEVANCES FROM ANON" in m001.upper()

    # 002 adds session_secret_hash column
    assert "ADD COLUMN IF NOT EXISTS SESSION_SECRET_HASH TEXT" in m002.upper()

    # 003 covers sessions and navigation_events
    assert "ENABLE ROW LEVEL SECURITY" in m003.upper()
    assert "REVOKE ALL ON SESSIONS FROM ANON" in m003.upper()
    assert "REVOKE ALL ON NAVIGATION_EVENTS FROM ANON" in m003.upper()


def test_verify_restore_script_covers_all_four_tables():
    repo_dir = Path(__file__).resolve().parents[2]
    script_path = repo_dir / "scripts" / "backup" / "verify_restore.sh"
    assert script_path.exists(), "verify_restore.sh must exist"

    content = script_path.read_text(encoding="utf-8")

    # Table presence check covers all 4 tables
    for tbl in ("sessions", "navigation_events", "pfvb_users", "pfvb_grievances"):
        assert tbl in content, f"verify_restore.sh must check {tbl}"

    # RLS enablement check must cover all 4 tables
    rls_section = re.search(r"# --- 2\. RLS enabled.*?(?=# --- 3)", content, re.DOTALL)
    assert rls_section is not None
    for tbl in ("sessions", "navigation_events", "pfvb_users", "pfvb_grievances"):
        assert tbl in rls_section.group(0), f"RLS check must verify {tbl}"

    # Policy count must be 0 (deny-by-default) across all 4 tables
    policy_section = re.search(r"# --- 3\. deny-by-default.*?(?=# --- 4)", content, re.DOTALL)
    assert policy_section is not None
    for tbl in ("pfvb_users", "pfvb_grievances", "sessions", "navigation_events"):
        assert tbl in policy_section.group(0), f"Policy check must verify {tbl}"

    # Digest regex check preserved
    assert "^sha256\\$[0-9a-f]{64}$" in content


def test_database_restore_drill_workflow_hygiene():
    repo_dir = Path(__file__).resolve().parents[2]
    drill_path = repo_dir / ".github" / "workflows" / "database-restore-drill.yml"
    assert drill_path.exists(), "database-restore-drill.yml must exist"

    content = drill_path.read_text(encoding="utf-8")

    # Installs age encryption tool
    assert "apt-get install -y -qq age" in content

    # Verifies PostgreSQL 17 client
    assert "postgresql-client-17" in content
    assert "pg_restore must be PostgreSQL 17.x" in content

    # Uses safe artifact run_id resolution (.workflow_run.id)
    assert "workflow_run.id" in content

    # Structurally cannot touch production database: production secrets never in env
    assert "secrets.SUPABASE_PGPASSWORD" not in content
    assert "secrets.STAGING_PGPASSWORD" in content

    # Decrypted dump is deleted after restore
    assert "rm -f /tmp/restore.dump" in content


def test_database_backup_workflow_hygiene():
    repo_dir = Path(__file__).resolve().parents[2]
    backup_path = repo_dir / ".github" / "workflows" / "database-backup.yml"
    assert backup_path.exists(), "database-backup.yml must exist"

    content = backup_path.read_text(encoding="utf-8")

    # Backs up custom format + schema only
    assert "pg_dump --format=custom" in content
    assert "pg_dump --schema-only" in content

    # Verifies archive listing contains all 4 tables
    for tbl in ("pfvb_users", "pfvb_grievances", "sessions", "navigation_events"):
        assert tbl in content

    # Encrypts with age and deletes plaintext dumps
    assert "age -r" in content
    assert "rm -f" in content

    # Sets artifact retention
    assert "retention-days: 30" in content
