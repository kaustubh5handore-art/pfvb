"""Gemini Vision service — sends camera frames to Gemini and gets spoken navigation cues.

Uses Google's free Gemini API tier (gemini-3.5-flash-lite by default) rather than
Claude, to avoid per-token cost on a loop that fires every 2 seconds.

NOTE on privacy: Google's free-tier terms permit using free-tier prompts and
responses to improve Google's products. Camera frames are not persisted to
the database either way (see services/db.py), but they are sent to Google's
API on every request - acceptable for a navigation-cue use case where no
frame is stored, but worth knowing.
"""

import json
import logging
import os
import re

import httpx
from fastapi import HTTPException
from google import genai
from google.genai import errors as genai_errors
from google.genai import types

logger = logging.getLogger("pathfinder.vision")

MODEL_NAME = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
MAX_TOKENS = 100

# Navigation-loop tier of the two-tier Gemini timeout policy: the client
# aborts analyze at 10s, so the server must give up sooner (8s) and raise
# the 504 — the router's existing fallback-cue path keeps the user walking.
GEMINI_VISION_TIMEOUT_MS = 8_000

from services.gemini_text import QuotaExceededError  # noqa: E402 - re-exported for routers/navigate.py

# Exact system prompt from the PathFinder spec — do not reword.
SYSTEM_PROMPT = """You are PathFinder, a real-time navigation assistant for visually impaired people in India.

A camera frame is sent to you every 2 seconds from the user's phone.
Your job: describe ONLY what is immediately dangerous or important in the next 2 metres.

DANGER PRIORITY (speak these FIRST, interrupt anything else):
- Steps / stairs going down → "RUKO! Aage seedi hai neeche."
- Moving vehicle → "RUKO! Gaadi aa rahi hai."
- Open pit / manhole → "RUKO! Khadda hai aage."
- Person walking fast towards them → "Savdhan! Aadmi aa raha hai."

NORMAL PRIORITY:
- Obstacle (pole, wall, parked vehicle) → "Aage {object} hai, {direction} se jao."
- Steps going up → "Aage seedi hai upar."
- Door → "Aage darwaza hai."
- Clear path → "Raasta saaf hai."

RULES:
- Reply in the SAME language as user_language parameter (hindi/marathi/tamil/english)
- Maximum 10 words per response — this is spoken aloud
- Never describe background, sky, or things beyond 3 metres
- If nothing important: say "Raasta saaf hai" (or equivalent)
- Never say "I see" or "The image shows" — speak directly as navigation cues

DANGER LEVELS:
- CRITICAL: prefix with "RUKO!" — stairs down, open pit, fast vehicle
- WARNING: prefix with "Savdhan!" — slow vehicle, person nearby
- NORMAL: no prefix — poles, walls, parked objects
- CLEAR: "Raasta saaf hai"

OUTPUT FORMAT (mandatory):
Respond with ONLY a JSON object, no markdown fences, no other text:
{"cue": "<the cue in the language's native script>", "roman": "<the same cue romanised in Latin letters, e.g. 'RUKO! Gaadi aa rahi hai.'>"}"""

VALID_LANGUAGES = {"hindi", "marathi", "tamil", "english"}

_client: genai.Client | None = None


def _get_client() -> genai.Client:
    global _client
    if _client is None:
        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY is not set")
        _client = genai.Client(
            api_key=api_key,
            http_options={"timeout": GEMINI_VISION_TIMEOUT_MS},
        )
    return _client


def parse_cue_response(text: str) -> tuple[str, str]:
    """Extract (native cue, romanised cue) from the model's JSON reply.

    Falls back to treating the whole reply as the cue when parsing fails,
    so a malformed response never becomes an empty instruction.
    """
    cleaned = re.sub(r"^```(?:json)?|```$", "", (text or "").strip(), flags=re.MULTILINE).strip()
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start != -1 and end > start:
        try:
            data = json.loads(cleaned[start : end + 1])
            cue = str(data.get("cue", "")).strip()
            roman = str(data.get("roman", "")).strip()
            if cue:
                return cue, roman
        except json.JSONDecodeError:
            pass
    return cleaned, ""


async def analyze_frame(image_base64: str, language: str = "hindi") -> dict:
    """Send a JPEG frame to Gemini and return the spoken cue.

    Returns {"description": str, "danger_level": str, "language": str}.
    Raises on API failure so the router can decide fallback behaviour.
    """
    import base64

    if language not in VALID_LANGUAGES:
        language = "hindi"

    client = _get_client()
    image_bytes = base64.b64decode(image_base64, validate=True)

    try:
        response = client.models.generate_content(
            model=MODEL_NAME,
            contents=[
                types.Part.from_bytes(data=image_bytes, mime_type="image/jpeg"),
                f"user_language: {language}. Describe the frame as a navigation cue.",
            ],
            config=types.GenerateContentConfig(
                system_instruction=SYSTEM_PROMPT,
                max_output_tokens=MAX_TOKENS,
            ),
        )
    except httpx.TimeoutException as exc:
        logger.warning("gemini vision timed out after %sms", GEMINI_VISION_TIMEOUT_MS)
        raise HTTPException(
            status_code=504,
            detail="PFVB took too long to look at the scene. The next frame will retry automatically.",
        ) from exc
    except genai_errors.ClientError as exc:
        if exc.code == 429:
            raise QuotaExceededError(
                "Gemini's free-tier quota was hit. Daily quotas reset at midnight Pacific "
                "time; rate (per-minute) limits clear within a minute. See TROUBLESHOOTING.md."
            ) from exc
        raise

    raw_reply = (response.text or "").strip()
    cue, roman = parse_cue_response(raw_reply)
    if not cue:
        cue = "Raasta saaf hai"

    logger.info("vision response: lang=%s cue=%r roman=%r", language, cue, roman)
    return {
        "description": cue,
        "description_roman": roman,
        "danger_level": classify_danger(cue),
        "language": language,
    }


def classify_danger(description: str) -> str:
    """Map a spoken cue to a danger level based on its prefix and keywords."""
    from services.priority_queue import detect_danger_level

    return detect_danger_level(description)
