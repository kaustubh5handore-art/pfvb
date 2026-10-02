"""POST /api/identify — quick visual identification for blind users.

kind="currency": identify an Indian currency note from a camera frame and
return a short spoken answer (denomination + one detail). Uses the same
Gemini vision pattern as Navigate/Document, but with an identification-
specific prompt and a tighter response contract.
"""

import json
import logging
import re

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel, field_validator

from middleware.security import limiter, validate_image_upload
from services import gemini_text
from services.gemini_text import QuotaExceededError
from google.genai import errors as genai_errors

logger = logging.getLogger("pathfinder.identify")

router = APIRouter(prefix="/api/identify", tags=["identify"])

VALID_LANGUAGES = {"hindi", "marathi", "tamil", "english"}
VALID_KINDS = {"currency"}

LANG_INSTRUCTION = {
    "hindi": "Hindi (Devanagari script)",
    "marathi": "Marathi (Devanagari script)",
    "tamil": "Tamil (Tamil script)",
    "english": "simple Indian English",
}

CURRENCY_SYSTEM_PROMPT = """You are PFVB's currency identifier for a blind user in India. \
An image of a banknote (or what should be a banknote) is sent to you.

Identify the Indian currency note. Look for the denomination numeral, the \
portrait, the colour, and the Mahatma Gandhi New Series markings.

Reply ONLY with JSON, no markdown fences:
{
  "denomination": "<e.g. Rs 500, Rs 100, or NOT_A_NOTE>",
  "spoken": "<ONE short spoken sentence in the requested language: the \
denomination and one identifying feature, max 12 words. If it is not a note \
or unreadable, say so plainly and ask for a clearer photo.>",
  "confidence": "<high | medium | low>"
}

Rules:
- NEVER guess a denomination you cannot see. If unclear, set denomination to \
"NOT_A_NOTE" or "UNCLEAR" and explain in `spoken`.
- `spoken` is read aloud via text-to-speech: plain words, no symbols except \
the amount, no markdown.
"""


class IdentifyResponse(BaseModel):
    kind: str
    denomination: str
    spoken: str
    confidence: str
    language: str


def _parse_model_json(raw: str) -> dict:
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", (raw or "").strip(), flags=re.MULTILINE).strip()
    start, end = text.find("{"), text.rfind("}")
    if start != -1 and end > start:
        try:
            data = json.loads(text[start : end + 1])
            if isinstance(data, dict):
                return data
        except json.JSONDecodeError:
            pass
    return {}


def _unclear_spoken(language: str) -> str:
    """Honest fallback spoken line when the note cannot be read (existing
    convention: full sentence for English, short line otherwise)."""
    return (
        "Could not read the note clearly. Please hold it flat, all corners "
        "visible, and try again."
        if language == "english"
        else "Could not read the note clearly. Please try again."
    )


@router.post("", response_model=IdentifyResponse)
@limiter.limit("10/minute")
async def identify(
    request: Request,
    file: UploadFile = File(...),
    language: str = Form(default="english"),
    kind: str = Form(default="currency"),
) -> IdentifyResponse:
    language = language.strip().lower()
    if language not in VALID_LANGUAGES:
        raise HTTPException(status_code=400, detail=f"language must be one of {sorted(VALID_LANGUAGES)}")
    if kind.strip().lower() not in VALID_KINDS:
        raise HTTPException(status_code=400, detail=f"kind must be one of {sorted(VALID_KINDS)}")

    image_bytes = await file.read()
    # Accept only JPEG here: currency close-ups are captured by our own
    # canvas (always JPEG); rejecting other types keeps the contract tight.
    if file.content_type != "image/jpeg":
        raise HTTPException(status_code=400, detail="Only JPEG photos are accepted.")
    validate_image_upload(file.content_type, len(image_bytes))

    user_text = (
        f"user_language: {language} ({LANG_INSTRUCTION[language]}). "
        f"Identify the currency note in the image and reply with the JSON object."
    )
    try:
        raw = gemini_text.ask_with_image_json(
            CURRENCY_SYSTEM_PROMPT, user_text, image_bytes, "image/jpeg"
        )
    except QuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except genai_errors.ClientError as exc:
        # Gemini refuses to PROCESS the image itself (e.g. 400 INVALID_ARGUMENT
        # "Unable to process input image" for a genuinely unreadable/corrupt
        # frame). That is a client-image problem, not a server failure: return
        # the honest UNCLEAR/low contract so the existing frontend retake path
        # runs — never a 500, never a guessed denomination.
        logger.warning("identify: gemini rejected the image (%s): %s", exc.code, exc)
        return IdentifyResponse(
            kind=kind.strip().lower(),
            denomination="UNCLEAR",
            spoken=_unclear_spoken(language),
            confidence="low",
            language=language,
        )

    data = _parse_model_json(raw)
    denomination = str(data.get("denomination", "UNCLEAR")).strip()[:40] or "UNCLEAR"
    spoken = str(data.get("spoken", "")).strip()[:300]
    confidence = str(data.get("confidence", "low")).strip().lower()
    if confidence not in {"high", "medium", "low"}:
        confidence = "low"
    if not spoken:
        spoken = _unclear_spoken(language)

    logger.info(
        "identify response: kind=%s lang=%s denom=%r conf=%s",
        kind, language, denomination, confidence,
    )
    return IdentifyResponse(
        kind=kind.strip().lower(),
        denomination=denomination,
        spoken=spoken,
        confidence=confidence,
        language=language,
    )
