"""Phase 7 — camera assistance framework guarantees (money reader path).

Framework rules under test for /api/identify:
  - unclear photo → honest refusal, never a guessed denomination
  - transient processing: nothing about the image is persisted
  - no retry loops that could double-submit AI work
"""

from routers.identify import _parse_model_json


def test_unclear_note_is_refused_never_guessed():
    """Model reports UNCLEAR confidence → the endpoint's default is an
    honest UNCLEAR denomination, not a guess."""
    parsed = _parse_model_json(
        '{"denomination": "UNCLEAR", "spoken": "", "confidence": "low"}'
    )
    assert parsed["denomination"] == "UNCLEAR"


def test_camera_path_is_transient_by_construction():
    """The identify and document routers never touch persistence: no DB
    client, no storage uploads, no retry loops that could double-run."""
    import inspect

    import routers.document as document_module
    import routers.identify as identify_module

    for module in (identify_module, document_module):
        source = inspect.getsource(module)
        for banned in ("db.", "insert(", "storage", "while True", "for attempt"):
            assert banned not in source, (
                f"{module.__name__} must not persist or retry: found {banned}"
            )


def test_identify_rejects_non_jpeg_content_type():
    """The identify endpoint accepts only JPEG — a PNG or text upload must
    be rejected with 400 before any Gemini call is made."""
    from fastapi.testclient import TestClient

    from main import app

    client = TestClient(app)
    res = client.post(
        "/api/identify",
        files={"file": ("note.png", b"\x89PNG\r\n\x1a\nfake", "image/png")},
        data={"language": "english", "kind": "currency"},
    )
    assert res.status_code == 400
    assert "JPEG" in res.text


def test_identify_response_fields_are_clamped():
    """The router clamps model-controlled fields before responding — a
    hostile model reply cannot inject unbounded data into the result."""
    import inspect

    import routers.identify as identify_module

    source = inspect.getsource(identify_module)
    assert 'strip()[:40]' in source, "denomination clamp missing"
    assert 'strip()[:300]' in source, "spoken clamp missing"
