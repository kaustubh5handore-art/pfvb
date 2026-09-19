"""PFVB's own trained emotion classifier - no external API call happens here."""
import logging
from pathlib import Path
import joblib

logger = logging.getLogger("pathfinder.emotion_classifier_local")
_MODEL_PATH = Path(__file__).resolve().parent / "emotion_classifier.joblib"
_pipeline = None

def _get_pipeline():
    global _pipeline
    if _pipeline is None:
        if not _MODEL_PATH.exists():
            raise RuntimeError(f"Trained model not found at {_MODEL_PATH}. Run train_emotion_classifier.py first.")
        _pipeline = joblib.load(_MODEL_PATH)
    return _pipeline

def detect(user_text: str) -> str:
    pipeline = _get_pipeline()
    return str(pipeline.predict([user_text])[0])

def detect_with_confidence(user_text: str) -> dict:
    pipeline = _get_pipeline()
    label = str(pipeline.predict([user_text])[0])
    proba = pipeline.predict_proba([user_text])[0]
    scores = {str(cls): round(float(p), 3) for cls, p in zip(pipeline.classes_, proba)}
    return {"label": label, "scores": scores}
