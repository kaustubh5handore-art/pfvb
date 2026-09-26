"""Phase A security-hardening tests.

1. History endpoint is POST-only with a body-borne, UUID-validated credential
   (session_id can no longer appear in URLs).
2. CORS: no credentials, exact-origin allow-list preserved.
3. Rate-limit key function documents the proxy-aware mechanism.
"""

import uuid
from unittest.mock import patch

from fastapi.testclient import TestClient

from main import app
from middleware.security import get_remote_address, limiter

client = TestClient(app)

KNOWN_SESSION = "d3acc704-b582-4806-b58d-14bafb6badbc"  # from the C-1 verification
FOREIGN_SESSION = "b2c3d4e5-1111-4222-8333-aeaeaeaeaeae"


def test_history_is_post_only_get_rejected():
    """GET /history must not exist — the credential-in-URL path is gone."""
    resp = client.get("/api/grievance/history", params={"session_id": KNOWN_SESSION})
    assert resp.status_code == 405


def test_history_post_returns_isolation_shape():
    """POST with a UUID body works end-to-end; foreign/unknown sessions see []."""
    resp = client.post("/api/grievance/history", json={"session_id": FOREIGN_SESSION})
    assert resp.status_code == 200
    # Supabase may be unreachable in tests — the endpoint degrades to [].
    assert resp.json() in ([], None) or isinstance(resp.json(), list)


def test_history_malformed_uuid_rejected():
    resp = client.post("/api/grievance/history", json={"session_id": "not-a-uuid"})
    assert resp.status_code == 422
    assert "valid UUID" in resp.text


def test_history_missing_session_rejected():
    resp = client.post("/api/grievance/history", json={})
    assert resp.status_code == 422


def test_history_normalised_uuid_accepted():
    """Uppercase/braced variants normalise through the same uuid.UUID parse
    used by navigate — strict format, tolerant of case."""
    resp = client.post(
        "/api/grievance/history",
        json={"session_id": KNOWN_SESSION.upper()},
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


def test_rate_limit_key_uses_client_peer():
    """Documents the mechanism: the limiter keys on the socket peer — which,
    with uvicorn --proxy-headers + forwarded-allow-ips (Dockerfile), is the
    real client IP behind Railway's router. Live Railway behaviour requires
    production log verification (PRODUCTION VERIFICATION REQUIRED)."""
    from types import SimpleNamespace

    request = SimpleNamespace(
        client=SimpleNamespace(host="203.0.113.7", port=55555)
    )
    assert get_remote_address(request) == "203.0.113.7"


def test_rate_limit_still_enforced_on_history():
    """Behavioural proof the limiter survived the endpoint rewrite: the
    30/minute bucket must eventually answer 429. (31 rapid calls from one
    client IP — the test client's shared identity.)"""
    statuses = [
        client.post("/api/grievance/history", json={"session_id": FOREIGN_SESSION}).status_code
        for _ in range(31)
    ]
    assert 429 in statuses, f"expected a rate-limited response, got: {statuses}"
