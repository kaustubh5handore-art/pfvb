"""Phase A2 tests — application-level rate-limit identity.

Proves the slowapi key is derived as X-Real-IP → rightmost valid
X-Forwarded-For entry → socket peer, that malformed headers can never raise
or smuggle an attacker-controlled string through, and that the identity is
consumed by rate-limit bucketing ONLY (never session identity, grievance
ownership, or database access).
"""

import ipaddress
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from starlette.requests import Request

from main import app
from middleware.security import get_rate_limit_identity, limiter

client = TestClient(app)

FOREIGN_SESSION = "b2c3d4e5-1111-4222-8333-aeaeaeaeaeae"


def make_request(
    headers: dict[str, str] | None = None,
    peer: tuple[str, int] = ("10.0.0.9", 55555),
) -> Request:
    """Build a real Starlette Request from an ASGI scope, the same shape the
    limiter sees in production."""
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/",
        "query_string": b"",
        "headers": [
            (name.lower().encode("latin-1"), value.encode("latin-1"))
            for name, value in (headers or {}).items()
        ],
        "client": peer,
    }
    return Request(scope)


# --- Tests 1-6: source-order contract --------------------------------------


def test_1_x_real_ip_wins_over_xff():
    request = make_request(
        {"X-Real-IP": "1.2.3.4", "X-Forwarded-For": "9.9.9.9, 8.8.8.8"}
    )
    assert get_rate_limit_identity(request) == "1.2.3.4"


def test_2_rightmost_xff_when_no_real_ip():
    request = make_request({"X-Forwarded-For": "9.9.9.9, 8.8.8.8"})
    assert get_rate_limit_identity(request) == "8.8.8.8"


def test_3_malformed_xff_falls_back_to_socket_peer():
    request = make_request(
        {"X-Forwarded-For": "not-an-ip, <script>alert(1)</script>, ,"}
    )
    assert get_rate_limit_identity(request) == "10.0.0.9"


def test_4_ipv6_real_ip_supported():
    request = make_request({"X-Real-IP": "2001:db8::1"})
    identity = get_rate_limit_identity(request)
    assert identity == "2001:db8::1"
    assert ipaddress.ip_address(identity).version == 6


def test_5_rightmost_valid_entry_from_multiple():
    request = make_request({"X-Forwarded-For": "9.9.9.9, 8.8.8.8, 7.7.7.7"})
    assert get_rate_limit_identity(request) == "7.7.7.7"
    # A malformed rightmost entry is skipped, never trusted:
    request = make_request({"X-Forwarded-For": "9.9.9.9, 8.8.8.8, junk"})
    assert get_rate_limit_identity(request) == "8.8.8.8"


def test_6_no_forwarded_headers_uses_socket_peer():
    request = make_request()
    assert get_rate_limit_identity(request) == "10.0.0.9"


def test_malformed_real_ip_is_ignored_not_returned():
    """An attacker-controlled garbage X-Real-IP must never become the key —
    it degrades to the next source instead."""
    request = make_request(
        {"X-Real-IP": "injected-string", "X-Forwarded-For": "junk, 8.8.8.8"}
    )
    assert get_rate_limit_identity(request) == "8.8.8.8"


def test_never_returns_arbitrary_header_text():
    """Whatever the headers contain, the key is always a valid IP (or the
    documented 'unknown' degenerate) — never attacker-controlled text."""
    hostile = make_request(
        {
            "X-Real-IP": "admin",
            "X-Forwarded-For": "nope, ../../etc/passwd, 300.300.300.300",
        }
    )
    identity = get_rate_limit_identity(hostile)
    if identity != "unknown":
        ipaddress.ip_address(identity)  # raises unless it is a real IP


# --- Tests 7-8: behavioural limiter checks ---------------------------------


def test_7_thirty_one_rapid_requests_still_rate_limited():
    # Phase B: credential lookup is faked to None so every request 401s fast;
    # the limiter must still count them all.
    with patch("services.db.get_user_credential", new=AsyncMock(return_value=None)):
        statuses = [
            client.post(
                "/api/grievance/history",
                json={"session_id": FOREIGN_SESSION, "session_secret": "probe-secret-value-0123456789"},
                headers={"X-Real-IP": "198.51.100.10"},
            ).status_code
            for _ in range(31)
        ]
    assert 429 in statuses, f"expected a rate-limited response, got: {statuses}"
    # Phase B: the first 30 pass the limiter and fail auth (401); #31 is 429.
    assert statuses[:30] == [401] * 30


def test_8_two_identities_get_independent_buckets():
    with patch("services.db.get_user_credential", new=AsyncMock(return_value=None)):
        exhausted = [
            client.post(
                "/api/grievance/history",
                json={"session_id": FOREIGN_SESSION, "session_secret": "probe-secret-value-0123456789"},
                headers={"X-Real-IP": "198.51.100.11"},
            ).status_code
            for _ in range(31)
        ]
        fresh = [
            client.post(
                "/api/grievance/history",
                json={"session_id": FOREIGN_SESSION, "session_secret": "probe-secret-value-0123456789"},
                headers={"X-Real-IP": "198.51.100.12"},
            ).status_code
            for _ in range(31)
        ]
    # Each identity fills its own 30/minute bucket on schedule (401 = limiter
    # passed, auth rejected) — the second is not blocked by the first's bucket.
    assert exhausted[:30] == [401] * 30 and exhausted[-1] == 429
    assert fresh[:30] == [401] * 30 and fresh[-1] == 429


# --- Test 9: the identity is a bucket key ONLY ------------------------------


def test_9_identity_never_reaches_session_or_ownership_layer():
    """The bucket IP must not leak into the data layer: history and filing
    key on the VERIFIED session credential (Phase B), never on the
    rate-limit identity."""
    import routers.grievance as grievance_router
    from services.session_credentials import hash_session_secret

    seen: dict[str, object] = {}
    bucket_ip = "198.51.100.99"
    test_secret = "phase-a2-identity-test-secret-0123456789"

    async def fake_credential(session_id):
        seen["credential_session_id"] = session_id
        return {"id": "user-row-1", "session_secret_hash": hash_session_secret(test_secret)}

    async def fake_history(user_id):
        seen["history_user_id"] = user_id
        return []

    async def fake_save_grievance(user_id, fields):
        seen["save_user_id"] = user_id
        return {
            "id": "g1",
            "ministry_or_department": "x",
            "urgency": "low",
            "subject": "x",
            "formal_complaint_text": "x",
            "missing_information": [],
        }

    with patch.object(grievance_router.db, "get_user_credential", fake_credential), \
         patch.object(grievance_router.db, "get_grievances_for_user", fake_history), \
         patch.object(grievance_router.db, "save_grievance", fake_save_grievance), \
         patch.object(grievance_router, "generate_grievance_fields", lambda *a, **k: {}):
        history_resp = client.post(
            "/api/grievance/history",
            json={"session_id": FOREIGN_SESSION, "session_secret": test_secret},
            headers={"X-Real-IP": bucket_ip},
        )
        file_resp = client.post(
            "/api/grievance",
            json={"spoken_complaint": "my road is broken",
                  "language": "en",
                  "session_id": FOREIGN_SESSION,
                  "session_secret": test_secret},
            headers={"X-Real-IP": bucket_ip},
        )

    assert history_resp.status_code == 200
    assert file_resp.status_code == 200
    # the data layer is keyed on the session credential / verified user row
    assert seen["credential_session_id"] == FOREIGN_SESSION
    assert seen["history_user_id"] == "user-row-1"
    assert seen["save_user_id"] == "user-row-1"
    assert bucket_ip not in str(seen)


def test_identity_helper_is_referenced_only_by_the_limiter():
    """Structural tripwire: the bucket identity is consumed exclusively by the
    rate limiter, and only middleware/security.py reads the forwarded-IP
    headers — no router or DB module may derive auth/ownership from them."""
    backend_dir = Path(__file__).resolve().parents[1]
    identity_refs: list[str] = []
    real_ip_readers: list[str] = []
    for path in backend_dir.rglob("*.py"):
        if ".venv" in path.parts or "__pycache__" in path.parts or "tests" in path.parts:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        if "get_rate_limit_identity" in text:
            identity_refs.append(path.name)
        if "x-real-ip" in text.lower():
            real_ip_readers.append(path.name)
    assert identity_refs == ["security.py"]
    assert real_ip_readers == ["security.py"]
