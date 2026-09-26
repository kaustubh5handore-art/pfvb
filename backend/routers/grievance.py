"""POST /api/grievance — spoken complaint in, formal CPGRAMS-ready complaint out.

Also GET /api/grievance/history — past complaints for a user, so a filed
grievance survives a page refresh (web) or is retrievable later (WhatsApp).
"""

import json
import logging

from fastapi import APIRouter, Request, HTTPException
from pydantic import BaseModel, Field, field_validator

from middleware.security import limiter
from services import gemini_text, db
from services.gemini_text import QuotaExceededError

logger = logging.getLogger("pathfinder.grievance")

router = APIRouter(prefix="/api/grievance", tags=["grievance"])

GRIEVANCE_SYSTEM_PROMPT = """You convert a spoken, unstructured complaint into a formal complaint \
suitable for submission to CPGRAMS (India's Centralized Public Grievance Redress and Monitoring \
System).

Respond ONLY with a JSON object, no other text, matching exactly this shape:
{
  "ministry_or_department": "<best guess department, or 'unclear - ask user' if you cannot tell>",
  "urgency": "<low|medium|high>",
  "subject": "<one line, under 15 words>",
  "formal_complaint_text": "<3-6 sentences, formal register, third person where natural, \
factual, no invented details>",
  "missing_information": ["<anything needed to file this properly that the user did not say>"]
}

Never invent facts, names, dates, or reference numbers the user did not state. If information is \
missing, list it in missing_information instead of guessing.
"""


class GrievanceRequest(BaseModel):
    spoken_complaint: str = Field(..., min_length=1, max_length=4000)
    language: str = Field(default="en", max_length=10)
    # Web app sends a random id it generates and stores in the browser
    # (see frontend/lib/api.ts getSessionId()). WhatsApp uses the phone number.
    session_id: str = Field(..., min_length=1, max_length=200)

    @field_validator("spoken_complaint")
    @classmethod
    def not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("spoken_complaint must not be blank")
        return v.strip()


class GrievanceResponse(BaseModel):
    id: str
    ministry_or_department: str
    urgency: str
    subject: str
    formal_complaint_text: str
    missing_information: list[str]


class GrievanceHistoryItem(GrievanceResponse):
    created_at: str


def generate_grievance_fields(spoken_complaint: str, language: str) -> dict:
    """Exposed (not underscored) so routers/whatsapp.py can reuse it directly."""
    raw = gemini_text.ask_text(
        GRIEVANCE_SYSTEM_PROMPT,
        f"User's language: {language}. Spoken complaint (transcribed): {spoken_complaint}",
        max_tokens=600,
    )
    try:
        cleaned = raw.strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
        return json.loads(cleaned)
    except (json.JSONDecodeError, TypeError) as exc:
        raise HTTPException(status_code=502, detail="Could not structure the complaint; please try rephrasing.") from exc


@router.post("", response_model=GrievanceResponse)
@limiter.limit("10/minute")
async def file_grievance(request: Request, body: GrievanceRequest) -> GrievanceResponse:
    try:
        fields = generate_grievance_fields(body.spoken_complaint, body.language)
    except QuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    try:
        user = await db.get_or_create_user(identifier=body.session_id, channel="web")
        record = await db.save_grievance(user["id"], fields)
    except Exception as exc:  # noqa: BLE001 — a Supabase failure must not be a raw 500
        logger.error("grievance save failed: %s", exc)
        raise HTTPException(
            status_code=502,
            detail="Could not save the complaint right now. It was understood — please try again shortly.",
        ) from exc

    return GrievanceResponse(
        id=record["id"],
        ministry_or_department=record["ministry_or_department"],
        urgency=record["urgency"],
        subject=record["subject"],
        formal_complaint_text=record["formal_complaint_text"],
        missing_information=record["missing_information"],
    )


@router.get("/history", response_model=list[GrievanceHistoryItem])
@limiter.limit("30/minute")
async def grievance_history(request: Request, session_id: str) -> list[GrievanceHistoryItem]:
    try:
        records = await db.get_grievance_history(session_id)
    except Exception as exc:  # noqa: BLE001 — Supabase not configured shouldn't 500 the page
        logger.warning("grievance history unavailable: %s", exc)
        return []
    return [
        GrievanceHistoryItem(
            id=r["id"],
            ministry_or_department=r["ministry_or_department"],
            urgency=r["urgency"],
            subject=r["subject"],
            formal_complaint_text=r["formal_complaint_text"],
            missing_information=r.get("missing_information") or [],
            created_at=r["created_at"],
        )
        for r in records
    ]
