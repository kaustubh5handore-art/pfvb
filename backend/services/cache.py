"""Response cache — Redis when available, in-memory dict fallback for local dev."""

import hashlib
import json
import logging
import os
import time
from typing import Any

logger = logging.getLogger("pathfinder.cache")

TTL_SECONDS = 20  # a 2-second cadence makes older scenes irrelevant fast

_memory_cache: dict[str, tuple[float, str]] = {}
_redis = None
_redis_failed = False


def _cache_key(image_base64: str, language: str) -> str:
    digest = hashlib.sha256(image_base64.encode("ascii", errors="ignore")).hexdigest()
    return f"pathfinder:{language}:{digest}"


async def _get_redis():
    global _redis, _redis_failed
    if _redis_failed:
        return None
    if _redis is None:
        url = os.getenv("REDIS_URL")
        if not url:
            _redis_failed = True
            return None
        try:
            import redis.asyncio as aioredis

            _redis = aioredis.from_url(url, socket_connect_timeout=2, socket_timeout=2)
            await _redis.ping()
            logger.info("redis cache connected")
        except Exception as exc:  # noqa: BLE001 — cache must never break navigation
            logger.warning("redis unavailable, using in-memory cache: %s", exc)
            _redis = None
            _redis_failed = True
    return _redis


async def get_cached(image_base64: str, language: str) -> dict[str, Any] | None:
    key = _cache_key(image_base64, language)
    client = await _get_redis()
    if client is not None:
        try:
            raw = await client.get(key)
            if raw:
                return json.loads(raw)
        except Exception as exc:  # noqa: BLE001
            logger.warning("redis get failed: %s", exc)
    entry = _memory_cache.get(key)
    if entry and time.monotonic() - entry[0] < TTL_SECONDS:
        return json.loads(entry[1])
    if entry:
        _memory_cache.pop(key, None)
    return None


async def set_cached(image_base64: str, language: str, payload: dict[str, Any]) -> None:
    key = _cache_key(image_base64, language)
    raw = json.dumps(payload)
    client = await _get_redis()
    if client is not None:
        try:
            await client.set(key, raw, ex=TTL_SECONDS)
            return
        except Exception as exc:  # noqa: BLE001
            logger.warning("redis set failed: %s", exc)
    # Bound the in-memory fallback so it cannot grow unbounded.
    if len(_memory_cache) > 500:
        oldest = sorted(_memory_cache.items(), key=lambda kv: kv[1][0])[:100]
        for k, _ in oldest:
            _memory_cache.pop(k, None)
    _memory_cache[key] = (time.monotonic(), raw)
