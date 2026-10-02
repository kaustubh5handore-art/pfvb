"""Emotion Detection - tags distress so replies adjust tone.
Runs on PFVB's own trained classifier (scikit-learn, TF-IDF + Logistic
Regression, trained on 179 hand-labeled examples) - NOT an external API call.
"""
import logging
from services import emotion_classifier_local

logger = logging.getLogger("pathfinder.emotion_detection")

def detect(user_text: str) -> str:
    try:
        label = emotion_classifier_local.detect(user_text)
    except Exception as exc:
        logger.warning("local emotion classifier failed: %s", exc)
        return "neutral"
    if label not in ("neutral", "frustrated", "anxious"):
        return "neutral"
    return label

# P1: tone personalization only when the classifier is CONFIDENT.
# Low confidence → neutral/helpful tone. The label itself is never exposed
# to the user and never stored anywhere.
TONE_CONFIDENCE_THRESHOLD = 0.6


def detect_for_tone(user_text: str) -> str:
    """One call for callers: classify with confidence, return the SAFE tone
    instruction. High-confidence frustrated/anxious → personalized tone;
    low confidence or unexpected label → neutral tone."""
    try:
        result = emotion_classifier_local.detect_with_confidence(user_text)
    except Exception as exc:  # noqa: BLE001 — classifier failure must not break answers
        logger.warning("emotion classifier failed: %s", exc)
        return tone_instruction("neutral")
    label = str(result.get("label", "neutral"))
    scores = result.get("scores", {}) or {}
    top = float(scores.get(label, 0.0))
    if label not in ("neutral", "frustrated", "anxious") or top < TONE_CONFIDENCE_THRESHOLD:
        return tone_instruction("neutral")
    return tone_instruction(label)


def tone_instruction(emotion: str) -> str:
    if emotion == "frustrated":
        return "The user sounds frustrated. Be calm, validate the frustration briefly, then give clear next steps without extra words."
    if emotion == "anxious":
        return "The user sounds anxious. Be warm and reassuring, break the answer into small simple steps, and avoid alarming language."
    return "Use a warm, plain, respectful tone."
