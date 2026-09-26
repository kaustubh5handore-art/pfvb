"""Phase A security-hardening tests.

1. History endpoint is POST-only with a body-borne, UUID-validated credential
   (session_id can no longer appear in URLs).
2. CORS: no credentials, exact-origin allow-list preserved.
3. Rate-limit key function documents the proxy-aware mechanism.
"""

import uuid
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from main import app
from middleware.security import get_rate_limit_identity, limiter
from services.session_credentials import hash_session_secret

client = TestClient(app)

KNOWN_SESSION = "d3acc704-b582-4806-b58d-14bafb6badbc"  # from the C-1 verification
FOREIGN_SESSION = "b2c3d4e5-1111-4222-8333-aeaeaeaeaeae"
TEST_SECRET = "phase-a-test-secret-value-0123456789abcdef"


def test_history_is_post_only_get_rejected():
    """GET /history must not exist — the credential-in-URL path is gone."""
    resp = client.get("/api/grievance/history", params={"session_id": KNOWN_SESSION})
    assert resp.status_code == 405


def test_history_unknown_session_rejected_not_empty_success():
    """Phase B: an unknown (or foreign) session is auth-rejected, never
    answered with a success-shaped empty list."""
    with patch("services.db.get_user_credential", new=AsyncMock(return_value=None)):
        resp = client.post(
            "/api/grievance/history",
            json={"session_id": FOREIGN_SESSION, "session_secret": TEST_SECRET},
        )
    assert resp.status_code == 401


def test_history_malformed_uuid_rejected():
    resp = client.post("/api/grievance/history", json={"session_id": "not-a-uuid"})
    assert resp.status_code == 422
    assert "valid UUID" in resp.text


def test_history_missing_session_rejected():
    resp = client.post("/api/grievance/history", json={})
    assert resp.status_code == 422


def test_history_normalised_uuid_accepted():
    """Uppercase/braced variants normalise through the same uuid.UUID parse
    used by navigate — strict format, tolerant of case. (Phase B: the secret
    must match the digest stored for the normalised id.)"""
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(return_value={"id": "u1", "session_secret_hash": hash_session_secret(TEST_SECRET)}),
    ), patch("services.db.get_grievances_for_user", new=AsyncMock(return_value=[])):
        resp = client.post(
            "/api/grievance/history",
            json={"session_id": KNOWN_SESSION.upper(), "session_secret": TEST_SECRET},
        )
    assert resp.status_code == 200


def test_history_not_in_url_query_string():
    """The GET-with-query shape that leaked UUIDs into access logs is gone:
    requesting it must not resolve to the history handler."""
    resp = client.get("/api/grievance/history?session_id=" + KNOWN_SESSION)
    assert resp.status_code == 405


def test_cors_approved_origin_allowed_without_credentials():
    resp = client.options(
        "/api/grievance/history",
        headers={
            "Origin": "http://localhost:3000",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == "http://localhost:3000"
    # allow_credentials removed — the header must be absent (no cookies/bearer).
    assert "access-control-allow-credentials" not in resp.headers


def test_cors_unapproved_origin_rejected():
    resp = client.options(
        "/api/grievance/history",
        headers={
            "Origin": "https://evil.example.com",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert "access-control-allow-origin" not in resp.headers


def test_limiter_is_wired_to_the_identity_helper():
    """Documents the mechanism: the limiter keys on the app-level identity
    helper (X-Real-IP → rightmost valid XFF → socket peer), not on slowapi's
    socket-peer default and not on uvicorn's spoofable proxy-header rewrite.
    The helper's own behaviour is proven in test_rate_limit_identity.py."""
    assert limiter._key_func is get_rate_limit_identity


def test_rate_limit_still_enforced_on_history():
    """Behavioural proof the limiter survived the endpoint rewrite: the
    30/minute bucket must eventually answer 429. (31 rapid calls from one
    client identity — the test client's shared identity. Credential lookup
    is faked to None so every request 401s fast; the limiter counts them.)"""
    with patch("services.db.get_user_credential", new=AsyncMock(return_value=None)):
        statuses = [
            client.post(
                "/api/grievance/history",
                json={"session_id": FOREIGN_SESSION, "session_secret": TEST_SECRET},
            ).status_code
            for _ in range(31)
        ]
    assert 429 in statuses, f"expected a rate-limited response, got: {statuses}"
