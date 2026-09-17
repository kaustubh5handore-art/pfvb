"""Security middleware — rate limiting, CORS, and input sanitisation helpers."""

import os
import re

from fastapi import HTTPException, Request
from slowapi import Limiter
from slowapi.util import get_remote_address
from twilio.request_validator import RequestValidator

# 30 requests/minute per IP — one frame every 2s is 30/min, so this only
# trips on abuse, never on legitimate navigation.
limiter = Limiter(key_func=get_remote_address, default_limits=["30/minute"])

# Strip control characters from any free-text field before logging or storing.
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")


def sanitize_text(value: str, max_length: int = 200) -> str:
    return _CONTROL_CHARS.sub("", value).strip()[:max_length]


def get_allowed_origins() -> list[str]:
    """Only the deployed frontend origin (plus localhost in development)."""
    origins = []
    frontend_url = os.getenv("FRONTEND_URL")
    if frontend_url:
        origins.append(frontend_url.rstrip("/"))
    if os.getenv("ENVIRONMENT", "development") == "development":
        origins.extend(["http://localhost:3000", "http://127.0.0.1:3000"])
    return origins


ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}


def validate_image_upload(content_type: str, size_bytes: int, max_mb: int = 8) -> None:
    if content_type not in ALLOWED_IMAGE_TYPES:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, or WEBP images are accepted.")
    if size_bytes > max_mb * 1024 * 1024:
        raise HTTPException(status_code=413, detail=f"Image too large (max {max_mb}MB).")


async def verify_twilio_signature(request: Request) -> None:
    """Raises 403 unless the request genuinely came from Twilio - stops anyone
    POSTing fake WhatsApp messages to the webhook and impersonating a user."""
    auth_token = os.getenv("TWILIO_AUTH_TOKEN", "")
    if not auth_token:
        raise HTTPException(status_code=500, detail="Twilio not configured on server.")
    signature = request.headers.get("X-Twilio-Signature", "")
    form = await request.form()
    validator = RequestValidator(auth_token)
    public_base_url = os.getenv("PUBLIC_BASE_URL", "").rstrip("/")
    url = public_base_url + str(request.url.path)
    if not validator.validate(url, dict(form), signature):
        raise HTTPException(status_code=403, detail="Invalid Twilio signature.")
