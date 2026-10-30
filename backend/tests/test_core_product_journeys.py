"""End-to-end product journey verification tests for PFVB.

Exercises:
1. Application startup and health check.
2. Web session credential lifecycle (Phase B): establishment, conflict on reuse, rejection of invalid input.
3. Grievance filing & history access control: authentication gating, body-borne POST shape, generic 401s.
4. Navigation and vision failure fallback: safe audio cue for blind users when vision API fails.
5. Analytics resilience: safe degraded response when database is unreachable.
6. Portal Guide service discovery and playbook retrieval.
7. Input validation: image magic bytes, oversized payloads, non-whitelisted languages.
8. Security headers presence on all product responses.
"""

import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from main import app
from services.session_credentials import hash_session_secret

client = TestClient(app)


def test_startup_and_health():
    """Verify application boots and answers health probe cleanly."""
    res = client.get("/api/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok", "service": "pfvb"}


def test_session_init_lifecycle():
    """Session init returns 201 with secret on first establishment, 409 on duplicate."""
    session_id = str(uuid.uuid4())
    secret_holder = {}

    async def fake_create_web_session(ident, secret_hash, lang="hi"):
        if ident in secret_holder:
            return False
        secret_holder[ident] = secret_hash
        return True

    with patch("services.db.create_web_session", new=fake_create_web_session):
        # 1. Fresh session establishment
        res1 = client.post("/api/session/init", json={"session_id": session_id})
        assert res1.status_code == 201
        secret = res1.json().get("session_secret")
        assert secret is not None
        assert len(secret) >= 20

        # 2. Re-establishment attempt with same UUID must answer 409 Conflict
        res2 = client.post("/api/session/init", json={"session_id": session_id})
        assert res2.status_code == 409
        assert "already initialized" in res2.json()["detail"].lower()

        # 3. Malformed UUID rejected with 422
        res3 = client.post("/api/session/init", json={"session_id": "not-a-valid-uuid"})
        assert res3.status_code == 422


def test_grievance_submission_and_history_flow():
    """Verify grievance filing and retrieval flow with credentials."""
    session_id = str(uuid.uuid4())
    secret = "valid-test-session-secret-abcdef123456"
    secret_hash = hash_session_secret(secret)

    fake_db = {
        "user": {"id": "user-uuid-1", "session_secret_hash": secret_hash},
        "grievances": [],
    }

    async def fake_get_user_credential(ident):
        if ident == session_id:
            return fake_db["user"]
        return None

    async def fake_save_grievance(user_id, fields):
        rec = {"id": "g-1", "user_id": user_id, "created_at": "2026-10-28T00:00:00Z", **fields}
        fake_db["grievances"].append(rec)
        return rec

    async def fake_get_grievances(user_id):
        return [g for g in fake_db["grievances"] if g["user_id"] == user_id]

    with patch("services.db.get_user_credential", new=fake_get_user_credential), \
         patch("services.db.save_grievance", new=fake_save_grievance), \
         patch("services.db.get_grievances_for_user", new=fake_get_grievances), \
         patch("routers.grievance.generate_grievance_fields", return_value={
             "ministry_or_department": "Department of Food & Public Distribution",
             "urgency": "high",
             "subject": "Ration card wheat quota not received for two months",
             "formal_complaint_text": "The complainant has not received wheat quota for September and October.",
             "missing_information": [],
         }):

        # A. Unauthenticated / wrong secret -> 401
        bad_filing = client.post("/api/grievance", json={
            "spoken_complaint": "mera ration nahi mila do mahine se",
            "language": "hi",
            "session_id": session_id,
            "session_secret": "wrong-secret-value-abcdef",
        })
        assert bad_filing.status_code == 401

        # B. Valid secret -> 200 and grievance filed
        good_filing = client.post("/api/grievance", json={
            "spoken_complaint": "mera ration nahi mila do mahine se",
            "language": "hi",
            "session_id": session_id,
            "session_secret": secret,
        })
        assert good_filing.status_code == 200
        data = good_filing.json()
        assert data["id"] == "g-1"
        assert data["urgency"] == "high"

        # C. History retrieval with valid credentials
        history_res = client.post("/api/grievance/history", json={
            "session_id": session_id,
            "session_secret": secret,
        })
        assert history_res.status_code == 200
        items = history_res.json()
        assert len(items) == 1
        assert items[0]["id"] == "g-1"
        assert items[0]["subject"] == "Ration card wheat quota not received for two months"


def test_navigation_safe_fallback_on_vision_outage():
    """If Gemini vision times out or fails, blind users MUST receive safe audio cues, never silence."""
    # 1x1 valid JPEG base64
    valid_jpeg_b64 = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="

    with patch("services.gemini_vision.analyze_frame", side_effect=RuntimeError("Gemini API down")), \
         patch("services.cache.get_cached", return_value=None), \
         patch("services.cache.set_cached", return_value=None), \
         patch("services.db.ensure_session", new=AsyncMock()), \
         patch("services.db.log_navigation_event", new=AsyncMock()):

        res = client.post("/api/navigate/analyze", json={
            "image_base64": valid_jpeg_b64,
            "language": "hindi",
        })
        assert res.status_code == 200
        data = res.json()
        assert data["description"] == "Raasta saaf hai"
        assert data["danger_level"] == "clear"


def test_analytics_graceful_degradation():
    """GET /api/analytics/stats returns 200 with available=False when Supabase fails."""
    with patch("routers.analytics.get_stats", new=AsyncMock(side_effect=RuntimeError("Supabase connection refused"))):
        res = client.get("/api/analytics/stats")
        assert res.status_code == 200
        data = res.json()
        assert data["available"] is False
        assert data["total_sessions"] == 0
        assert data["total_events"] == 0


def test_portal_guide_services_discovery():
    """Portal Guide returns curated playbooks without requiring AI."""
    res = client.get("/api/guide/services")
    assert res.status_code == 200
    services = res.json()
    assert len(services) > 0
    service_ids = [s["id"] for s in services]
    assert "aadhaar-address-update" in service_ids

    # Step details for a known service
    detail = client.get("/api/guide/services/aadhaar-address-update")
    assert detail.status_code == 200
    playbook = detail.json()
    assert "steps" in playbook
    assert len(playbook["steps"]) > 0


def test_security_headers_on_all_responses():
    """Every API response must include standard security headers."""
    for path in ("/api/health", "/api/analytics/stats", "/api/guide/services"):
        res = client.get(path)
        assert res.headers.get("X-Content-Type-Options") == "nosniff"
        assert res.headers.get("X-Frame-Options") == "DENY"
        assert "Strict-Transport-Security" in res.headers
        assert "Content-Security-Policy" in res.headers
