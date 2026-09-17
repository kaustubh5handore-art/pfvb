"""pytest suite — vision endpoint validation, danger priority, rate limiting, health."""

import base64
import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from main import create_app  # noqa: E402
from services.gemini_vision import parse_cue_response  # noqa: E402
from services.priority_queue import (  # noqa: E402
    detect_danger_level,
    priority_rank,
    should_interrupt,
    sanitize_danger_level,
)


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setenv("ENVIRONMENT", "development")
    # Never hit Redis or Supabase in tests.
    monkeypatch.delenv("REDIS_URL", raising=False)
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    from services import cache

    cache._redis_failed = False
    cache._redis = None
    cache._memory_cache.clear()

    app = create_app()
    with TestClient(app) as c:
        yield c


def jpeg_base64() -> str:
    # Minimal JPEG header + padding so magic-byte validation passes.
    return base64.b64encode(b"\xff\xd8\xff\xe0" + b"\x00" * 512).decode("ascii")


class TestHealth:
    def test_health_returns_200(self, client):
        resp = client.get("/api/health")
        assert resp.status_code == 200
        assert resp.json()["status"] == "ok"


class TestDangerDetection:
    def test_ruko_prefix_is_critical(self):
        assert detect_danger_level("RUKO! Aage seedi hai neeche.") == "critical"

    def test_savdhan_prefix_is_warning(self):
        assert detect_danger_level("Savdhan! Aadmi aa raha hai.") == "warning"

    def test_clear_path(self):
        assert detect_danger_level("Raasta saaf hai") == "clear"

    def test_obstacle_is_normal(self):
        assert detect_danger_level("Aage khambha hai, left se jao.") == "normal"

    def test_keyword_fallback_without_prefix(self):
        assert detect_danger_level("Aage khadda hai") == "critical"

    def test_interrupt_rules(self):
        assert should_interrupt("normal", "critical") is True
        assert should_interrupt("warning", "critical") is True
        assert should_interrupt("critical", "warning") is False
        assert should_interrupt("clear", "normal") is True

    def test_priority_ordering(self):
        order = ["critical", "warning", "normal", "clear"]
        ranks = [priority_rank(level) for level in order]
        assert ranks == sorted(ranks)

    def test_sanitize_unknown_level(self):
        assert sanitize_danger_level("bogus") == "normal"
        assert sanitize_danger_level(None) == "normal"
        assert sanitize_danger_level("critical") == "critical"


class TestTTS:
    def test_503_when_cloud_voice_not_configured(self, client, monkeypatch):
        monkeypatch.delenv("SARVAM_API_KEY", raising=False)
        resp = client.post(
            "/api/tts", json={"text": "RUKO! Gaadi aa rahi hai.", "language": "hindi"}
        )
        assert resp.status_code == 503

    def test_returns_audio_when_configured(self, client, monkeypatch):
        import services.tts as tts_service

        monkeypatch.setenv("SARVAM_API_KEY", "test-key")

        async def fake_synthesize(text, language):
            return b"RIFF-fake-wav-bytes"

        monkeypatch.setattr(tts_service, "is_configured", lambda: True)
        monkeypatch.setattr(tts_service, "synthesize", fake_synthesize)
        resp = client.post(
            "/api/tts", json={"text": "RUKO! Gaadi aa rahi hai.", "language": "hindi"}
        )
        assert resp.status_code == 200
        import base64 as b64

        assert b64.b64decode(resp.json()["audio_base64"]) == b"RIFF-fake-wav-bytes"
        assert resp.json()["format"] == "wav"

    def test_rejects_invalid_language(self, client, monkeypatch):
        monkeypatch.setenv("SARVAM_API_KEY", "test-key")
        resp = client.post("/api/tts", json={"text": "hello", "language": "klingon"})
        assert resp.status_code == 422


class TestCueParsing:
    def test_parse_json_reply(self):
        cue, roman = parse_cue_response(
            '{"cue": "RUKO! आगे सीढ़ियाँ हैं।", "roman": "RUKO! Aage seediyan hain."}'
        )
        assert cue == "RUKO! आगे सीढ़ियाँ हैं।"
        assert roman == "RUKO! Aage seediyan hain."

    def test_parse_fenced_json(self):
        cue, roman = parse_cue_response(
            '```json\n{"cue": "रस्ता स्वच्छ आहे", "roman": "Rasta swachh aahe"}\n```'
        )
        assert cue == "रस्ता स्वच्छ आहे"
        assert roman == "Rasta swachh aahe"

    def test_plain_text_fallback(self):
        cue, roman = parse_cue_response("Raasta saaf hai")
        assert cue == "Raasta saaf hai"
        assert roman == ""

    def test_empty_reply_fallback(self):
        cue, roman = parse_cue_response("")
        assert cue == ""
        assert roman == ""


class TestAnalyzeValidation:
    def test_rejects_non_jpeg_magic_bytes(self, client):
        png = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 512).decode("ascii")
        resp = client.post(
            "/api/navigate/analyze",
            json={"image_base64": png, "language": "hindi"},
        )
        assert resp.status_code == 400

    def test_rejects_invalid_base64(self, client):
        resp = client.post(
            "/api/navigate/analyze",
            json={"image_base64": "@invalid-base64@" * 12, "language": "hindi"},
        )
        assert resp.status_code == 400

    def test_rejects_invalid_language(self, client):
        resp = client.post(
            "/api/navigate/analyze",
            json={"image_base64": jpeg_base64(), "language": "klingon"},
        )
        assert resp.status_code == 422

    def test_rejects_invalid_session_id(self, client):
        resp = client.post(
            "/api/navigate/analyze",
            json={
                "image_base64": jpeg_base64(),
                "language": "hindi",
                "session_id": "not-a-uuid",
            },
        )
        assert resp.status_code == 422


class TestAnalyzeFlow:
    def _mock_vision(self, description: str, roman: str = ""):
        async def fake_analyze(image_base64: str, language: str = "hindi"):
            return {
                "description": description,
                "description_roman": roman or description,
                "danger_level": detect_danger_level(description),
                "language": language,
            }

        return patch("services.gemini_vision.analyze_frame", fake_analyze)

    def test_successful_analysis(self, client):
        with self._mock_vision("RUKO! Aage seedi hai neeche."):
            resp = client.post(
                "/api/navigate/analyze",
                json={"image_base64": jpeg_base64(), "language": "hindi"},
            )
        assert resp.status_code == 200
        body = resp.json()
        assert body["danger_level"] == "critical"
        assert body["description"].startswith("RUKO!")
        assert body["cached"] is False
        assert "response_ms" in body

    def test_second_identical_frame_is_cached(self, client):
        payload = {"image_base64": jpeg_base64(), "language": "hindi"}
        with self._mock_vision("Raasta saaf hai"):
            first = client.post("/api/navigate/analyze", json=payload)
            second = client.post("/api/navigate/analyze", json=payload)
        assert first.status_code == 200
        assert second.status_code == 200
        assert second.json()["cached"] is True
        assert second.json()["description"] == "Raasta saaf hai"


class TestRateLimit:
    def test_rate_limit_returns_429(self, client):
        payloads = {
            "image_base64": jpeg_base64(),
            "language": "hindi",
        }
        status_codes = []
        for _ in range(35):
            resp = client.post("/api/navigate/analyze", json=payloads)
            status_codes.append(resp.status_code)
        assert 429 in status_codes
