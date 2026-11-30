"""Regression tests for Twilio webhook signature verification.

These tests verify that POST /api/whatsapp/inbound rejects forged
requests and accepts genuinely signed ones. They use the real Twilio
RequestValidator to compute signatures — no production credentials
are used (a synthetic test token is set via monkeypatch).

See middleware/security.py:verify_twilio_signature and
routers/whatsapp.py (the FastAPI dependency wiring).
"""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from twilio.request_validator import RequestValidator

from main import app

client = TestClient(app)

TEST_TOKEN = "synthetic-test-token-not-a-real-credential"
TEST_URL = "https://example.com/api/whatsapp/inbound"

FORM_BODY = {
    "From": "whatsapp:+919876543210",
    "To": "whatsapp:+14155238886",
    "Body": "hello",
    "NumMedia": "0",
    "AccountSid": "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
}


def _compute_signature(token: str, url: str, form: dict) -> str:
    validator = RequestValidator(token)
    return validator.compute_signature(url, form)


@pytest.fixture(autouse=True)
def twilio_env(monkeypatch):
    monkeypatch.setenv("TWILIO_AUTH_TOKEN", TEST_TOKEN)
    monkeypatch.setenv("PUBLIC_BASE_URL", "https://example.com")
    yield


def test_valid_signature_is_accepted():
    sig = _compute_signature(TEST_TOKEN, TEST_URL, FORM_BODY)
    with patch(
        "services.db.get_or_create_user",
        new=AsyncMock(return_value={"id": "u1", "language": "hi"}),
    ), patch(
        "services.gemini_text.ask_text",
        new=MagicMock(return_value="test answer"),
    ), patch(
        "services.hallucination_shield.review",
        new=MagicMock(return_value={"flag": "low"}),
    ), patch(
        "services.hallucination_shield.append_disclaimer_if_needed",
        new=MagicMock(side_effect=lambda draft, review: draft),
    ), patch(
        "services.emotion_detection.detect_for_tone",
        new=MagicMock(return_value="neutral"),
    ):
        resp = client.post(
            "/api/whatsapp/inbound",
            data=FORM_BODY,
            headers={"X-Twilio-Signature": sig},
        )
    assert resp.status_code != 403


def test_missing_signature_is_rejected():
    resp = client.post("/api/whatsapp/inbound", data=FORM_BODY)
    assert resp.status_code == 403


def test_invalid_signature_is_rejected():
    resp = client.post(
        "/api/whatsapp/inbound",
        data=FORM_BODY,
        headers={"X-Twilio-Signature": "forged-signature-value"},
    )
    assert resp.status_code == 403


def test_signature_with_tampered_body_is_rejected():
    sig = _compute_signature(TEST_TOKEN, TEST_URL, FORM_BODY)
    tampered = {**FORM_BODY, "Body": "forged complaint text"}
    resp = client.post(
        "/api/whatsapp/inbound",
        data=tampered,
        headers={"X-Twilio-Signature": sig},
    )
    assert resp.status_code == 403


def test_signature_with_wrong_token_is_rejected():
    sig = _compute_signature("different-token", TEST_URL, FORM_BODY)
    resp = client.post(
        "/api/whatsapp/inbound",
        data=FORM_BODY,
        headers={"X-Twilio-Signature": sig},
    )
    assert resp.status_code == 403


def test_unconfigured_token_returns_500(monkeypatch):
    monkeypatch.delenv("TWILIO_AUTH_TOKEN", raising=False)
    resp = client.post(
        "/api/whatsapp/inbound",
        data=FORM_BODY,
        headers={"X-Twilio-Signature": "any"},
    )
    assert resp.status_code == 500
