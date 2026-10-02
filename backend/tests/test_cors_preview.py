"""CORS preview-origin tests (V3 — Vercel Preview support, Option B).

The exact-origin allowlist (FRONTEND_URL) keeps production working; an
ANCHORED allow_origin_regex admits only THIS project's Vercel Preview
shapes. Every test drives a real CORS preflight through the app's
middleware stack via TestClient.

Contract under test:
  allowed  → 200 + access-control-allow-origin echoing the origin
  blocked  → NO access-control-allow-origin header (middleware answers 400)
  credentials stay disabled → no access-control-allow-credentials header
"""

import os
from unittest.mock import patch

from fastapi.testclient import TestClient  # noqa: E402

# Import main FIRST under the ambient environment: this module is the first
# (alphabetically) to import main in the full suite, and the module-level
# `app = create_app()` singleton must be created exactly as every other test
# module has always seen it (ENVIRONMENT unset → development → localhost
# origins allowed, which test_phase_a asserts).
from main import app, create_app  # noqa: E402, F401

ACAO = "access-control-allow-origin"

# Dedicated CORS client built inside a SCOPED environment patch: the
# production-shaped origins apply only to THIS app instance, never to the
# shared singleton other test modules assert against.
with patch.dict(
    os.environ,
    {
        "FRONTEND_URL": "https://pfvb.vercel.app",
        "ENVIRONMENT": "production",
    },
):
    client = TestClient(create_app())


def preflight(origin: str):
    return client.options(
        "/api/ask",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )


def test_production_origin_allowed_with_fronted_url():
    resp = preflight("https://pfvb.vercel.app")
    assert resp.status_code == 200
    assert resp.headers[ACAO] == "https://pfvb.vercel.app"


def test_random_preview_origin_allowed():
    resp = preflight("https://pfvb-qjxebuswv-sto-h.vercel.app")
    assert resp.status_code == 200
    assert resp.headers[ACAO] == "https://pfvb-qjxebuswv-sto-h.vercel.app"


def test_git_branch_preview_origin_allowed():
    resp = preflight("https://pfvb-git-feature-v3-phase-a-sto-h.vercel.app")
    assert resp.status_code == 200
    assert resp.headers[ACAO] == "https://pfvb-git-feature-v3-phase-a-sto-h.vercel.app"


def test_lookalike_host_rejected():
    resp = preflight("https://pfvb.evil-sto-h.vercel.app.example.com")
    assert ACAO not in resp.headers


def test_http_scheme_rejected():
    resp = preflight("http://pfvb-abc-sto-h.vercel.app")
    assert ACAO not in resp.headers


def test_other_project_rejected():
    resp = preflight("https://other-project-sto-h.vercel.app")
    assert ACAO not in resp.headers


def test_wildcard_subdomain_shape_rejected():
    # The regex admits exactly pfvb-<token>-sto-h — a nested/injected shape
    # must not pass.
    resp = preflight("https://pfvb-abc.def-sto-h.vercel.app")
    assert ACAO not in resp.headers


def test_allow_credentials_remains_disabled():
    # Observable contract: CORSMiddleware emits access-control-allow-credentials
    # only when allow_credentials=True — its absence on an ALLOWED preflight.
    resp = preflight("https://pfvb.vercel.app")
    assert "access-control-allow-credentials" not in resp.headers
    # And the configured middleware flag itself, read from the app instance:
    cors = [
        m
        for m in app.user_middleware
        if getattr(m.cls, "__name__", "") == "CORSMiddleware"
    ]
    assert cors, "CORSMiddleware must be installed"
    assert cors[0].kwargs.get("allow_credentials") is False
