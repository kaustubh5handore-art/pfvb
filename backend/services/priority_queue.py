"""Danger level detection — classifies spoken cues so the frontend can prioritise speech."""

import re

# Ordered from most to least severe; first match wins.
CRITICAL_PREFIXES = ("RUKO!",)
WARNING_PREFIXES = ("SAVDHAN!",)

# Keyword fallback in case the model omits the prefix.
CRITICAL_KEYWORDS = (
    "ruko", "khadda", "manhole", "gaadi aa rahi", "seedi hai neeche",
    "खड़क", "गाड़ी", "सीढ़ी नीचे",
)
WARNING_KEYWORDS = (
    "savdhan", "saavdhan", "aadmi aa raha", "cycle", "bike aa rahi",
    "सावधान",
)
CLEAR_KEYWORDS = ("raasta saaf", "रास्ता साफ", "saaf hai", "clear")


def detect_danger_level(description: str) -> str:
    """Return one of: critical | warning | normal | clear."""
    text = (description or "").strip()
    upper = text.upper()

    if any(upper.startswith(p) for p in CRITICAL_PREFIXES):
        return "critical"
    if any(upper.startswith(p) for p in WARNING_PREFIXES):
        return "warning"

    lowered = text.lower()
    if any(k in lowered for k in CRITICAL_KEYWORDS):
        return "critical"
    if any(k in lowered for k in WARNING_KEYWORDS):
        return "warning"
    if any(k in lowered for k in CLEAR_KEYWORDS):
        return "clear"

    return "normal"


# Speech priority ranking — lower number speaks first / interrupts more.
PRIORITY_RANK = {"critical": 0, "warning": 1, "normal": 2, "clear": 3}


def priority_rank(danger_level: str) -> int:
    return PRIORITY_RANK.get(danger_level, PRIORITY_RANK["normal"])


def should_interrupt(current_level: str, incoming_level: str) -> bool:
    """True when an incoming alert must cancel the speech currently playing."""
    return priority_rank(incoming_level) < priority_rank(current_level)


_VALID_LEVELS = {"critical", "warning", "normal", "clear"}
_LEVEL_RE = re.compile(r"^[a-z]+$")


def sanitize_danger_level(level: str | None) -> str:
    """Coerce an untrusted danger level string to a safe known value."""
    if level and _LEVEL_RE.match(level) and level in _VALID_LEVELS:
        return level
    return "normal"
