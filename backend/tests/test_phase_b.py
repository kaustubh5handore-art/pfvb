"""Phase B tests — session secret / bearer credential hardening.

The web session credential is the PAIR (session_id, session_secret):
the secret is server-generated (`secrets` module), returned exactly once
by POST /api/session/init, and stored server-side ONLY as a SHA-256 hex
digest. Every grievance operation verifies it; a leaked session_id alone
grants nothing, and every auth failure answers 401 with one generic
message so session existence is never revealed.

All database access is faked — no test touches Supabase.
"""

import logging
import re
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from main import app
from services.session_credentials import (
    generate_session_secret,
    hash_session_secret,
    verify_session_secret,
)

client = TestClient(app)

SESSION_A = "d3acc704-b582-4806-b58d-14bafb6badbc"
SESSION_B = "b2c3d4e5-1111-4222-8333-aeaeaeaeaeae"
SECRET_A = generate_session_secret()
SECRET_B = generate_session_secret()
HASH_A = hash_session_secret(SECRET_A)

GENERIC_401 = {"detail": "Invalid session credentials."}


def cred_row(session_id: str, secret: str | None) -> dict:
    return {
        "id": f"user-row-{session_id[:8]}",
        "session_secret_hash": hash_session_secret(secret) if secret else None,
    }


# --- Crypto helpers ---------------------------------------------------------


def test_generated_secret_is_high_entropy_urlsafe():
    s = generate_session_secret()
    assert len(s) >= 40
    assert re.fullmatch(r"[A-Za-z0-9_-]+", s)
    assert generate_session_secret() != s  # never repeats


def test_hash_is_one_way_digest_and_verify_is_constant_time_safe():
    stored = hash_session_secret(SECRET_A)
    assert stored.startswith("sha256$") and len(stored) == len("sha256$") + 64
    # plaintext must not be recoverable or present in the digest
    assert SECRET_A not in stored
    assert verify_session_secret(SECRET_A, stored) is True
    assert verify_session_secret(SECRET_B, stored) is False
    assert verify_session_secret(None, stored) is False
    assert verify_session_secret(SECRET_A, None) is False
    # legacy/unknown digest formats never verify
    assert verify_session_secret(SECRET_A, "md5$abc") is False
    assert verify_session_secret(SECRET_A, "garbage") is False
    # supplying the STORED DIGEST as the secret must fail (hash-of-hash)
    assert verify_session_secret(stored, stored) is False


# --- Session establishment: POST /api/session/init --------------------------


def test_init_returns_secret_once():
    with patch("services.db.create_web_session", new=AsyncMock(return_value=True)) as create:
        resp = client.post("/api/session/init", json={"session_id": SESSION_A})
    assert resp.status_code == 201
    secret = resp.json()["session_secret"]
    assert len(secret) >= 40 and re.fullmatch(r"[A-Za-z0-9_-]+", secret)
    # the stored value is the digest OF the returned secret
    stored_hash = create.call_args.args[1]
    assert verify_session_secret(secret, stored_hash) is True


def test_plaintext_secret_is_never_persisted():
    with patch("services.db.create_web_session", new=AsyncMock(return_value=True)) as create:
        resp = client.post("/api/session/init", json={"session_id": SESSION_A})
    secret = resp.json()["session_secret"]
    stored_hash = create.call_args.args[1]
    assert secret not in stored_hash
    assert "session_secret" not in create.call_args.args[0]  # identifier only


def test_init_is_idempotent_safe_secret_never_reissued():
    with patch("services.db.create_web_session", new=AsyncMock(return_value=False)):
        resp = client.post("/api/session/init", json={"session_id": SESSION_A})
    assert resp.status_code == 409
    assert "session_secret" not in resp.text


def test_init_malformed_session_id_rejected():
    resp = client.post("/api/session/init", json={"session_id": "not-a-uuid"})
    assert resp.status_code == 422


def test_init_db_outage_is_503_not_500():
    with patch("services.db.create_web_session", new=AsyncMock(side_effect=RuntimeError("db down"))):
        resp = client.post("/api/session/init", json={"session_id": SESSION_A})
    assert resp.status_code == 503


def test_init_is_post_only_secret_cannot_ride_a_url():
    resp = client.get("/api/session/init", params={"session_id": SESSION_A})
    assert resp.status_code == 405


# --- Grievance history: both credential halves required ---------------------


def _history_row(row_id: str) -> dict:
    return {
        "id": row_id,
        "ministry_or_department": "m",
        "urgency": "low",
        "subject": "s",
        "formal_complaint_text": "t",
        "missing_information": [],
        "created_at": "2026-01-01T00:00:00",
    }


def test_history_correct_pair_succeeds():
    rows = [_history_row("g1")]
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A)),
    ), patch("services.db.get_grievances_for_user", new=AsyncMock(return_value=rows)):
        resp = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_A, "session_secret": SECRET_A},
        )
    assert resp.status_code == 200
    assert [r["id"] for r in resp.json()] == ["g1"]


def test_history_wrong_secret_rejected():
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A)),
    ):
        resp = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_A, "session_secret": SECRET_B},
        )
    assert resp.status_code == 401
    assert resp.json() == GENERIC_401


def test_history_missing_secret_rejected():
    with patch("services.db.get_user_credential", new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A))):
        resp = client.post("/api/grievance/history", json={"session_id": SESSION_A})
    assert resp.status_code == 422


def test_history_session_id_alone_rejected():
    # same as missing secret: the body must carry BOTH halves
    with patch("services.db.get_user_credential", new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A))):
        resp = client.post("/api/grievance/history", json={"session_id": SESSION_A})
    assert resp.status_code == 422
    assert "session_secret" in resp.text


def test_history_foreign_secret_rejected():
    """Another session's VALID secret must not open this session."""
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A)),
    ):
        resp = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_A, "session_secret": SECRET_B},
        )
    assert resp.status_code == 401


def test_history_unknown_session_rejected_without_existence_leak():
    """Unknown session_id and wrong secret must be indistinguishable."""
    with patch("services.db.get_user_credential", new=AsyncMock(return_value=None)):
        unknown = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_B, "session_secret": SECRET_B},
        )
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A)),
    ):
        wrong = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_A, "session_secret": SECRET_B},
        )
    assert unknown.status_code == wrong.status_code == 401
    assert unknown.json() == wrong.json() == GENERIC_401


def test_history_legacy_row_without_hash_rejected():
    """Pre-Phase-B rows (digest NULL) can never pass verification."""
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(return_value=cred_row(SESSION_A, None)),
    ):
        resp = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_A, "session_secret": SECRET_A},
        )
    assert resp.status_code == 401


def test_history_malformed_session_id_rejected():
    resp = client.post(
        "/api/grievance/history",
        json={"session_id": "not-a-uuid", "session_secret": SECRET_A},
    )
    assert resp.status_code == 422
    assert "valid UUID" in resp.text


def test_history_cross_session_isolation_preserved():
    """Phase A's core property, now with secrets: B's pair never sees A's rows."""
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(side_effect=lambda sid: cred_row(sid, SECRET_A if sid == SESSION_A else SECRET_B)),
    ), patch(
        "services.db.get_grievances_for_user",
        new=AsyncMock(return_value=[_history_row("a-row")]),
    ) as history:
        ok = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_A, "session_secret": SECRET_A},
        )
        other = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_B, "session_secret": SECRET_B},
        )
        forged = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_A, "session_secret": SECRET_B},
        )
    assert ok.status_code == 200 and other.status_code == 200
    assert forged.status_code == 401
    # each history read was scoped to the VERIFIED row's user id
    user_ids = {call.args[0] for call in history.call_args_list}
    assert user_ids == {"user-row-d3acc704", "user-row-b2c3d4e5"}


# --- Grievance filing: credential verified before quota is spent ------------


def _patch_filing(secret_row):
    return (
        patch("services.db.get_user_credential", new=AsyncMock(return_value=secret_row)),
        patch(
            "routers.grievance.generate_grievance_fields",
            new=MagicMock(return_value={"subject": "s", "formal_complaint_text": "t"}),
        ),
        patch(
            "services.db.save_grievance",
            new=AsyncMock(return_value={"id": "g9", "ministry_or_department": "m", "urgency": "low",
                                        "subject": "s", "formal_complaint_text": "t",
                                        "missing_information": []}),
        ),
    )


def test_filing_with_valid_credentials_still_works():
    cred, gemini, save = _patch_filing(cred_row(SESSION_A, SECRET_A))
    with cred, gemini, save as save_mock:
        resp = client.post(
            "/api/grievance",
            json={"spoken_complaint": "my pension is delayed",
                  "language": "en",
                  "session_id": SESSION_A,
                  "session_secret": SECRET_A},
        )
    assert resp.status_code == 200
    # the grievance is saved against the VERIFIED user row's id
    assert save_mock.call_args.args[0] == "user-row-d3acc704"


def test_filing_with_wrong_secret_rejected_before_gemini():
    cred, gemini, save = _patch_filing(cred_row(SESSION_A, SECRET_A))
    with cred, gemini as gemini_mock, save:
        resp = client.post(
            "/api/grievance",
            json={"spoken_complaint": "my pension is delayed",
                  "language": "en",
                  "session_id": SESSION_A,
                  "session_secret": SECRET_B},
        )
    assert resp.status_code == 401
    gemini_mock.assert_not_called()  # bad credentials never burn Gemini quota


def test_filing_missing_secret_rejected():
    with patch("services.db.get_user_credential", new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A))):
        resp = client.post(
            "/api/grievance",
            json={"spoken_complaint": "x", "language": "en", "session_id": SESSION_A},
        )
    assert resp.status_code == 422


# --- Database failures: infrastructure errors are never auth results --------


def test_credential_lookup_outage_is_503_not_401():
    """A Supabase outage during credential verification must answer 503 on
    BOTH grievance endpoints — never 401 (which would misreport a service
    failure as bad credentials) and never a raw 500 with internals."""
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(side_effect=RuntimeError("db down")),
    ):
        history = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_A, "session_secret": SECRET_A},
        )
        filing = client.post(
            "/api/grievance",
            json={"spoken_complaint": "x", "language": "en",
                  "session_id": SESSION_A, "session_secret": SECRET_A},
        )
    assert history.status_code == 503
    assert filing.status_code == 503
    for resp in (history, filing):
        assert resp.json() == {"detail": "Session service temporarily unavailable."}
        assert "db down" not in resp.text
        assert "RuntimeError" not in resp.text


def test_history_db_outage_returns_empty_list_not_500():
    """History degrades to [] when Supabase fails so the page still renders
    instead of surfacing a raw 500."""
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A)),
    ), patch(
        "services.db.get_grievances_for_user",
        new=AsyncMock(side_effect=RuntimeError("db down")),
    ):
        resp = client.post(
            "/api/grievance/history",
            json={"session_id": SESSION_A, "session_secret": SECRET_A},
        )
    assert resp.status_code == 200
    assert resp.json() == []


def test_filing_save_failure_is_502_with_safe_detail():
    """A failed grievance save answers 502 with the honest, generic message;
    database internals never reach the client."""
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A)),
    ), patch(
        "routers.grievance.generate_grievance_fields",
        new=MagicMock(return_value={"subject": "s", "formal_complaint_text": "t"}),
    ), patch(
        "services.db.save_grievance",
        new=AsyncMock(side_effect=RuntimeError("relation does not exist")),
    ):
        resp = client.post(
            "/api/grievance",
            json={"spoken_complaint": "my pension is delayed", "language": "en",
                  "session_id": SESSION_A, "session_secret": SECRET_A},
        )
    assert resp.status_code == 502
    assert "relation does not exist" not in resp.text
    assert resp.json()["detail"] == (
        "Could not save the complaint right now. It was understood — please try again shortly."
    )


# --- Hygiene: secrets never in logs or URLs ---------------------------------


def test_secret_never_appears_in_logs(caplog):
    with caplog.at_level(logging.DEBUG):
        with patch("services.db.get_user_credential", new=AsyncMock(return_value=cred_row(SESSION_A, SECRET_A))):
            client.post(
                "/api/grievance/history",
                json={"session_id": SESSION_A, "session_secret": SECRET_A},
            )
        with patch("services.db.create_web_session", new=AsyncMock(return_value=True)):
            client.post("/api/session/init", json={"session_id": SESSION_A})
        with patch("services.db.get_user_credential", new=AsyncMock(return_value=None)):
            client.post(
                "/api/grievance/history",
                json={"session_id": SESSION_A, "session_secret": SECRET_A},
            )
    joined = caplog.text
    assert SECRET_A not in joined
    assert HASH_A not in joined


def test_secret_cannot_travel_in_urls():
    """Both credential-bearing endpoints are POST-only, so no URL — and thus
    no access-log or proxy log line — can ever carry the secret."""
    assert client.get("/api/grievance/history").status_code == 405
    assert client.get("/api/session/init").status_code == 405
    assert client.get("/api/grievance").status_code == 405


def test_rate_limit_still_enforced_on_init():
    # DB faked out: the limiter must count requests regardless of outcome.
    with patch("services.db.create_web_session", new=AsyncMock(return_value=True)):
        statuses = [
            client.post("/api/session/init", json={"session_id": SESSION_A}).status_code
            for _ in range(11)
        ]
    assert 429 in statuses


# --- Structural guarantees ---------------------------------------------------


def test_migration_adds_column_without_weakening_rls():
    backend_dir = Path(__file__).resolve().parents[1]
    migration = (backend_dir / "supabase" / "migrations" / "002_session_secret_hash.sql").read_text(
        encoding="utf-8"
    )
    assert "ADD COLUMN IF NOT EXISTS session_secret_hash TEXT" in migration
    banned = ("CREATE POLICY", "DROP POLICY", "GRANT ", "REVOKE ", "DISABLE ROW LEVEL")
    assert not any(term in migration.upper() for term in banned)
    # the C-1 hardening migration is untouched and still in place
    rls = (backend_dir / "supabase" / "migrations" / "001_rls_hardening.sql").read_text(
        encoding="utf-8"
    )
    assert "ENABLE ROW LEVEL" in rls.upper()


def test_unauthenticated_history_helper_is_gone():
    """The old identifier-based history lookup (no secret check) must not
    exist anywhere in backend source — only the verified path remains."""
    backend_dir = Path(__file__).resolve().parents[1]
    offenders = []
    for path in backend_dir.rglob("*.py"):
        if ".venv" in path.parts or "__pycache__" in path.parts or "tests" in path.parts:
            continue
        if "get_grievance_history" in path.read_text(encoding="utf-8", errors="ignore"):
            offenders.append(path.name)
    assert offenders == []
