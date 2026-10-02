"""P1 — emotion confidence guard tests.

The classifier already exposes detect_with_confidence() (class
probabilities). Contract under test: tone personalization happens ONLY on
confident classification; low confidence → neutral tone; the label is
never exposed and nothing is stored.
"""

from services import emotion_detection
from services.emotion_classifier_local import detect_with_confidence


def test_high_confidence_anxious_gets_anxious_tone(monkeypatch):
    monkeypatch.setattr(
        emotion_detection.emotion_classifier_local,
        "detect_with_confidence",
        lambda text: {"label": "anxious", "scores": {"anxious": 0.88, "neutral": 0.10, "frustrated": 0.02}},
    )
    tone = emotion_detection.detect_for_tone("mera document kho gaya hai sab kuch")
    assert "anxious" in tone


def test_high_confidence_frustrated_gets_frustrated_tone(monkeypatch):
    monkeypatch.setattr(
        emotion_detection.emotion_classifier_local,
        "detect_with_confidence",
        lambda text: {"label": "frustrated", "scores": {"frustrated": 0.85, "neutral": 0.15}},
    )
    tone = emotion_detection.detect_for_tone("baar baar reject ho raha hai")
    assert "frustrated" in tone


def test_low_confidence_falls_back_to_neutral_tone(monkeypatch):
    monkeypatch.setattr(
        emotion_detection.emotion_classifier_local,
        "detect_with_confidence",
        lambda text: {"label": "anxious", "scores": {"anxious": 0.41, "neutral": 0.38, "frustrated": 0.21}},
    )
    tone = emotion_detection.detect_for_tone("kuch samajh nahi aa raha")
    # Neutral tone: warm/plain — NOT the anxious personalized instruction.
    assert tone == emotion_detection.tone_instruction("neutral")
    assert "anxious" not in tone


def test_unexpected_label_falls_back_to_neutral_tone(monkeypatch):
    monkeypatch.setattr(
        emotion_detection.emotion_classifier_local,
        "detect_with_confidence",
        lambda text: {"label": "angry", "scores": {"angry": 0.99}},
    )
    tone = emotion_detection.detect_for_tone("gussa aa raha hai")
    assert tone == emotion_detection.tone_instruction("neutral")


def test_classifier_failure_falls_back_to_neutral_tone(monkeypatch):
    def boom(text):
        raise RuntimeError("model missing")

    monkeypatch.setattr(emotion_detection.emotion_classifier_local, "detect_with_confidence", boom)
    tone = emotion_detection.detect_for_tone("kuch bhi")
    assert tone == emotion_detection.tone_instruction("neutral")


def test_nothing_is_stored_or_returned_beyond_the_tone(monkeypatch):
    """Contract: the caller receives ONLY the tone instruction — the raw
    label/probabilities never leave the emotion module."""
    monkeypatch.setattr(
        emotion_detection.emotion_classifier_local,
        "detect_with_confidence",
        lambda text: {"label": "anxious", "scores": {"anxious": 0.9}},
    )
    result = emotion_detection.detect_for_tone("kuch bhi")
    assert isinstance(result, str)
    assert result == emotion_detection.tone_instruction("anxious")
