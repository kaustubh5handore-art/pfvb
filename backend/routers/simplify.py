"""POST /api/simplify — rewrite complex text into very simple language.

Serves people with cognitive or learning disabilities: government letters,
notices, and scheme documents are dense; this returns a plain-language
version of the same content, ready to be read aloud by the frontend.
"""

import logging

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from middleware.security import limiter
from services import gemini_text
from services.gemini_text import QuotaExceededError

logger = logging.getLogger("pathfinder.simplify")

router = APIRouter(prefix="/api/simplify", tags=["simplify"])

SIMPLIFY_SYSTEM_PROMPT = """You are PFVB's text simplifier for people with cognitive or \
learning disabilities in India. Rewrite the user's text into very simple language:

- Keep EVERY key fact (amounts, dates, names, deadlines, actions required) — \
simplify the words, never the information.
- Short sentences, one idea per sentence, everyday words, no jargon, no idioms.
- Keep the same language the input is written in (Hindi stays Hindi, English \
stays English, and so on).
- If the input contains an action the reader must take, list it as numbered \
steps at the end.
- Reply with ONLY the simplified text — no preamble, no explanation, no markdown.
"""


class SimplifyRequest(BaseModel):
    text: str = Field(..., min_length=10, max_length=5000)
    language: str = Field(default="en", max_length=10)

    @field_validator("text")
    @classmethod
    def not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("text must not be blank")
        return v.strip()


class SimplifyResponse(BaseModel):
    simple: str
    original_chars: int


@router.post("", response_model=SimplifyResponse)
@limiter.limit("10/minute")
def simplify(request: Request, body: SimplifyRequest) -> SimplifyResponse:
    try:
        simple = gemini_text.ask_text(
            SIMPLIFY_SYSTEM_PROMPT,
            f"Rewrite this in very simple language:\n\n{body.text}",
            max_tokens=1024,
        )
    except QuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc

    if not simple:
        raise HTTPException(status_code=502, detail="Simplification returned an empty answer.")

    logger.info("simplify: %d chars -> %d chars", len(body.text), len(simple))
    return SimplifyResponse(simple=simple, original_chars=len(body.text))
