"""Security middleware — rate limiting, CORS, and input sanitisation helpers."""

import ipaddress
import os
import re

from fastapi import HTTPException, Request
from slowapi import Limiter
from twilio.request_validator import RequestValidator


def _validated_ip(value: str) -> str | None:
    """Canonical form of value if it parses as IPv4/IPv6 (stripping optional port), else None."""
    candidate = value.strip()
    if candidate.startswith("[") and "]" in candidate:
        candidate = candidate[1:candidate.index("]")]
    elif ":" in candidate and candidate.count(":") == 1:
        candidate = candidate.split(":", 1)[0]
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


def get_rate_limit_identity(request: Request) -> str:
    """Identity used ONLY for rate-limit bucketing (slowapi key).

    SECURITY BOUNDARY: this value must never be used for authentication,
    authorization, session identity, grievance ownership, database access
    control, or user identification. It is a coarse abuse-control bucket key
    that an attacker can at worst rotate to dodge their own rate limits.

    Source order:
      1. Under Azure App Service (detected via WEBSITE_SITE_NAME env var or
         x-arr-log-id header), Azure ARR does NOT overwrite caller-supplied
         X-Real-IP, but guarantees that the connecting client IP is appended as
         the rightmost entry of X-Forwarded-For (with optional port). Thus behind
         Azure, we prioritize the rightmost valid XFF entry directly.
      2. Under Railway or standard environments, X-Real-IP is prioritized because
         Railway's edge terminates TLS and overwrites X-Real-IP.
      3. Rightmost VALID entry of X-Forwarded-For — the edge appends the real
         client as the last entry, so anything an attacker injects sits to the
         LEFT of it. The leftmost value is client-controlled: never use it.
      4. Socket peer — the address that connected to us.

    Malformed or hostile headers degrade to the next source and can never
    raise; only a validated IP (or the socket peer) is ever returned.
    """
    is_azure = bool(os.getenv("WEBSITE_SITE_NAME") or request.headers.get("x-arr-log-id"))
    if not is_azure:
        for header_value in request.headers.getlist("x-real-ip"):
            real_ip = _validated_ip(header_value)
            if real_ip:
                return real_ip

    xff_entries: list[str] = []
    for header_value in request.headers.getlist("x-forwarded-for"):
        xff_entries.extend(entry.strip() for entry in header_value.split(","))
    for entry in reversed(xff_entries):
        candidate = _validated_ip(entry)
        if candidate:
            return candidate

    if is_azure:
        for header_value in request.headers.getlist("x-real-ip"):
            real_ip = _validated_ip(header_value)
            if real_ip:
                return real_ip

    if request.client and request.client.host:
        return request.client.host
    return "unknown"


# 30 requests/minute per client identity — one frame every 2s is 30/min, so
# this only trips on abuse, never on legitimate navigation. The identity is a
# rate-limit bucket key only (see get_rate_limit_identity).
limiter = Limiter(key_func=get_rate_limit_identity, default_limits=["30/minute"])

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


# Vercel Preview deployments of THIS project get a unique subdomain per
# deployment (pfvb-<random>-sto-h.vercel.app, branch previews
# pfvb-git-<branch-slug>-sto-h.vercel.app). The exact-origin list above
# cannot cover them, so an ANCHORED regex admits only these two shapes:
# https-only, this project's scope suffix only, no wildcard, full-string
# match. Other Vercel projects, other domains, and lookalike hosts cannot
# match. allow_credentials stays False (see main.py) — this list concerns
# non-credentialed browser access only.
PREVIEW_ORIGIN_REGEX = r"^https://pfvb-(?:git-[a-z0-9-]+|[a-z0-9]+)-sto-h\.vercel\.app$"


def get_allowed_origin_regex() -> str:
    return PREVIEW_ORIGIN_REGEX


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
