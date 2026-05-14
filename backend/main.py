"""
Cognix Backend — Application Entry Point
─────────────────────────────────────────
FastAPI app with:
  • SQLite database initialization
  • Dynamic model cache auto-refresh on startup
  • CORS configured for the Vite dev server
"""

import logging
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlmodel import SQLModel, Session as DBSession, create_engine

# ─── Path Setup ──────────────────────────────────────────────────────────────────
# Ensure the backend root is on sys.path so that `database.*` and `services.*`
# imports resolve correctly regardless of the working directory.

BACKEND_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BACKEND_DIR))

load_dotenv(BACKEND_DIR / ".env")

# ─── Logging ─────────────────────────────────────────────────────────────────────

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(name)-20s | %(levelname)-7s | %(message)s",
)
logger = logging.getLogger("cognix")

# ─── Database ────────────────────────────────────────────────────────────────────

DB_DIR = BACKEND_DIR / "database"
DB_DIR.mkdir(exist_ok=True)
DB_PATH = DB_DIR / "cognix.db"
DATABASE_URL = f"sqlite:///{DB_PATH}"

engine = create_engine(DATABASE_URL, echo=False, connect_args={"check_same_thread": False})


# ─── Lifespan ────────────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Startup:
      1. Create all tables.
      2. If the model cache is stale or empty, refresh it.
    """
    # Import models so SQLModel registers them
    from database.models import ModelCache, Session, Message, UsageLog, Settings  # noqa: F401

    SQLModel.metadata.create_all(engine)
    logger.info("Database initialized at %s", DB_PATH)

    app.state.engine = engine
    app.state.openrouter_api_key = os.getenv("OPENROUTER_API_KEY", "")

    if app.state.openrouter_api_key:
        with DBSession(engine) as db:
            from sqlmodel import select
            existing_key = db.exec(select(Settings).where(Settings.key == "cognix_api_key")).first()
            if not existing_key:
                db.add(Settings(key="cognix_api_key", value=app.state.openrouter_api_key))
                db.commit()

    # Auto-refresh model cache if stale
    if app.state.openrouter_api_key:
        from services.discovery import is_cache_stale, refresh_model_cache

        with DBSession(engine) as db:
            if is_cache_stale(db):
                try:
                    count = await refresh_model_cache(db, app.state.openrouter_api_key)
                    logger.info("Model cache auto-refreshed on startup: %d models", count)
                except Exception:
                    logger.exception("Failed to auto-refresh model cache on startup")
            else:
                logger.info("Model cache is fresh — skipping startup refresh")
    else:
        logger.warning(
            "OPENROUTER_API_KEY not set in .env — model cache will not auto-refresh. "
            "Set it in backend/.env or pass it via Authorization header."
        )

    yield  # App is running

    logger.info("Shutting down Cognix backend")


# ─── App Factory ─────────────────────────────────────────────────────────────────

app = FastAPI(
    title="Cognix Backend",
    version="0.1.0",
    description="Dynamic LLM gateway with model discovery, streaming proxy, and usage tracking.",
    lifespan=lifespan,
)

# CORS — allow the Vite dev server and common localhost ports
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5173",
        "http://localhost:5174",
        "http://localhost:3000",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register API routes
from api.router import router as api_router  # noqa: E402

app.include_router(api_router)


# ─── Dev Entrypoint ──────────────────────────────────────────────────────────────

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=8000,
        reload=True,
        reload_dirs=[str(BACKEND_DIR)],
    )
