"""Security control tests: security headers + request-body size cap.

These verify the app-wide middleware added in main.py — the controls that
must hold regardless of which endpoint is called.
"""

import base64

from fastapi.testclient import TestClient

from main import app

client = TestClient(app)


def test_security_headers_present_on_every_response():
    resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.headers["X-Content-Type-Options"] == "nosniff"
    assert resp.headers["X-Frame-Options"] == "DENY"
    assert resp.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert "max-age" in resp.headers["Strict-Transport-Security"]
    assert resp.headers["Content-Security-Policy"].startswith("default-src 'none'")


def test_oversized_body_rejected_before_processing():
    # Declare (and send) a body larger than the 10 MB cap — must be refused
    # with 413 regardless of the endpoint's own validation.
    big = base64.b64encode(b"x" * (11 * 1024 * 1024)).decode()
    resp = client.post(
        "/api/navigate/analyze",
        json={"image_base64": big, "language": "hindi"},
    )
    assert resp.status_code == 413


def test_normal_sized_body_still_processes():
    # A small invalid frame still reaches the endpoint's own validation
    # (400 from magic-byte checks) — proving the cap does not block
    # legitimate traffic.
    small = base64.b64encode(b"tiny-not-a-jpeg").decode()
    resp = client.post(
        "/api/navigate/analyze",
        json={"image_base64": small, "language": "hindi"},
    )
    assert resp.status_code in (400, 422)
