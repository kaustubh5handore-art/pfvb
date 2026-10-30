"""PathFinder FastAPI entry point."""

import logging
from pathlib import Path

from dotenv import load_dotenv

# Load .env so local `uvicorn main:app` picks up GEMINI_API_KEY etc.
# (Railway/Vercel inject env vars directly; this only affects local runs.)
# Checked in both locations because it's an easy mistake to create the file
# in backend/ instead of the project root (or vice versa) - whichever one
# actually has it wins, so setup doesn't silently fail with no explanation.
_backend_dir = Path(__file__).resolve().parent
for _env_path in (_backend_dir.parent / ".env", _backend_dir / ".env"):
    if _env_path.exists():
        load_dotenv(_env_path)
        break
else:
    logging.warning(
        "No .env file found at %s or %s - GEMINI_API_KEY and other settings "
        "must be set another way, or the app will fail at startup.",
        _backend_dir.parent / ".env", _backend_dir / ".env",
    )

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from slowapi.errors import RateLimitExceeded  # noqa: E402
from slowapi.middleware import SlowAPIMiddleware  # noqa: E402
from starlette.responses import JSONResponse  # noqa: E402

from middleware.security import get_allowed_origin_regex, get_allowed_origins, limiter  # noqa: E402
from routers import analytics, navigate, tts, ask, document, grievance, whatsapp, guide, identify, simplify, verify, session  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s: %(message)s",
)
logger = logging.getLogger("pathfinder")


def create_app() -> FastAPI:
    app = FastAPI(
        title="PFVB API",
        description="PathFinder navigation + VoiceBridge government-services assistant for India",
        version="1.0.0",
    )

    app.state.limiter = limiter
    app.add_middleware(SlowAPIMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=get_allowed_origins(),
        allow_origin_regex=get_allowed_origin_regex(),
        # No credentials=True: the app uses no cookies and no browser-held
        # bearer tokens, so credentialed cross-origin requests are never
        # legitimate. Keeping the exact-origin allow-list (never "*").
        allow_credentials=False,
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type", "Authorization"],
    )

    @app.exception_handler(RateLimitExceeded)
    async def rate_limit_handler(request, exc):  # noqa: ANN001
        from fastapi.responses import JSONResponse

        return JSONResponse(
            status_code=429,
            content={"detail": "Rate limit exceeded. Slow down."},
            headers={"Retry-After": "60"},
        )

    # --- Security headers on every response (defence-in-depth; the frontend
    # sets its own via next.config.js — this covers the API surface). ---
    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
        response.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
        return response

    # --- Global request-body cap. Endpoint validators (image sizes, text
    # lengths) run AFTER the body is read; without this cap a multi-GB body
    # would be read into memory first. 10 MB comfortably exceeds the largest
    # legitimate payload (8 MB document upload) while starving abuse. ---
    MAX_BODY_BYTES = 10 * 1024 * 1024

    @app.middleware("http")
    async def limit_body_size(request: Request, call_next):
        content_length = request.headers.get("content-length")
        if content_length and content_length.isdigit():
            if int(content_length) > MAX_BODY_BYTES:
                return JSONResponse(
                    status_code=413,
                    content={"detail": "Request body too large."},
                )
        return await call_next(request)

    app.include_router(navigate.router)
    app.include_router(analytics.router)
    app.include_router(tts.router)
    app.include_router(ask.router)
    app.include_router(document.router)
    app.include_router(grievance.router)
    app.include_router(session.router)
    app.include_router(whatsapp.router)
    app.include_router(guide.router)
    app.include_router(identify.router)
    app.include_router(simplify.router)
    app.include_router(verify.router)

    @app.get("/")
    @app.get("/health")
    @app.get("/api/health")
    async def health() -> dict:
        return {"status": "ok", "service": "pfvb"}

    return app


app = create_app()
