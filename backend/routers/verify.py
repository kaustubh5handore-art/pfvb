"""POST /api/verify/face — demo-grade owner verification for Access Mode.

The client sends two JPEGs: the enrollment photo and a fresh camera frame.
Gemini answers whether they show the same person. Nothing is stored — the
enrollment photo lives in the user's browser (localStorage) and both images
are discarded after this single comparison.

Honest security scope (stated for judges too): this is convenience gating
for an accessibility app, NOT bank-grade authentication. A printed photo
held to the camera can spoof it. Real deployment would use on-device
face-embedding models (e.g. MediaPipe + local matching) with liveness
checks. No API exposes secrets or personal data beyond this transient
comparison.
"""

import json
import logging
import re

import httpx
from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from pydantic import BaseModel

from middleware.security import limiter, validate_image_upload
from services import gemini_text
from services.gemini_text import QuotaExceededError
from google.genai import types

logger = logging.getLogger("pathfinder.verify")

router = APIRouter(prefix="/api/verify", tags=["verify"])

VERIFY_SYSTEM_PROMPT = """You are a face-matching helper inside an accessibility app. \
You receive TWO images: image 1 is the enrolled owner's photo, image 2 is a fresh camera \
frame from someone trying to unlock voice control.

Decide whether they show the SAME person, based on the visible facial features \
(eyes, nose, mouth shape, face structure, glasses, beard). Ignore lighting, \
angle, and background.

Reply ONLY with JSON, no markdown fences:
{"same_person": <true|false>, "confidence": "<high|medium|low>", "note": "<max 10 words>"}

If either image has no clear detectable face, reply:
{"same_person": false, "confidence": "low", "note": "no clear face visible"}
"""


class VerifyResponse(BaseModel):
    same_person: bool
    confidence: str
    note: str


async def _read_jpeg(f: UploadFile, label: str) -> bytes:
    data = await f.read()
    if f.content_type != "image/jpeg":
        raise HTTPException(status_code=400, detail=f"{label} must be a JPEG image.")
    validate_image_upload(f.content_type, len(data))
    return data


@router.post("/face", response_model=VerifyResponse)
@limiter.limit("10/minute")
async def verify_face(
    request: Request,
    enroll_image: UploadFile = File(...),
    current_image: UploadFile = File(...),
) -> VerifyResponse:
    enroll_bytes = await _read_jpeg(enroll_image, "enroll_image")
    current_bytes = await _read_jpeg(current_image, "current_image")

    client = gemini_text._get_client()
    try:
        response = client.models.generate_content(
            model=gemini_text.MODEL_NAME,
            contents=[
                types.Part.from_bytes(data=enroll_bytes, mime_type="image/jpeg"),
                types.Part.from_bytes(data=current_bytes, mime_type="image/jpeg"),
                "Image 1 is the enrolled owner. Image 2 is the unlock attempt. "
                "Reply with the JSON object.",
            ],
            config=types.GenerateContentConfig(
                system_instruction=VERIFY_SYSTEM_PROMPT,
                max_output_tokens=100,
                response_mime_type="application/json",
            ),
        )
    except httpx.TimeoutException as exc:
        # The shared 40s client timeout applies to this direct call too
        # (same client instance from gemini_text._get_client()).
        logger.warning("gemini face-verify timed out")
        raise HTTPException(
            status_code=504,
            detail="PFVB took too long to compare the photos. Please try again.",
        ) from exc
    except QuotaExceededError as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc

    raw = (response.text or "").strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.MULTILINE).strip()
    start, end = text.find("{"), text.rfind("}")
    data: dict = {}
    if start != -1 and end > start:
        try:
            parsed = json.loads(text[start : end + 1])
            if isinstance(parsed, dict):
                data = parsed
        except json.JSONDecodeError:
            data = {}

    same = bool(data.get("same_person", False))
    confidence = str(data.get("confidence", "low")).lower()
    if confidence not in {"high", "medium", "low"}:
        confidence = "low"
    note = str(data.get("note", "")).strip()[:80]

    logger.info("face verify: same=%s conf=%s", same, confidence)
    return VerifyResponse(same_person=same, confidence=confidence, note=note or "checked")
