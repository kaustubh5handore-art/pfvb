"""POST /api/tts — native-speaker audio for cues (Sarvam bulbul)."""

import base64
import logging

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from middleware.security import limiter, sanitize_text
from services import tts

logger = logging.getLogger("pathfinder.tts")

router = APIRouter(prefix="/api/tts", tags=["tts"])

VALID_LANGUAGES = {"hindi", "marathi", "tamil", "english"}


class TTSRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=200)
    language: str = "hindi"

    @field_validator("language")
    @classmethod
    def language_allowed(cls, v: str) -> str:
        v = v.strip().lower()
        if v not in VALID_LANGUAGES:
            raise ValueError(f"language must be one of {sorted(VALID_LANGUAGES)}")
        return v


class TTSResponse(BaseModel):
    audio_base64: str
    format: str


@router.post("", response_model=TTSResponse)
@limiter.limit("30/minute")
async def synthesize(request: Request, body: TTSRequest) -> TTSResponse:
    if not tts.is_configured():
        raise HTTPException(
            status_code=503,
            detail="Cloud voice is not configured on this server.",
        )
    text = sanitize_text(body.text, max_length=200)
    if not text:
        raise HTTPException(status_code=400, detail="Empty text")

    audio = await tts.synthesize(text, body.language)
    if audio is None:
        raise HTTPException(status_code=502, detail="Cloud voice synthesis failed.")

    return TTSResponse(
        audio_base64=base64.b64encode(audio).decode("ascii"), format="wav"
    )
