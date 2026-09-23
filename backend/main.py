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

from fastapi import FastAPI  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from slowapi.errors import RateLimitExceeded  # noqa: E402
from slowapi.middleware import SlowAPIMiddleware  # noqa: E402

from middleware.security import get_allowed_origins, limiter  # noqa: E402
from routers import analytics, navigate, tts, ask, document, grievance, whatsapp, guide, identify, simplify, verify  # noqa: E402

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
        allow_credentials=True,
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

    app.include_router(navigate.router)
    app.include_router(analytics.router)
    app.include_router(tts.router)
    app.include_router(ask.router)
    app.include_router(document.router)
    app.include_router(grievance.router)
    app.include_router(whatsapp.router)
    app.include_router(guide.router)
    app.include_router(identify.router)
    app.include_router(simplify.router)
    app.include_router(verify.router)

    @app.get("/api/health")
    async def health() -> dict:
        return {"status": "ok", "service": "pfvb"}

    return app


app = create_app()
