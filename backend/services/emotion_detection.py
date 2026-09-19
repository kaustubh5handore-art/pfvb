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

def tone_instruction(emotion: str) -> str:
    if emotion == "frustrated":
        return "The user sounds frustrated. Be calm, validate the frustration briefly, then give clear next steps without extra words."
    if emotion == "anxious":
        return "The user sounds anxious. Be warm and reassuring, break the answer into small simple steps, and avoid alarming language."
    return "Use a warm, plain, respectful tone."
