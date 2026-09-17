"""Cloud TTS — Sarvam AI bulbul voices that natively pronounce Hindi/Marathi/Tamil.

Web Speech API only sounds right when the OS has native Indic voices installed;
most devices don't. When SARVAM_API_KEY is configured, the backend synthesises
real native-speaker audio and the frontend plays it instead.
"""

import base64
import logging
import os

import httpx

logger = logging.getLogger("pathfinder.tts")

SARVAM_TTS_URL = "https://api.sarvam.ai/text-to-speech"

LANGUAGE_CODES = {
    "hindi": "hi-IN",
    "marathi": "mr-IN",
    "tamil": "ta-IN",
    "english": "en-IN",
}

MAX_TEXT_CHARS = 200


def is_configured() -> bool:
    return bool(os.getenv("SARVAM_API_KEY"))


async def synthesize(text: str, language: str) -> bytes | None:
    """Return WAV audio bytes for the text, or None when unavailable/failed."""
    api_key = os.getenv("SARVAM_API_KEY")
    if not api_key or not text:
        return None

    text = text[:MAX_TEXT_CHARS]
    lang_code = LANGUAGE_CODES.get(language, "hi-IN")
    body = {
        "text": text,
        "language_code": lang_code,
        "speaker": os.getenv("SARVAM_TTS_SPEAKER", "anushka"),
        "model": os.getenv("SARVAM_TTS_MODEL", "bulbul:v2"),
    }
    headers = {"api-subscription-key": api_key}

    try:
        async with httpx.AsyncClient(timeout=8) as client:
            resp = await client.post(SARVAM_TTS_URL, json=body, headers=headers)
            if resp.status_code == 422:
                # Some API revisions name the language field differently.
                body["target_language_code"] = body.pop("language_code")
                resp = await client.post(SARVAM_TTS_URL, json=body, headers=headers)
            resp.raise_for_status()
            audios = resp.json().get("audios", [])
            if not audios:
                logger.warning("sarvam returned no audio")
                return None
            return base64.b64decode(audios[0])
    except Exception as exc:  # noqa: BLE001 — voice must fall back, never break
        logger.warning("sarvam tts failed: %s", exc)
        return None
