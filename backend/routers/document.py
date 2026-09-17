"""POST /api/document — photograph a government document, get spoken next steps."""

import logging

from fastapi import APIRouter, HTTPException, UploadFile, File, Form, Request
from pydantic import BaseModel

from middleware.security import limiter, validate_image_upload
from services import gemini_text, hallucination_shield
from services.gemini_text import QuotaExceededError

logger = logging.getLogger("pathfinder.document")

router = APIRouter(prefix="/api/document", tags=["document"])


class DocumentResponse(BaseModel):
    guidance: str
    risk_flag: str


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
        draft = gemini_text.ask_with_image(
            gemini_text.DOCUMENT_SYSTEM_PROMPT,
            f"Respond in language code '{language}'. What is this document and what should the user do next?",
            image_bytes,
            file.content_type,
        )
    except QuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    review = hallucination_shield.review(draft)
    final = hallucination_shield.append_disclaimer_if_needed(draft, review)
    return DocumentResponse(guidance=final, risk_flag=review["risk"])
