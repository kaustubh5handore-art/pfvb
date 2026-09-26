"""POST /api/grievance — spoken complaint in, formal CPGRAMS-ready complaint out.

Also POST /api/grievance/history — past complaints for a user, so a filed
grievance survives a page refresh (web) or is retrievable later (WhatsApp).

History is a POST by security design: the session identifier is a bearer
credential, and GET would place it in the URL/query string where it leaks
into access logs and proxies. The body-borne UUID is strictly validated.
"""

import json
import logging
import uuid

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


class HistoryRequest(BaseModel):
    """Body for POST /history — the session credential travels in the body,
    never in the URL (access logs and proxies would otherwise record it)."""

    session_id: str = Field(..., min_length=1, max_length=200)

    @field_validator("session_id")
    @classmethod
    def session_id_is_uuid(cls, v: str) -> str:
        try:
            return str(uuid.UUID(v))
        except ValueError as exc:
            raise ValueError("session_id must be a valid UUID") from exc


@router.post("/history", response_model=list[GrievanceHistoryItem])
@limiter.limit("30/minute")
async def grievance_history(request: Request, body: HistoryRequest) -> list[GrievanceHistoryItem]:
    try:
        records = await db.get_grievance_history(body.session_id)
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
