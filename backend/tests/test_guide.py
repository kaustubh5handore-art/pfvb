"""Regression tests for the Portal Guide endpoints.

Covers:
- GET /api/guide/services and /{service_id} (static, no AI)
- POST /api/guide/screen input validation (base64, service whitelist,
  language whitelist) — the security boundary before any Gemini call
"""

import base64

from fastapi.testclient import TestClient

from main import app

client = TestClient(app)

TINY_JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


def _jpeg_b64() -> str:
    return base64.b64encode(TINY_JPEG).decode("ascii")


# --- GET /api/guide/services -------------------------------------------------


def test_list_services_returns_all_playbooks():
    resp = client.get("/api/guide/services")
    assert resp.status_code == 200
    services = resp.json()
    assert len(services) >= 5
    ids = {s["id"] for s in services}
    assert "aadhaar-address-update" in ids
    assert "ration-card-new" in ids


def test_get_service_returns_full_playbook():
    resp = client.get("/api/guide/services/aadhaar-address-update")
    assert resp.status_code == 200
    body = resp.json()
    assert body["id"] == "aadhaar-address-update"
    assert "name" in body
    assert "steps" in body
    assert len(body["steps"]) > 0


def test_get_unknown_service_returns_404():
    resp = client.get("/api/guide/services/nonexistent-service")
    assert resp.status_code == 404


def test_playbooks_alias_matches_services():
    services_resp = client.get("/api/guide/services")
    playbooks_resp = client.get("/api/guide/playbooks")
    assert playbooks_resp.status_code == 200
    assert playbooks_resp.json() == services_resp.json()


def test_playbooks_service_id_alias():
    services_resp = client.get("/api/guide/services/aadhaar-address-update")
    playbooks_resp = client.get("/api/guide/playbooks/aadhaar-address-update")
    assert playbooks_resp.status_code == 200
    assert playbooks_resp.json() == services_resp.json()


# --- POST /api/guide/screen validation --------------------------------------


def test_screen_rejects_invalid_base64():
    long_invalid = "!" * 128
    resp = client.post(
        "/api/guide/screen",
        json={
            "image_base64": long_invalid,
            "service_id": "aadhaar-address-update",
            "language": "english",
        },
    )
    assert resp.status_code == 400
    assert "base64" in resp.text.lower()


def test_screen_rejects_unknown_service_id():
    resp = client.post(
        "/api/guide/screen",
        json={
            "image_base64": _jpeg_b64(),
            "service_id": "fake-service",
            "language": "english",
        },
    )
    assert resp.status_code == 422


def test_screen_rejects_invalid_language():
    resp = client.post(
        "/api/guide/screen",
        json={
            "image_base64": _jpeg_b64(),
            "service_id": "aadhaar-address-update",
            "language": "klingon",
        },
    )
    assert resp.status_code == 422


def test_screen_rejects_non_image_magic_bytes():
    fake_png = base64.b64encode(b"NOTANEIMAGE" + b"\x00" * 512).decode("ascii")
    resp = client.post(
        "/api/guide/screen",
        json={
            "image_base64": fake_png,
            "service_id": "aadhaar-address-update",
            "language": "english",
        },
    )
    assert resp.status_code == 400
    assert "JPEG" in resp.text or "image" in resp.text.lower()
