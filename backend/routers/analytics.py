"""GET /api/analytics/stats — aggregated impact numbers for the /impact dashboard."""

import logging

from fastapi import APIRouter

from services.db import get_stats

logger = logging.getLogger("pathfinder.analytics")

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get("/stats")
async def stats() -> dict:
    """Return total sessions, event counts by danger level and language, avg latency."""
    try:
        data = await get_stats()
    except Exception as exc:  # noqa: BLE001 — dashboard must render even without Supabase
        logger.error("stats unavailable: %s", exc)
        data = {
            "available": False,
            "total_sessions": 0,
            "total_events": 0,
            "by_danger_level": {},
            "by_language": {},
            "avg_response_ms": 0,
        }
    return data
