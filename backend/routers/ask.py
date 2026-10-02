"""POST /api/ask — spoken question in, plain-language spoken answer out."""

import logging

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from middleware.security import limiter
from services import gemini_text, emotion_detection, hallucination_shield
from services.gemini_text import QuotaExceededError

logger = logging.getLogger("pathfinder.ask")

router = APIRouter(prefix="/api/ask", tags=["ask"])


class AskRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    language: str = Field(default="en", max_length=10)

    @field_validator("text")
    @classmethod
    def not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("text must not be blank")
        return v.strip()


class AskResponse(BaseModel):
    answer: str
    risk_flag: str


@router.post("", response_model=AskResponse)
@limiter.limit("20/minute")
def ask(request: Request, body: AskRequest) -> AskResponse:
    # P1: tone adapts only on confident classification (low → neutral tone).
    tone = emotion_detection.detect_for_tone(body.text)
    system_prompt = gemini_text.ASK_SYSTEM_PROMPT.format(tone=tone)

    draft = None
    try:
        draft = gemini_text.ask_text(
            system_prompt,
            f"Respond in language code '{body.language}'. User said: {body.text}",
        )
    except QuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    review = hallucination_shield.review(draft)
    final_answer = hallucination_shield.append_disclaimer_if_needed(draft, review)

    return AskResponse(answer=final_answer, risk_flag=review["risk"])
