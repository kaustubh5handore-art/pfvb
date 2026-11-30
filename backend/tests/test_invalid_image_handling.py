"""P1 blocker fix — Gemini rejects an unprocessable image (400
INVALID_ARGUMENT "Unable to process input image"): previously an unhandled
ClientError escaped as HTTP 500. Contract now: never 500, never a guessed
denomination/content — the honest UNCLEAR/low recovery contract, which the
frontend retake path already understands.
"""

import base64
import io

from fastapi.testclient import TestClient
from google.genai import errors as genai_errors

from main import app

client = TestClient(app)

# 1x1 gray JPEG — the exact pathological frame that made Gemini reject.
TINY_JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a"
    "HBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDT/wAALCAABAAEBAREA/8QAFAABAQAAAAAA"
    "AAAAAAAAAAAAAAAv/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/a"
    "AAwDAQACEQMRAD8AmAA//9k="
)


def _reject_image(*args, **kwargs):
    raise genai_errors.ClientError(
        400, {"error": {"message": "Unable to process input image"}}, None
    )


def test_identify_invalid_image_returns_unclear_not_500(monkeypatch):
    """TEST A: Gemini ClientError on /api/identify → 200 with the honest
    UNCLEAR/low contract (no 500, no guessed denomination)."""
    monkeypatch.setattr(
        "services.gemini_text.ask_with_image_json", _reject_image
    )
    res = client.post(
        "/api/identify",
        files={"file": ("note.jpg", io.BytesIO(TINY_JPEG), "image/jpeg")},
        data={"language": "english", "kind": "currency"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["denomination"] == "UNCLEAR"
    assert body["confidence"] == "low"
    assert "try again" in body["spoken"].lower()


def test_identify_invalid_image_localized_short_line(monkeypatch):
    """Non-English languages get the existing short honest line."""
    monkeypatch.setattr(
        "services.gemini_text.ask_with_image_json", _reject_image
    )
    res = client.post(
        "/api/identify",
        files={"file": ("note.jpg", io.BytesIO(TINY_JPEG), "image/jpeg")},
        data={"language": "hindi", "kind": "currency"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["denomination"] == "UNCLEAR"
    assert body["confidence"] == "low"
    assert body["language"] == "hindi"


def test_document_invalid_image_returns_recovery_not_500(monkeypatch):
    """TEST B: same ClientError on /api/document → 200 with honest
    low-confidence recovery guidance (no 500, no invented content)."""
    monkeypatch.setattr("services.gemini_text.ask_with_image_json", _reject_image)
    res = client.post(
        "/api/document",
        files={"file": ("doc.jpg", io.BytesIO(TINY_JPEG), "image/jpeg")},
        data={"language": "en"},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["confidence"] == "low"
    assert body["risk_flag"] == "low"
    assert "retake" in body["guidance"].lower()


def test_document_rejects_non_image_content_type():
    """Content-type validation: a non-image upload to /api/document must be
    rejected with 400 before any Gemini call is made."""
    res = client.post(
        "/api/document",
        files={"file": ("doc.txt", io.BytesIO(b"not an image"), "text/plain")},
        data={"language": "en"},
    )
    assert res.status_code == 400
    assert "JPEG" in res.text or "image" in res.text.lower()


def test_document_rejects_oversized_image():
    """Size validation: an upload exceeding the 8 MB cap must be rejected
    with 413 before any Gemini call is made."""
    big = b"\xff\xd8\xff\xe0" + b"\x00" * (9 * 1024 * 1024)
    res = client.post(
        "/api/document",
        files={"file": ("big.jpg", io.BytesIO(big), "image/jpeg")},
        data={"language": "en"},
    )
    assert res.status_code == 413


def test_identify_normal_path_still_works(monkeypatch):
    """Normal successful path unchanged: model JSON → sanitized fields."""
    monkeypatch.setattr(
        "services.gemini_text.ask_with_image_json",
        lambda *a, **k: '{"denomination": "Rs 100", "spoken": "Rs 100 note.", "confidence": "high"}',
    )
    res = client.post(
        "/api/identify",
        files={"file": ("note.jpg", io.BytesIO(b"\xff\xd8\xff\xe0fake"), "image/jpeg")},
        data={"language": "english", "kind": "currency"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["denomination"] == "Rs 100"
    assert body["confidence"] == "high"


def test_document_normal_path_still_works(monkeypatch):
    """Normal successful path unchanged: parsed guidance + confidence."""
    monkeypatch.setattr(
        "services.gemini_text.ask_with_image_json",
        lambda *a, **k: '{"document_type": "Aadhaar", "guidance": "Keep it safe.", "confidence": "high"}',
    )
    monkeypatch.setattr(
        "services.hallucination_shield.review", lambda draft: {"risk": "low", "raw": ""}
    )
    monkeypatch.setattr(
        "services.hallucination_shield.append_disclaimer_if_needed",
        lambda answer, review: answer,
    )
    res = client.post(
        "/api/document",
        files={"file": ("doc.jpg", io.BytesIO(b"\xff\xd8\xff\xe0fake"), "image/jpeg")},
        data={"language": "en"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["confidence"] == "high"
    assert "Keep it safe." in body["guidance"]
