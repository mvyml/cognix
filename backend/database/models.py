"""
Cognix Database Models
──────────────────────
SQLModel-based schema for sessions, messages, usage tracking,
dynamic model cache, and local settings.
"""

from datetime import datetime, timezone
from typing import Optional

from sqlmodel import Field, Relationship, SQLModel


# ─── Model Cache (Dynamic Discovery) ────────────────────────────────────────────

class ModelCache(SQLModel, table=True):
    """
    Cached model metadata fetched from OpenRouter /models endpoint.
    Refreshed every 24 hours or on manual trigger.
    """

    __tablename__ = "model_cache"

    id: str = Field(primary_key=True, description="OpenRouter model ID, e.g. 'openai/gpt-5.5'")
    name: str = Field(index=True)
    description: Optional[str] = Field(default=None)
    context_length: int = Field(default=0)
    architecture: Optional[str] = Field(default=None)

    # Pricing: cost per 1M tokens in USD
    input_cost_per_1m: float = Field(default=0.0)
    output_cost_per_1m: float = Field(default=0.0)

    # Raw pricing from API (cost per single token)
    input_cost_raw: float = Field(default=0.0)
    output_cost_raw: float = Field(default=0.0)

    provider: Optional[str] = Field(default=None, description="Extracted provider slug, e.g. 'openai'")
    is_available: bool = Field(default=True)

    cached_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


# ─── Sessions ────────────────────────────────────────────────────────────────────

class Session(SQLModel, table=True):
    """A chat session / conversation thread."""

    __tablename__ = "sessions"

    id: Optional[int] = Field(default=None, primary_key=True)
    name: str = Field(default="New Session")
    model_id: str = Field(index=True, description="OpenRouter model ID used for this session")
    system_prompt_type: str = Field(default="none", description="Coding mode: 'none', 'systems', 'web', or 'custom'")
    system_prompt_text: Optional[str] = Field(default=None, description="Custom system prompt text, if any")
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    # Relationships
    messages: list["Message"] = Relationship(back_populates="session")


# ─── Messages ────────────────────────────────────────────────────────────────────

class Message(SQLModel, table=True):
    """A single message within a session."""

    __tablename__ = "messages"

    id: Optional[int] = Field(default=None, primary_key=True)
    session_id: int = Field(foreign_key="sessions.id", index=True)
    role: str = Field(description="'user', 'assistant', 'system', or 'tool'")
    content: Optional[str] = Field(default="")
    name: Optional[str] = Field(default=None, description="The name of the tool being called or providing results")
    tool_call_id: Optional[str] = Field(default=None, description="The ID of the tool call")
    tool_calls: Optional[str] = Field(default=None, description="JSON string of tool calls made by the assistant")
    parts: Optional[str] = Field(default=None, description="JSON string of interleaved message parts")
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

    # Relationships
    session: Optional[Session] = Relationship(back_populates="messages")
    usage_log: Optional["UsageLog"] = Relationship(back_populates="message")


# ─── Usage Logs ──────────────────────────────────────────────────────────────────

class UsageLog(SQLModel, table=True):
    """Token usage and cost accounting for an assistant message."""

    __tablename__ = "usage_logs"

    id: Optional[int] = Field(default=None, primary_key=True)
    message_id: int = Field(foreign_key="messages.id", unique=True, index=True)
    prompt_tokens: int = Field(default=0)
    completion_tokens: int = Field(default=0)
    total_tokens: int = Field(default=0)
    total_cost_usd: float = Field(default=0.0)

    # Relationships
    message: Optional[Message] = Relationship(back_populates="usage_log")


# ─── Settings ────────────────────────────────────────────────────────────────────

class Settings(SQLModel, table=True):
    """Key-value store for local configuration."""

    __tablename__ = "settings"

    key: str = Field(primary_key=True)
    value: str = Field(default="")
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
