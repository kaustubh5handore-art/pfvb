"""POST /api/session/init — establish a web session credential (Phase B).

The client generates and keeps the session_id; the SERVER generates the
session_secret with the `secrets` module and returns it EXACTLY ONCE, at
establishment. Only a SHA-256 digest is stored (pfvb_users.session_secret_
hash), so a leaked session_id alone grants nothing: grievance history and
filing verify the secret on every call.

409 means "this session_id is already established". The secret is never
re-issued and never rotatable through this endpoint, so knowing a
session_id — even one that exists — yields no credential. A client that
receives 409 (e.g. a legacy pre-Phase-B session, or lost localStorage)
establishes a FRESH session id instead; see frontend/lib/voicebridgeApi.ts.
"""

import logging
import uuid

from fastapi import APIRouter, Request, HTTPException
from pydantic import BaseModel

from middleware.security import limiter
from services import db
from services.session_credentials import generate_session_secret, hash_session_secret

logger = logging.getLogger("pathfinder.session")

router = APIRouter(prefix="/api/session", tags=["session"])


class SessionInitRequest(BaseModel):
    # Pydantic validates and normalizes the UUID; malformed input → 422.
    session_id: uuid.UUID


class SessionInitResponse(BaseModel):
    # The plaintext secret, returned exactly once over HTTPS in this
    # response body. Never logged, never stored in plaintext server-side.
    session_secret: str


@router.post("/init", response_model=SessionInitResponse, status_code=201)
@limiter.limit("10/minute")
async def init_session(request: Request, body: SessionInitRequest) -> SessionInitResponse:
    secret = generate_session_secret()
    try:
        created = await db.create_web_session(str(body.session_id), hash_session_secret(secret))
    except Exception as exc:  # noqa: BLE001 — Supabase outage must not leak internals
        err_msg = getattr(exc, "message", None) or str(exc)
        err_code = getattr(exc, "code", None)
        logger.warning("session init unavailable: %s (code: %s, message: %s)", type(exc).__name__, err_code, err_msg)
        raise HTTPException(
            status_code=503, detail="Session service temporarily unavailable."
        ) from exc
    if not created:
        raise HTTPException(status_code=409, detail="Session already initialized.")
    return SessionInitResponse(session_secret=secret)
