"""Gemini server-side timeout tests (security/gemini-timeouts).

Approved policy: navigation loop 8s, everything else 40s, timeout → clean
504, no retry, existing error handling intact. These tests fake the SDK
client (no network) and verify each property at the HTTP boundary.
"""

import base64
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient
from google.genai import errors as genai_errors

from main import app
from services import gemini_text, gemini_vision

client = TestClient(app)

# Minimal JPEG payload (magic bytes + padding) accepted by validate_image_upload.
TINY_JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64


class _FakeModels:
    def __init__(self, behavior):
        self.behavior = behavior
        self.calls = 0

    def generate_content(self, *args, **kwargs):
        self.calls += 1
        if isinstance(self.behavior, Exception):
            raise self.behavior
        return self.behavior


class _FakeClient:
    def __init__(self, behavior):
        self.models = _FakeModels(behavior)


class _FakeResponse:
    def __init__(self, text):
        self.text = text


def _quota_error():
    return genai_errors.ClientError(429, {"error": {"message": "quota exceeded"}})


# --- Client construction carries the approved timeout tiers -----------------


def test_text_client_configured_with_40s_timeout(monkeypatch):
    captured = {}
    real_client = gemini_text.genai.Client

    def recording_client(**kwargs):
        captured.update(kwargs)
        return real_client(**kwargs)

    monkeypatch.setenv("GEMINI_API_KEY", "test-key-for-timeout-config")
    monkeypatch.setattr(gemini_text, "_client", None)
    monkeypatch.setattr(gemini_text.genai, "Client", recording_client)
    gemini_text._get_client()
    assert captured.get("http_options") == {"timeout": 40_000}


def test_vision_client_configured_with_8s_timeout(monkeypatch):
    captured = {}
    real_client = gemini_vision.genai.Client

    def recording_client(**kwargs):
        captured.update(kwargs)
        return real_client(**kwargs)

    monkeypatch.setenv("GEMINI_API_KEY", "test-key-for-timeout-config")
    monkeypatch.setattr(gemini_vision, "_client", None)
    monkeypatch.setattr(gemini_vision.genai, "Client", recording_client)
    gemini_vision._get_client()
    assert captured.get("http_options") == {"timeout": 8_000}


# --- Navigation tier: 8s timeout → 504, no retry -----------------------------


def test_navigation_timeout_returns_504_and_does_not_retry():
    fake = _FakeClient(httpx.TimeoutException("read timed out"))
    frame = base64.b64encode(TINY_JPEG).decode()
    with patch.object(gemini_vision, "_get_client", return_value=fake):
        resp = client.post(
            "/api/navigate/analyze",
            json={"image_base64": frame, "language": "hindi"},
        )
    assert resp.status_code == 504
    assert "took too long" in resp.json()["detail"].lower()
    # exactly one attempt — timeouts never retry
    assert fake.models.calls == 1


def test_navigation_success_unchanged():
    fake = _FakeClient(
        _FakeResponse('{"cue": "Raasta saaf hai", "roman": "Raasta saaf hai"}')
    )
    frame = base64.b64encode(TINY_JPEG).decode()
    with patch.object(gemini_vision, "_get_client", return_value=fake):
        resp = client.post(
            "/api/navigate/analyze",
            json={"image_base64": frame, "language": "hindi"},
        )
    assert resp.status_code == 200
    assert resp.json()["description"] == "Raasta saaf hai"
    assert fake.models.calls == 1


def test_navigation_existing_fallback_still_works_on_other_errors():
    """Non-timeout failures keep the safety fallback cue (200), not a 504."""
    fake = _FakeClient(RuntimeError("malformed upstream reply"))
    frame = base64.b64encode(TINY_JPEG).decode()
    with patch.object(gemini_vision, "_get_client", return_value=fake):
        resp = client.post(
            "/api/navigate/analyze",
            json={"image_base64": frame, "language": "hindi"},
        )
    assert resp.status_code == 200
    assert resp.json()["danger_level"] == "clear"


# --- 40s tier: text/image helpers → 504, no retry, quota path intact ---------


def test_ask_timeout_returns_504_and_does_not_retry():
    fake = _FakeClient(httpx.TimeoutException("pool timeout"))
    with patch.object(gemini_text, "_get_client", return_value=fake):
        resp = client.post("/api/ask", json={"text": "how do I apply?", "language": "en"})
    assert resp.status_code == 504
    assert fake.models.calls == 1


def test_ask_success_unchanged():
    fake = _FakeClient(_FakeResponse("Visit your nearest ration office with documents."))
    with patch.object(gemini_text, "_get_client", return_value=fake):
        resp = client.post("/api/ask", json={"text": "how do I apply?", "language": "en"})
    assert resp.status_code == 200
    assert "ration office" in resp.json()["answer"]


def test_ask_quota_still_returns_429():
    fake = _FakeClient(_quota_error())
    with patch.object(gemini_text, "_get_client", return_value=fake):
        resp = client.post("/api/ask", json={"text": "how do I apply?", "language": "en"})
    assert resp.status_code == 429


def test_document_timeout_returns_504():
    fake = _FakeClient(httpx.TimeoutException("read timeout"))
    with patch.object(gemini_text, "_get_client", return_value=fake):
        resp = client.post(
            "/api/document",
            files={"file": ("card.jpg", TINY_JPEG, "image/jpeg")},
            data={"language": "en"},
        )
    assert resp.status_code == 504


def test_simplify_timeout_returns_504():
    fake = _FakeClient(httpx.TimeoutException("write timeout"))
    with patch.object(gemini_text, "_get_client", return_value=fake):
        resp = client.post("/api/simplify", json={"text": "dense text", "language": "en"})
    assert resp.status_code == 504


# --- verify.py direct call: covered by the shared client + 504 --------------


def test_verify_face_timeout_returns_504():
    fake = _FakeClient(httpx.TimeoutException("read timed out"))
    with patch.object(gemini_text, "_get_client", return_value=fake):
        resp = client.post(
            "/api/verify/face",
            files=[
                ("enroll_image", ("enroll.jpg", TINY_JPEG, "image/jpeg")),
                ("current_image", ("current.jpg", TINY_JPEG, "image/jpeg")),
            ],
        )
    assert resp.status_code == 504
    assert "too long" in resp.json()["detail"].lower()
    assert fake.models.calls == 1


def test_verify_face_timeout_detail_has_no_internals():
    fake = _FakeClient(httpx.TimeoutException("read timed out"))
    with patch.object(gemini_text, "_get_client", return_value=fake):
        resp = client.post(
            "/api/verify/face",
            files=[
                ("enroll_image", ("enroll.jpg", TINY_JPEG, "image/jpeg")),
                ("current_image", ("current.jpg", TINY_JPEG, "image/jpeg")),
            ],
        )
    body = resp.json()["detail"].lower()
    for banned in ("httpx", "timeoutexception", "traceback", "api_key", "gemini-3"):
        assert banned not in body


# --- Grievance: quota path + secret flow unaffected by timeout wiring --------


def test_grievance_quota_path_still_429_before_any_timeout_logic():
    """Quota handling happens in the helper before timeout semantics matter —
    the Phase B secret check still runs FIRST (never burns quota on 401)."""
    from tests.test_phase_a import TEST_SECRET
    from unittest.mock import AsyncMock
    from services.session_credentials import hash_session_secret

    fake = _FakeClient(_quota_error())
    with patch(
        "services.db.get_user_credential",
        new=AsyncMock(
            return_value={"id": "u1", "session_secret_hash": hash_session_secret(TEST_SECRET)}
        ),
    ), patch.object(gemini_text, "_get_client", return_value=fake):
        resp = client.post(
            "/api/grievance",
            json={
                "spoken_complaint": "my pension is delayed",
                "language": "en",
                "session_id": "d3acc704-b582-4806-b58d-14bafb6badbc",
                "session_secret": TEST_SECRET,
            },
        )
    assert resp.status_code == 429
