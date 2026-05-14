"""
Cognix Dynamic Model Discovery Service
───────────────────────────────────────
Fetches the full model catalogue from OpenRouter, calculates
per-1M-token pricing, and persists the result in the model_cache table.

Cache Strategy:
  • Auto-refresh every 24 hours (checked on startup and per-request).
  • Manual trigger via POST /api/models/refresh.
"""

import logging
from datetime import datetime, timezone, timedelta
from typing import Any

import httpx
from sqlmodel import Session as DBSession, select

from database.models import ModelCache

logger = logging.getLogger("cognix.discovery")

OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models"
CACHE_TTL = timedelta(hours=24)


# ─── Helpers ────────────────────────────────────────────────────────────────────

def _extract_provider(model_id: str) -> str:
    """Extract the provider slug from a model ID like 'openai/gpt-5.5'."""
    return model_id.split("/")[0] if "/" in model_id else "unknown"


def _per_1m(raw_cost: float | str) -> float:
    """Convert a raw per-token cost (string or float) to cost per 1M tokens."""
    try:
        return float(raw_cost) * 1_000_000
    except (ValueError, TypeError):
        return 0.0


def _parse_model(data: dict[str, Any]) -> ModelCache:
    """Parse a single model entry from the OpenRouter /models response."""
    pricing = data.get("pricing", {})
    input_raw = float(pricing.get("prompt", pricing.get("input", 0)) or 0)
    output_raw = float(pricing.get("completion", pricing.get("output", 0)) or 0)

    arch_data = data.get("architecture", {})
    arch_str = None
    if isinstance(arch_data, dict):
        arch_str = arch_data.get("modality", arch_data.get("tokenizer"))

    return ModelCache(
        id=data["id"],
        name=data.get("name", data["id"]),
        description=data.get("description"),
        context_length=data.get("context_length", 0),
        architecture=arch_str,
        input_cost_raw=input_raw,
        output_cost_raw=output_raw,
        input_cost_per_1m=_per_1m(input_raw),
        output_cost_per_1m=_per_1m(output_raw),
        provider=_extract_provider(data["id"]),
        is_available=True,
        cached_at=datetime.now(timezone.utc),
    )


# ─── Core Service ───────────────────────────────────────────────────────────────

async def fetch_models_from_openrouter(api_key: str) -> list[dict[str, Any]]:
    """Hit the OpenRouter /models endpoint and return the raw data list."""
    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.get(
            OPENROUTER_MODELS_URL,
            headers={"Authorization": f"Bearer {api_key}"},
        )
        response.raise_for_status()
        payload = response.json()

    models: list[dict[str, Any]] = payload.get("data", [])
    logger.info("Fetched %d models from OpenRouter", len(models))
    return models


async def refresh_model_cache(db: DBSession, api_key: str) -> int:
    """
    Fetch all models from OpenRouter, parse them, and upsert into the
    model_cache table.  Returns the number of models cached.
    """
    raw_models = await fetch_models_from_openrouter(api_key)

    # Mark all existing entries as unavailable; we'll re-enable the ones we see.
    existing = db.exec(select(ModelCache)).all()
    for m in existing:
        m.is_available = False
        db.add(m)

    count = 0
    for data in raw_models:
        if not data.get("id"):
            continue

        parsed = _parse_model(data)
        existing_entry = db.get(ModelCache, parsed.id)

        if existing_entry:
            # Update fields
            existing_entry.name = parsed.name
            existing_entry.description = parsed.description
            existing_entry.context_length = parsed.context_length
            existing_entry.architecture = parsed.architecture
            existing_entry.input_cost_raw = parsed.input_cost_raw
            existing_entry.output_cost_raw = parsed.output_cost_raw
            existing_entry.input_cost_per_1m = parsed.input_cost_per_1m
            existing_entry.output_cost_per_1m = parsed.output_cost_per_1m
            existing_entry.provider = parsed.provider
            existing_entry.is_available = True
            existing_entry.cached_at = parsed.cached_at
            db.add(existing_entry)
        else:
            db.add(parsed)

        count += 1

    db.commit()
    logger.info("Model cache refreshed: %d models", count)
    return count


def is_cache_stale(db: DBSession) -> bool:
    """Check if the model cache needs refreshing (older than CACHE_TTL)."""
    result = db.exec(
        select(ModelCache).order_by(ModelCache.cached_at.desc()).limit(1)  # type: ignore[arg-type]
    ).first()

    if result is None:
        return True

    age = datetime.now(timezone.utc) - result.cached_at.replace(tzinfo=timezone.utc)
    return age > CACHE_TTL


def get_cached_models(
    db: DBSession,
    provider: str | None = None,
    available_only: bool = True,
) -> list[ModelCache]:
    """
    Retrieve cached models, optionally filtered by provider.
    Returns them sorted by provider → name.
    """
    stmt = select(ModelCache)

    if available_only:
        stmt = stmt.where(ModelCache.is_available == True)  # noqa: E712
    if provider:
        stmt = stmt.where(ModelCache.provider == provider)
    else:
        stmt = stmt.where(ModelCache.provider.in_(["openai", "anthropic", "google"]))

    stmt = stmt.order_by(ModelCache.provider, ModelCache.name)  # type: ignore[arg-type]
    results = list(db.exec(stmt).all())

    # Post-process to filter out non-LLMs (images, audio, embeddings)
    excluded_keywords = {
        "image", "dall-e", "stable-diffusion", "whisper", "tts",
        "embedding", "flux", "midjourney", "imagen"
    }

    filtered = []
    for m in results:
        m_id_lower = m.id.lower()
        if any(kw in m_id_lower for kw in excluded_keywords):
            continue
        # Also check description if available
        if m.description:
            desc_lower = m.description.lower()
            if "image generation" in desc_lower or "text-to-image" in desc_lower:
                continue
        filtered.append(m)

    return filtered
