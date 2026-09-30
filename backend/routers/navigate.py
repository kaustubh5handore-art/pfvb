"""POST /api/navigate/analyze — the core vision endpoint."""

import base64
import logging
import os
import time
import uuid

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from middleware.security import limiter
from services import cache, gemini_vision
from services.db import ensure_session, log_navigation_event, log_session
from services.priority_queue import sanitize_danger_level

logger = logging.getLogger("pathfinder.navigate")

router = APIRouter(prefix="/api/navigate", tags=["navigate"])

MAX_IMAGE_BYTES = 2 * 1024 * 1024  # 2 MB decoded limit
JPEG_MAGIC_BYTES = (b"\xff\xd8\xff",)
VALID_LANGUAGES = {"hindi", "marathi", "tamil", "english"}

# Fallback cues per language if Gemini is unreachable — navigation must not go silent.
# (native, romanised) — roman form lets TTS pronounce it when no native voice exists.
FALLBACK_CUES = {
    "hindi": ("Raasta saaf hai", "Raasta saaf hai"),
    "marathi": ("रस्ता स्वच्छ आहे", "Rasta swachh aahe"),
    "tamil": ("வழி சாலை சுத்தமாக உள்ளது", "Vazhi thelivaga ulladhu"),
    "english": ("Path is clear", "Path is clear"),
}


class AnalyzeRequest(BaseModel):
    image_base64: str = Field(..., min_length=64, max_length=3_000_000)
    language: str = "hindi"
    session_id: str | None = None

    @field_validator("language")
    @classmethod
    def language_allowed(cls, v: str) -> str:
        v = v.strip().lower()
        if v not in VALID_LANGUAGES:
            raise ValueError(f"language must be one of {sorted(VALID_LANGUAGES)}")
        return v

    @field_validator("session_id")
    @classmethod
    def session_id_is_uuid(cls, v: str | None) -> str | None:
        if v is None or v == "":
            return None
        try:
            return str(uuid.UUID(v))
        except ValueError as exc:
            raise ValueError("session_id must be a valid UUID") from exc


class AnalyzeResponse(BaseModel):
    description: str
    description_roman: str = ""
    danger_level: str
    language: str
    cached: bool
    response_ms: int


def validate_jpeg(image_base64: str) -> bytes:
    """Decode base64 and enforce JPEG magic bytes + size limit."""
    try:
        raw = base64.b64decode(image_base64, validate=True)
    except Exception as exc:  # noqa: BLE001 — binascii errors vary by version
        raise ValueError("image_base64 is not valid base64") from exc

    if len(raw) > MAX_IMAGE_BYTES:
        raise ValueError("image exceeds 2 MB limit")
    if not raw.startswith(JPEG_MAGIC_BYTES):
        raise ValueError("image must be a JPEG (bad magic bytes)")
    return raw


@router.post("/analyze", response_model=AnalyzeResponse)
@limiter.limit("30/minute")
async def analyze(request: Request, body: AnalyzeRequest) -> AnalyzeResponse:
    started = time.perf_counter()

    try:
        validate_jpeg(body.image_base64)
    except ValueError as exc:
        logger.warning("rejected frame: %s", exc)
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    cached = await cache.get_cached(body.image_base64, body.language)
    if cached:
        cached["cached"] = True
        cached["response_ms"] = int((time.perf_counter() - started) * 1000)
        return AnalyzeResponse(**cached)

    try:
        result = await gemini_vision.analyze_frame(body.image_base64, body.language)
    except HTTPException:
        # Timeout 504 from the vision tier: propagate — the client aborts at
        # 10s anyway and speaks its own fallback on the next frame.
        raise
    except Exception as exc:  # noqa: BLE001 — never leave a blind user without audio
        logger.error("gemini vision failed: %s", exc)
        native, roman = FALLBACK_CUES.get(body.language, FALLBACK_CUES["hindi"])
        result = {
            "description": native,
            "description_roman": roman,
            "danger_level": "clear",
            "language": body.language,
        }

    result["danger_level"] = sanitize_danger_level(result.get("danger_level"))
    result["cached"] = False
    result["response_ms"] = int((time.perf_counter() - started) * 1000)

    await cache.set_cached(body.image_base64, body.language, result)
    await _log_async(body, result)
    return AnalyzeResponse(**result)


async def _log_async(body: AnalyzeRequest, result: dict) -> None:
    """Best-effort analytics logging — failures must not affect the response."""
    try:
        session_id = body.session_id or await log_session(body.language)
        # navigation_events has an FK to sessions; the frontend generates its
        # own session_id, so upsert the session row first or every event
        # insert dies on the FK (23503). Idempotent - safe on every frame.
        await ensure_session(session_id, body.language)
        await log_navigation_event(
            session_id=session_id,
            danger_level=result["danger_level"],
            language=result["language"],
            response_ms=result["response_ms"],
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("analytics logging skipped: %s", exc)
