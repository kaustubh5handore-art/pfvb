"""POST /api/whatsapp/inbound — Twilio WhatsApp webhook.

Supports: plain text questions, voice notes (transcribed via Bhashini),
`language <name>` to set a per-user language preference, and
`complaint: <text>` / `complaint <text>` to file a grievance.
"""

import logging

import httpx
from fastapi import APIRouter, Request, Depends
from fastapi.responses import PlainTextResponse
from twilio.twiml.messaging_response import MessagingResponse

from middleware.security import verify_twilio_signature, limiter
from services import gemini_text, db, emotion_detection, hallucination_shield, stt_bhashini
from routers.grievance import generate_grievance_fields
from services.gemini_text import QuotaExceededError

logger = logging.getLogger("pathfinder.whatsapp")

router = APIRouter(prefix="/api/whatsapp", tags=["whatsapp"])

MAX_MEDIA_BYTES = 8 * 1024 * 1024  # matches the document-upload cap; voice notes are small
DEFAULT_LANGUAGE = "hi"

# Short codes Bhashini understands, keyed by the plain-English name a user might type.
_LANGUAGE_NAMES = {
    "hindi": "hi", "bengali": "bn", "tamil": "ta", "telugu": "te",
    "marathi": "mr", "gujarati": "gu", "kannada": "kn", "malayalam": "ml",
    "punjabi": "pa", "odia": "or", "english": "en",
}


def _download_twilio_media(media_url: str, account_sid: str, auth_token: str) -> bytes:
    with httpx.Client(auth=(account_sid, auth_token), timeout=15) as client:
        resp = client.get(media_url)
        resp.raise_for_status()
        if len(resp.content) > MAX_MEDIA_BYTES:
            raise ValueError("Voice note too large.")
        return resp.content


def _answer_question(user_text: str) -> str:
    # P1: tone adapts only on confident classification.
    tone = emotion_detection.detect_for_tone(user_text)
    system_prompt = gemini_text.ASK_SYSTEM_PROMPT.format(
        tone=tone
    )
    draft = gemini_text.ask_text(system_prompt, user_text)
    review = hallucination_shield.review(draft)
    return hallucination_shield.append_disclaimer_if_needed(draft, review)


def _format_grievance_reply(fields: dict) -> str:
    missing = fields.get("missing_information") or []
    lines = [
        f"Department: {fields.get('ministry_or_department', 'unclear')}",
        f"Subject: {fields.get('subject', '')}",
        f"Urgency: {fields.get('urgency', '')}",
        "",
        fields.get("formal_complaint_text", ""),
    ]
    if missing:
        lines += ["", "Before this can be filed, please also tell me: " + "; ".join(missing)]
    return "\n".join(lines)


@router.post("/inbound", response_class=PlainTextResponse)
@limiter.limit("30/minute")
async def inbound_message(request: Request, _sig=Depends(verify_twilio_signature)) -> str:
    import os

    form = await request.form()
    from_number = form.get("From", "")  # e.g. "whatsapp:+919876543210"
    body_text = (form.get("Body") or "").strip()
    num_media = int(form.get("NumMedia", "0") or 0)
    media_content_type = form.get("MediaContentType0", "")

    twiml = MessagingResponse()
    user = await db.get_or_create_user(identifier=from_number, channel="whatsapp",
                                        default_language=DEFAULT_LANGUAGE)

    # "language hindi" / "language tamil" etc. - remembered per phone number
    # from then on, so a voice note is transcribed in the right language.
    if body_text.lower().startswith("language "):
        requested = body_text.lower().removeprefix("language ").strip()
        code = _LANGUAGE_NAMES.get(requested)
        if code:
            await db.set_user_language(user["id"], code)
            twiml.message(f"Got it - I'll use {requested.title()} from now on.")
        else:
            supported = ", ".join(sorted(_LANGUAGE_NAMES.keys()))
            twiml.message(f"I don't recognise that language. Supported: {supported}.")
        return str(twiml)

    if num_media > 0 and not body_text:
        if "audio" not in media_content_type:
            twiml.message("I can currently only understand text or voice notes on WhatsApp - not this file type.")
            return str(twiml)
        try:
            audio_bytes = _download_twilio_media(
                form.get("MediaUrl0", ""),
                os.getenv("TWILIO_ACCOUNT_SID", ""),
                os.getenv("TWILIO_AUTH_TOKEN", ""),
            )
            transcript = stt_bhashini.transcribe(audio_bytes, user["language"])
            if not transcript:
                twiml.message("I couldn't make out any words in that voice note. Could you try again, speaking clearly?")
                return str(twiml)
            answer = _answer_question(transcript)
            twiml.message(f'I heard: "{transcript}"\n\n{answer}')
        except (stt_bhashini.TranscriptionError, httpx.HTTPError, ValueError) as exc:
            logger.warning("whatsapp voice note failed: %s", exc)
            twiml.message(
                "Sorry, I couldn't process that voice note right now. "
                "Please try again, or type your question instead."
            )
        except QuotaExceededError:
            twiml.message("I've reached my daily limit of questions for now - please try again later.")
        return str(twiml)

    if body_text.lower().startswith("complaint:") or body_text.lower().startswith("complaint "):
        complaint_text = body_text.split(":", 1)[-1].strip() if ":" in body_text else body_text[len("complaint "):].strip()
        try:
            fields = generate_grievance_fields(complaint_text, user["language"])
        except QuotaExceededError:
            twiml.message("I've reached my daily limit of questions for now - please try again later.")
            return str(twiml)
        await db.save_grievance(user["id"], fields)
        twiml.message(_format_grievance_reply(fields))
        return str(twiml)

    if not body_text:
        twiml.message(
            "Please send your question as text, a voice note, or start a message with "
            '"complaint:" to file a formal complaint. You can also send "language hindi" '
            "(or another language name) to set your preferred language."
        )
        return str(twiml)

    try:
        answer = _answer_question(body_text)
    except QuotaExceededError:
        twiml.message("I've reached my daily limit of questions for now - please try again later.")
        return str(twiml)
    twiml.message(answer)
    return str(twiml)
