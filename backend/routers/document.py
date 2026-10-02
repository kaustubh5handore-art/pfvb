"""POST /api/document — photograph a government document, get spoken next steps.

P1: the response carries a structured `confidence` (high|medium|low) so the
frontend can distinguish a usable reading from an honest retake request —
same pattern as the identify router. The Hallucination Shield still reviews
the guidance text unchanged."""

import json
import logging
import re

from fastapi import APIRouter, HTTPException, UploadFile, File, Form, Request
from pydantic import BaseModel

from middleware.security import limiter, validate_image_upload
from services import gemini_text, hallucination_shield
from services.gemini_text import QuotaExceededError
from google.genai import errors as genai_errors

logger = logging.getLogger("pathfinder.document")

router = APIRouter(prefix="/api/document", tags=["document"])


class DocumentResponse(BaseModel):
    guidance: str
    risk_flag: str
    confidence: str = "high"


def _parse_document_json(raw: str) -> dict:
    """Parse the model's JSON reply; on any failure return the raw prose as
    guidance with medium confidence (the prose is still the model's honest
    answer — never discarded, never guessed)."""
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", (raw or "").strip(), flags=re.MULTILINE).strip()
    start, end = text.find("{"), text.rfind("}")
    if start != -1 and end > start:
        try:
            data = json.loads(text[start : end + 1])
            if isinstance(data, dict):
                return data
        except json.JSONDecodeError:
            pass
    return {"guidance": text, "confidence": "medium"}


@router.post("", response_model=DocumentResponse)
@limiter.limit("10/minute")
async def read_document(
    request: Request,
    file: UploadFile = File(...),
    language: str = Form(default="en"),
) -> DocumentResponse:
    image_bytes = await file.read()
    validate_image_upload(file.content_type, len(image_bytes))

    try:
        raw = gemini_text.ask_with_image_json(
            gemini_text.DOCUMENT_SYSTEM_PROMPT,
            f"Respond in language code '{language}'. What is this document and what should the user do next?",
            image_bytes,
            file.content_type,
        )
    except QuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    except genai_errors.ClientError as exc:
        # Gemini refuses to PROCESS the image (400 INVALID_ARGUMENT for a
        # genuinely unreadable/corrupt frame). Client-image problem, not a
        # server failure: honest low-confidence recovery guidance — never a
        # 500, never invented content.
        logger.warning("document: gemini rejected the image (%s): %s", exc.code, exc)
        return DocumentResponse(
            guidance=(
                "The photo could not be processed. Please retake it in better "
                "light with the whole document in frame."
            ),
            risk_flag="low",
            confidence="low",
        )
    parsed = _parse_document_json(raw)
    guidance = str(parsed.get("guidance", "")).strip() or str(raw).strip()
    confidence = str(parsed.get("confidence", "medium")).strip().lower()
    if confidence not in {"high", "medium", "low"}:
        confidence = "medium"
    review = hallucination_shield.review(guidance)
    final = hallucination_shield.append_disclaimer_if_needed(guidance, review)
    return DocumentResponse(guidance=final, risk_flag=review["risk"], confidence=confidence)
