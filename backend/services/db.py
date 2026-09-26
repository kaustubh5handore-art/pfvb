"""Supabase logging — session + navigation event persistence (all parameterised via PostgREST)."""

import logging
import os
import uuid

logger = logging.getLogger("pathfinder.db")

_client = None


def _get_client():
    global _client
    if _client is None:
        url = os.getenv("SUPABASE_URL")
        # Service-role key takes precedence: it is the trusted-server key that
        # bypasses RLS, which the backend needs because pfvb_users and
        # pfvb_grievances are deny-by-default (RLS enabled, no anon policies).
        # Falls back to the anon key for local/dev setups where RLS-permissive
        # policies handle access. The VALUE is never logged — only which
        # privilege level is in use.
        key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SUPABASE_ANON_KEY")
        privilege = (
            "service_role" if os.getenv("SUPABASE_SERVICE_ROLE_KEY") else "anon"
        )
        if not url or not key or "your-project" in url:
            raise RuntimeError("Supabase is not configured")
        from supabase import create_client

        logger.info("Supabase client initialised with %s privileges", privilege)
        _client = create_client(url, key)
    return _client


async def log_session(language: str) -> str:
    """Insert a session row and return its UUID."""
    session_id = str(uuid.uuid4())
    client = _get_client()
    # PostgREST parameterises everything — no SQL string building anywhere.
    client.table("sessions").insert({"id": session_id, "language": language}).execute()
    return session_id


async def ensure_session(session_id: str, language: str = "hindi") -> None:
    """Idempotently ensure a session row exists before logging events against
    it. Safe to call on every request.

    Needed because the frontend generates its own session_id client-side and
    navigation_events has an FK to sessions - without this, every event
    insert for a client-generated id died on the FK (23503).

    Check-then-insert rather than an upsert on purpose: PostgREST upsert is
    INSERT .. ON CONFLICT DO UPDATE, and with the current Supabase RLS
    policies (anon may INSERT but not UPDATE sessions) the UPDATE branch of
    an upsert against an existing row dies with 42501. The tiny race window
    (two first-frames for the same new session at once) is acceptable here -
    the loser just fails this frame's analytics log and the next frame
    retries; navigation itself is never affected.
    """
    client = _get_client()
    existing = client.table("sessions").select("id").eq("id", session_id).limit(1).execute()
    if existing.data:
        return
    client.table("sessions").insert({"id": session_id, "language": language}).execute()


async def log_navigation_event(
    session_id: str, danger_level: str, language: str, response_ms: int
) -> None:
    client = _get_client()
    client.table("navigation_events").insert(
        {
            "session_id": session_id,
            "danger_level": danger_level,
            "language": language,
            "response_ms": response_ms,
        }
    ).execute()


async def get_stats() -> dict:
    client = _get_client()

    sessions = client.table("sessions").select("id", count="exact").limit(1).execute()
    events = client.table("navigation_events").select(
        "danger_level,language,response_ms", count="exact"
    ).execute()

    total_sessions = sessions.count or 0
    total_events = events.count or 0

    by_danger: dict[str, int] = {}
    by_language: dict[str, int] = {}
    latency_sum = 0
    latency_count = 0
    for row in events.data or []:
        by_danger[row.get("danger_level", "normal")] = (
            by_danger.get(row.get("danger_level", "normal"), 0) + 1
        )
        by_language[row.get("language", "hindi")] = (
            by_language.get(row.get("language", "hindi"), 0) + 1
        )
        if row.get("response_ms") is not None:
            latency_sum += row["response_ms"]
            latency_count += 1

    return {
        "available": True,
        "total_sessions": total_sessions,
        "total_events": total_events,
        "by_danger_level": by_danger,
        "by_language": by_language,
        "avg_response_ms": round(latency_sum / latency_count) if latency_count else 0,
    }


# ---------- VoiceBridge: users + grievances ----------
#
# Deliberately minimal: the only thing persisted about a user is a language
# preference (identified by WhatsApp phone number, or a random id the web
# app stores in the browser), plus filed grievances. Document photos and
# ask/answer Q&A history stay ephemeral (request/response only) - those are
# the more sensitive data categories and don't have a retention policy
# attached yet, so leaving them out is the safer default.


async def get_or_create_user(identifier: str, channel: str, default_language: str = "hi") -> dict:
    client = _get_client()
    existing = client.table("pfvb_users").select("*").eq("identifier", identifier).limit(1).execute()
    if existing.data:
        return existing.data[0]
    inserted = client.table("pfvb_users").insert(
        {"identifier": identifier, "channel": channel, "language": default_language}
    ).execute()
    return inserted.data[0]


async def set_user_language(user_id: str, language: str) -> None:
    client = _get_client()
    client.table("pfvb_users").update({"language": language}).eq("id", user_id).execute()


async def create_web_session(identifier: str, secret_hash: str, default_language: str = "hi") -> bool:
    """Create the pfvb_users row for a FRESH web session together with its
    session-secret digest (Phase B). Returns False when a row for this
    identifier already exists — secrets are never issued or re-issued for
    an existing session, so the caller answers 409.

    Check-then-insert per the ensure_session pattern; the tiny first-call
    race window just makes the loser's init answer 409.
    """
    client = _get_client()
    existing = client.table("pfvb_users").select("id").eq("identifier", identifier).limit(1).execute()
    if existing.data:
        return False
    client.table("pfvb_users").insert(
        {
            "identifier": identifier,
            "channel": "web",
            "language": default_language,
            "session_secret_hash": secret_hash,
        }
    ).execute()
    return True


async def get_user_credential(identifier: str) -> dict | None:
    """Fetch the credential row for a web session: its user id and the
    stored secret digest (None for WhatsApp rows and legacy web rows
    created before Phase B — neither can pass secret verification)."""
    client = _get_client()
    rows = (
        client.table("pfvb_users")
        .select("id,session_secret_hash")
        .eq("identifier", identifier)
        .limit(1)
        .execute()
    )
    return rows.data[0] if rows.data else None


async def get_grievances_for_user(user_id: str) -> list[dict]:
    """Grievances belonging to an ALREADY-VERIFIED user row. Callers must
    have verified the session secret first (see session_credentials)."""
    client = _get_client()
    records = (
        client.table("pfvb_grievances")
        .select("*")
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .execute()
    )
    return records.data or []


async def save_grievance(user_id: str, fields: dict) -> dict:
    client = _get_client()
    inserted = client.table("pfvb_grievances").insert(
        {
            "user_id": user_id,
            "ministry_or_department": fields.get("ministry_or_department", "unclear - ask user"),
            "urgency": fields.get("urgency", "low"),
            "subject": fields.get("subject", ""),
            "formal_complaint_text": fields.get("formal_complaint_text", ""),
            "missing_information": fields.get("missing_information", []),
        }
    ).execute()
    return inserted.data[0]
