"""Portal Guide — the government-process navigator.

Three endpoints:
- GET  /api/guide/services          — the service picker (no AI, always works)
- GET  /api/guide/services/{id}     — full step-by-step playbook
- POST /api/guide/screen            — screenshot of the portal in, located
                                      guidance out: which step the user is on,
                                      what to enter where, what happens next.

Security model (non-negotiable): OTPs, passwords, PINs, and document uploads
NEVER flow through PFVB. The system prompt forbids the model from asking for
secret values, and every response about a sensitive step carries an explicit
reminder that the user types/uploads personally.
"""

import base64
import json
import logging
import re

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from middleware.security import limiter
from services import gemini_text, guide_playbooks
from services.gemini_text import QuotaExceededError

logger = logging.getLogger("pathfinder.guide")

router = APIRouter(prefix="/api/guide", tags=["guide"])

MAX_IMAGE_BYTES = 5 * 1024 * 1024  # screenshots are bigger than nav frames
_MAGIC = {
    b"\xff\xd8\xff": "image/jpeg",
    b"\x89PNG": "image/png",
    # RIFF....WEBP
    b"RIFF": "image/webp",
}
_VALID_LANGUAGES = {"hindi", "marathi", "tamil", "english"}

LANG_INSTRUCTION = {
    "hindi": "हिंदी (Hindi, Devanagari script)",
    "marathi": "मराठी (Marathi, Devanagari script)",
    "tamil": "தமிழ் (Tamil, Tamil script)",
    "english": "English (simple Indian English)",
}

GUIDE_SYSTEM_PROMPT = """You are PFVB's Portal Guide. A person with a visual disability is trying \
to complete an Indian government service online (Aadhaar, ration card, MGNREGA, certificates, \
pension, etc). They sent a screenshot or camera photo of the portal page they are currently on.

You are given the official step-by-step playbook for the service they are following. Your job:
1. Work out which playbook step (or part of a step) the screen shows. If the screen is not part \
of the portal or is unreadable, say so plainly — never guess a step number.
2. Describe what is on the screen that matters: which form fields, buttons, or links are present.
3. Tell the user exactly what to do now: what information or document is needed, WHERE on the \
screen to enter or tap it (e.g. "the first box, under the heading ..."), and what to expect next.

Hard security rules:
- NEVER ask the user to speak, type, or share an OTP, password, PIN, or full card number to you \
or to anyone. Sensitive fields are typed by the user personally.
- For file uploads, the user selects the file personally; you only explain which document is \
needed and what a correct upload looks like.
- Warn against fake "help" agents: no government worker asks for OTPs over phone or WhatsApp.

Your answer will be read aloud by text-to-speech, so keep every text field short, plain, and \
jargon-free. Reply ONLY with JSON of this exact shape:
{
  "matched_step": <integer step number, or 0 if the screen is not part of the process or unreadable>,
  "confidence": "<high | medium | low>",
  "screen_summary": "<one short sentence: what page this is>",
  "actions": ["<one short instruction per action, in order, max 3>"],
  "sensitive_warning": "<short warning if this step involves OTP/password/PIN/upload, else empty string>",
  "needs_confirmation": <true only if the next action submits/commits data, else false>,
  "next_step_hint": "<one short sentence about what comes after>"
}
"""


class ScreenRequest(BaseModel):
    image_base64: str = Field(..., min_length=64, max_length=7_500_000)
    service_id: str = Field(..., min_length=1, max_length=64)
    language: str = Field(default="english", max_length=10)
    current_step: int = Field(default=0, ge=0, le=50)

    @field_validator("language")
    @classmethod
    def language_allowed(cls, v: str) -> str:
        v = v.strip().lower()
        if v not in _VALID_LANGUAGES:
            raise ValueError(f"language must be one of {sorted(_VALID_LANGUAGES)}")
        return v

    @field_validator("service_id")
    @classmethod
    def service_known(cls, v: str) -> str:
        if guide_playbooks.get_playbook(v.strip()) is None:
            raise ValueError("unknown service_id")
        return v.strip()


class ScreenResponse(BaseModel):
    matched_step: int
    confidence: str
    screen_summary: str
    actions: list[str]
    sensitive_warning: str
    needs_confirmation: bool
    next_step_hint: str
    language: str


def _decode_image(image_base64: str) -> tuple[bytes, str]:
    """Decode base64, enforce size, and detect the real type from magic bytes
    (the declared content type of a pasted/uploaded screenshot is untrusted)."""
    try:
        raw = base64.b64decode(image_base64, validate=True)
    except Exception as exc:  # noqa: BLE001 — binascii errors vary by version
        raise HTTPException(status_code=400, detail="image_base64 is not valid base64") from exc

    if len(raw) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image too large (max 5MB).")

    for magic, media_type in _MAGIC.items():
        if raw.startswith(magic):
            # WEBP needs the four-CC check: RIFF....WEBP
            if media_type == "image/webp" and raw[8:12] != b"WEBP":
                continue
            return raw, media_type

    raise HTTPException(status_code=400, detail="Only JPEG, PNG, or WEBP images are accepted.")


def _parse_model_json(raw: str) -> dict:
    """Tolerant JSON parse — strip code fences and grab the first {...} block."""
    text = raw.strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text)
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        match = re.search(r"\{.*\}", text, re.DOTALL)
        if not match:
            raise HTTPException(status_code=502, detail="Screen analysis returned an unreadable answer.")
        data = json.loads(match.group(0))
    if not isinstance(data, dict):
        raise HTTPException(status_code=502, detail="Screen analysis returned an unreadable answer.")
    return data


def _sanitize_analysis(data: dict, language: str) -> ScreenResponse:
    """Coerce the model's JSON into the response contract, clamping anything
    suspicious. The security fields are never dropped by this path."""
    try:
        matched = int(data.get("matched_step", 0) or 0)
    except (TypeError, ValueError):
        matched = 0
    matched = max(0, min(matched, 50))

    confidence = str(data.get("confidence", "low")).lower()
    if confidence not in {"high", "medium", "low"}:
        confidence = "low"

    actions_raw = data.get("actions", [])
    if not isinstance(actions_raw, list):
        actions_raw = []
    actions = [str(a).strip()[:300] for a in actions_raw if str(a).strip()][:4]

    sensitive_warning = str(data.get("sensitive_warning", "") or "").strip()[:400]
    needs_confirmation = bool(data.get("needs_confirmation", False))

    return ScreenResponse(
        matched_step=matched,
        confidence=confidence,
        screen_summary=str(data.get("screen_summary", "")).strip()[:400],
        actions=actions,
        sensitive_warning=sensitive_warning,
        needs_confirmation=needs_confirmation,
        next_step_hint=str(data.get("next_step_hint", "")).strip()[:400],
        language=language,
    )


@router.get("/services")
@router.get("/playbooks", include_in_schema=False)
def list_guide_services() -> list[dict]:
    return guide_playbooks.list_services()


@router.get("/services/{service_id}")
@router.get("/playbooks/{service_id}", include_in_schema=False)
def get_guide_service(service_id: str) -> dict:
    playbook = guide_playbooks.get_playbook(service_id)
    if playbook is None:
        raise HTTPException(status_code=404, detail="Unknown service.")
    return {"id": service_id, **playbook}


@router.post("/screen", response_model=ScreenResponse)
@limiter.limit("10/minute")
async def analyze_screen(request: Request, body: ScreenRequest) -> ScreenResponse:
    image_bytes, media_type = _decode_image(body.image_base64)
    playbook = guide_playbooks.get_playbook(body.service_id)
    assert playbook is not None  # validator guarantees this

    user_text = (
        f"The user is following this service: {playbook['name']}.\n"
        f"Official playbook steps (ground truth — never invent others):\n"
        f"{guide_playbooks.steps_for_prompt(body.service_id)}\n\n"
    )
    if body.current_step > 0:
        user_text += f"The user says they believe they are on step {body.current_step}.\n"
    user_text += (
        f"Respond in {LANG_INSTRUCTION[body.language]}. "
        f"Analyse the attached portal screenshot and reply with the JSON object."
    )

    try:
        raw = gemini_text.ask_with_image_json(
            GUIDE_SYSTEM_PROMPT, user_text, image_bytes, media_type
        )
    except QuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc

    try:
        data = _parse_model_json(raw)
    except json.JSONDecodeError as exc:
        logger.error("guide screen JSON unparseable: %s", exc)
        raise HTTPException(status_code=502, detail="Screen analysis returned an unreadable answer.") from exc

    return _sanitize_analysis(data, body.language)
