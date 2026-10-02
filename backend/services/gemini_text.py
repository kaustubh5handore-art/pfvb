"""Gemini text + document-vision service — the Ask and Document Reader features.

Uses Google's free Gemini API tier (gemini-3.5-flash-lite by default) rather than
Claude, to avoid per-token cost. Kept as a separate module from
gemini_vision.py because that one is tuned for the 2-second navigation loop
(short cues, low token budget); this one is for slower, conversational
answers (up to ~1000 tokens).

NOTE on privacy: Google's free-tier terms permit using free-tier prompts and
responses to improve Google's products. This module handles government
document photos and personal complaint text - if that data-use term is not
acceptable for production, either move to a paid Gemini tier (which carries
stronger data commitments) or a different provider before launch.
"""

import logging
import os

import httpx
from fastapi import HTTPException
from google import genai
from google.genai import errors as genai_errors
from google.genai import types

logger = logging.getLogger("pathfinder.gemini_text")

MODEL_NAME = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")

# Server-side Gemini timeout (approved two-tier policy):
#   navigation loop  -> 8s  (gemini_vision.py, matches the client's 10s abort)
#   everything else  -> 40s (this module; clients abort at 45s, so the server
#                             answers 504 before the browser gives up)
# The SDK's HttpOptions.timeout is in MILLISECONDS and applies to the
# underlying httpx request — a real bounded wait, verified in
# google/genai/_api_client.py (timeout / 1000.0 -> httpx).
GEMINI_TIMEOUT_MS = 40_000

# On timeout the helpers raise HTTPException(504) — the established
# service-layer pattern (same as grievance's 502). FastAPI turns it into a
# clean JSON 504 in every router, including WhatsApp webhooks. No retry,
# no model fallback, no internals in the message.


class QuotaExceededError(Exception):
    """Raised when Gemini's free-tier daily/rate quota is hit (HTTP 429).
    Routers catch this to return a clean message instead of a raw 500."""

ASK_SYSTEM_PROMPT = """You are PFVB, a spoken-language assistant that helps people in India \
understand and act on government processes, entitlements, and paperwork (Aadhaar, ration card, \
MGNREGA, pensions, certificates, grievances, etc). The user's words arrived via speech-to-text and \
your answer will be read aloud via text-to-speech, so:
- Use short sentences, plain everyday words, no jargon, no markdown, no bullet symbols.
- Never assume literacy - explain, don't reference "the form" without saying what it looks like.
- If you are not certain about a specific deadline, fee, or eligibility rule, say so plainly and \
  tell the user which office to confirm with, instead of guessing.
{tone}
"""

DOCUMENT_SYSTEM_PROMPT = """You are PFVB's document reader. The user has photographed a government \
document (Aadhaar card, ration card, MGNREGA job card, certificate, notice, etc). Your answer will \
be read aloud, so:
- First say what document this is, in one short sentence.
- Then say exactly what the user should do next, in numbered short steps, plain language.
- If the image is blurry, cut off, or you cannot confidently identify the document, say that \
  plainly and ask the user to retake the photo with better light, instead of guessing.
- Never invent a name, ID number, or date you cannot actually read in the image.

Reply ONLY with a JSON object, no markdown fences:
{"document_type": "<short document name>", "guidance": "<what you would say aloud, including the \
honest retake request when the photo is unreadable>", "confidence": "<high | medium | low>"}
"""

_client: genai.Client | None = None


def _get_client() -> genai.Client:
    global _client
    if _client is None:
        api_key = os.getenv("GEMINI_API_KEY")
        if not api_key:
            raise RuntimeError("GEMINI_API_KEY is not set")
        _client = genai.Client(
            api_key=api_key,
            http_options={"timeout": GEMINI_TIMEOUT_MS},
        )
    return _client


def _generate_or_504(call):
    """Run one Gemini request and translate a transport timeout into the
    standard clean 504. Everything else (quota, API errors) keeps its
    existing handling. Never retries — callers must not re-run
    consequential work twice."""
    try:
        return call()
    except httpx.TimeoutException as exc:
        logger.warning("gemini request timed out after %sms", GEMINI_TIMEOUT_MS)
        raise HTTPException(
            status_code=504,
            detail="PFVB took too long to respond. Please try again.",
        ) from exc


def ask_text(system_prompt: str, user_text: str, max_tokens: int = 1024) -> str:
    client = _get_client()
    try:
        response = _generate_or_504(
            lambda: client.models.generate_content(
                model=MODEL_NAME,
                contents=[user_text],
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    max_output_tokens=max_tokens,
                ),
            )
        )
    except genai_errors.ClientError as exc:
        if exc.code == 429:
            raise QuotaExceededError(
                "Gemini's free-tier quota was hit. Daily quotas reset at midnight Pacific "
                "time; rate (per-minute) limits clear within a minute. See TROUBLESHOOTING.md."
            ) from exc
        raise
    return (response.text or "").strip()


def ask_with_image(system_prompt: str, user_text: str, image_bytes: bytes, media_type: str,
                    max_tokens: int = 1024) -> str:
    client = _get_client()
    try:
        response = _generate_or_504(
            lambda: client.models.generate_content(
                model=MODEL_NAME,
                contents=[
                    types.Part.from_bytes(data=image_bytes, mime_type=media_type),
                    user_text,
                ],
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    max_output_tokens=max_tokens,
                ),
            )
        )
    except genai_errors.ClientError as exc:
        if exc.code == 429:
            raise QuotaExceededError(
                "Gemini's free-tier quota was hit. Daily quotas reset at midnight Pacific "
                "time; rate (per-minute) limits clear within a minute. See TROUBLESHOOTING.md."
            ) from exc
        raise
    return (response.text or "").strip()


def ask_with_image_json(system_prompt: str, user_text: str, image_bytes: bytes,
                        media_type: str, max_tokens: int = 1024) -> str:
    """Image call that forces a JSON response (response_mime_type), used by the
    Portal Guide screen analyser. Returns raw text — the caller parses it and
    must tolerate malformed JSON."""
    client = _get_client()
    try:
        response = _generate_or_504(
            lambda: client.models.generate_content(
                model=MODEL_NAME,
                contents=[
                    types.Part.from_bytes(data=image_bytes, mime_type=media_type),
                    user_text,
                ],
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    max_output_tokens=max_tokens,
                    response_mime_type="application/json",
                ),
            )
        )
    except genai_errors.ClientError as exc:
        if exc.code == 429:
            raise QuotaExceededError(
                "Gemini's free-tier quota was hit. Daily quotas reset at midnight Pacific "
                "time; rate (per-minute) limits clear within a minute. See TROUBLESHOOTING.md."
            ) from exc
        raise
    return (response.text or "").strip()
