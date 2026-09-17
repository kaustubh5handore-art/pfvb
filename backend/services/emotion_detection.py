"""Emotion Detection — tags distress so replies adjust tone.

Purely a tone-steering signal (calmer, more step-by-step, less jargon) for
people who are frustrated or scared about a government process. This is
NOT a mental-health screening tool and must never be presented as one.
"""

import logging

from services.gemini_text import ask_text

logger = logging.getLogger("pathfinder.emotion_detection")

_EMOTION_PROMPT = """Classify the emotional tone of this message from someone contacting a \
government-services helper. Respond with exactly one word: neutral, frustrated, or anxious. \
Do not explain."""


def detect(user_text: str) -> str:
    try:
        label = ask_text(_EMOTION_PROMPT, user_text, max_tokens=5).strip().lower()
    except Exception as exc:  # noqa: BLE001 — tone detection failing must not block the answer
        logger.warning("emotion detection call failed: %s", exc)
        return "neutral"
    if label not in ("neutral", "frustrated", "anxious"):
        return "neutral"
    return label


def tone_instruction(emotion: str) -> str:
    if emotion == "frustrated":
        return ("The user sounds frustrated. Be calm, validate the frustration briefly, "
                "then give clear next steps without extra words.")
    if emotion == "anxious":
        return ("The user sounds anxious. Be warm and reassuring, break the answer into "
                "small simple steps, and avoid alarming language.")
    return "Use a warm, plain, respectful tone."
