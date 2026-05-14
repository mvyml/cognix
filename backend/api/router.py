"""
Cognix API Router
─────────────────
Endpoints for streaming chat, model discovery, session management,
and usage statistics.
"""

import json
import logging
import os
import shutil
from datetime import datetime, timezone
from typing import Any, AsyncGenerator, Dict, List, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
from sse_starlette.sse import EventSourceResponse
from sqlmodel import Session as DBSession, select, col

from database.models import (
    Message,
    ModelCache,
    Session,
    Settings,
    UsageLog,
)
from services.discovery import (
    get_cached_models,
    is_cache_stale,
    refresh_model_cache,
)

logger = logging.getLogger("cognix.api")

router = APIRouter(prefix="/api")

OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions"


# ─── Dependencies ───────────────────────────────────────────────────────────────

def get_db(request: Request) -> DBSession:
    """Yield a database session from the engine stored in app state."""
    from sqlmodel import Session as DBSession
    engine = request.app.state.engine
    with DBSession(engine) as session:
        yield session  # type: ignore[misc]


def get_api_key(request: Request) -> str:
    """
    Resolve the OpenRouter API key.
    Priority: Authorization header → app-level .env key.
    """
    # Check for per-request override
    auth = request.headers.get("Authorization", "")
    if auth.startswith("Bearer "):
        return auth[7:]

    # Fall back to server-level key
    key: str = getattr(request.app.state, "openrouter_api_key", "")
    if not key:
        raise HTTPException(status_code=401, detail="No OpenRouter API key configured.")
    return key


# ─── Tool Definitions ──────────────────────────────────────────────────────────

def list_directory(path: str = ".") -> str:
    try:
        items = os.listdir(path)
        return json.dumps({"items": items})
    except Exception as e:
        return json.dumps({"error": str(e)})

def read_file(path: str) -> str:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return f.read()
    except Exception as e:
        return json.dumps({"error": str(e)})

def read_file_lines(path: str, start_line: int, end_line: int) -> str:
    try:
        with open(path, "r", encoding="utf-8") as f:
            lines = f.readlines()
            # Convert 1-based indexing to 0-based
            selected = lines[max(0, start_line - 1):end_line]
            return "".join(selected)
    except Exception as e:
        return json.dumps({"error": str(e)})

def write_file(path: str, content: str) -> str:
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(content)
        return json.dumps({"status": "success", "path": path})
    except Exception as e:
        return json.dumps({"error": str(e)})

def delete_file(path: str) -> str:
    try:
        if os.path.exists(path):
            os.remove(path)
            return json.dumps({"status": "success", "message": f"Deleted file {path}"})
        return json.dumps({"error": "File not found"})
    except Exception as e:
        return json.dumps({"error": str(e)})

def create_folder(path: str) -> str:
    try:
        os.makedirs(path, exist_ok=True)
        return json.dumps({"status": "success", "path": path})
    except Exception as e:
        return json.dumps({"error": str(e)})

def delete_folder(path: str, recursive: bool = False) -> str:
    try:
        if recursive:
            shutil.rmtree(path)
        else:
            os.rmdir(path)
        return json.dumps({"status": "success", "message": f"Deleted folder {path}"})
    except Exception as e:
        return json.dumps({"error": str(e)})

def search_replace(path: str, search_text: str, replace_text: str) -> str:
    try:
        with open(path, "r", encoding="utf-8") as f:
            content = f.read()
        if search_text not in content:
            return json.dumps({"error": "Search text not found in file"})
        new_content = content.replace(search_text, replace_text)
        with open(path, "w", encoding="utf-8") as f:
            f.write(new_content)
        return json.dumps({"status": "success", "message": "Content replaced successfully"})
    except Exception as e:
        return json.dumps({"error": str(e)})

def get_cwd() -> str:
    try:
        return os.getcwd()
    except Exception as e:
        return json.dumps({"error": str(e)})

TOOLS_MAP = {
    "list_directory": list_directory,
    "read_file": read_file,
    "read_file_lines": read_file_lines,
    "write_file": write_file,
    "delete_file": delete_file,
    "create_folder": create_folder,
    "delete_folder": delete_folder,
    "search_replace": search_replace,
    "get_cwd": get_cwd,
}

TOOLS_SCHEMA = [
    {
        "type": "function",
        "function": {
            "name": "list_directory",
            "description": "List files and directories in a given path.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "The directory path to list."}
                },
                "required": ["path"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read the entire contents of a file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "The path to the file."}
                },
                "required": ["path"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "read_file_lines",
            "description": "Read specific lines from a file (e.g. lines 10 to 46).",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "The path to the file."},
                    "start_line": {"type": "integer", "description": "First line to read (1-indexed)."},
                    "end_line": {"type": "integer", "description": "Last line to read (inclusive)."}
                },
                "required": ["path", "start_line", "end_line"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": "Write or overwrite a file with specific content.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "The path where the file should be saved."},
                    "content": {"type": "string", "description": "The text content to write."}
                },
                "required": ["path", "content"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "delete_file",
            "description": "Delete a specific file.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "The path to the file to delete."}
                },
                "required": ["path"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "create_folder",
            "description": "Create a new folder (including parent directories if needed).",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "The path of the folder to create."}
                },
                "required": ["path"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "delete_folder",
            "description": "Delete a folder.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "The path to the folder."},
                    "recursive": {"type": "boolean", "description": "If true, deletes folder and all contents."}
                },
                "required": ["path"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "search_replace",
            "description": "Search for a specific string in a file and replace it with another.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "Path to the file."},
                    "search_text": {"type": "string", "description": "The exact text to find."},
                    "replace_text": {"type": "string", "description": "The text to replace it with."}
                },
                "required": ["path", "search_text", "replace_text"]
            }
        }
    },
    {
        "type": "function",
        "function": {
            "name": "get_cwd",
            "description": "Get the current working directory",
            "parameters": {
                "type": "object",
                "properties": {}
            }
        }
    }
]


# ─── Request / Response Schemas ──────────────────────────────────────────────────

class ChatMessageIn(BaseModel):
    role: str
    content: str | None = None
    name: str | None = None
    tool_call_id: str | None = None
    tool_calls: list[dict[str, Any]] | None = None


class StreamRequest(BaseModel):
    model: str
    messages: list[ChatMessageIn]
    session_id: int | None = None
    temperature: float = 0.7
    max_tokens: int | None = None
    use_tools: bool = True


class SessionCreate(BaseModel):
    name: str = "New Session"
    model_id: str
    system_prompt_type: str = "none"
    system_prompt_text: str | None = None


class SessionOut(BaseModel):
    id: int
    name: str
    model_id: str
    system_prompt_type: str
    system_prompt_text: str | None
    created_at: datetime
    updated_at: datetime
    message_count: int = 0


class ModelOut(BaseModel):
    id: str
    name: str
    description: str | None
    context_length: int
    architecture: str | None
    input_cost_per_1m: float
    output_cost_per_1m: float
    provider: str | None
    is_available: bool

class SettingsUpdate(BaseModel):
    settings: dict[str, str]


class UsageStatsOut(BaseModel):
    total_prompt_tokens: int
    total_completion_tokens: int
    total_tokens: int
    total_cost_usd: float
    message_count: int


# ─── Streaming Chat Endpoint ────────────────────────────────────────────────────

@router.post("/stream")
async def stream_chat(
    body: StreamRequest,
    api_key: str = Depends(get_api_key),
    db: DBSession = Depends(get_db),
):
    """
    Intelligent streaming proxy to OpenRouter with Tool Calling support.
    Supports multi-turn agent loops, fragmented tool call reconstruction,
    and local function execution while maintaining real-time streaming.
    """
    model_entry = db.get(ModelCache, body.model)
    input_cost_raw = model_entry.input_cost_raw if model_entry else 0.0
    output_cost_raw = model_entry.output_cost_raw if model_entry else 0.0

    # Persist the initial user message
    if body.session_id and body.messages:
        last_msg = body.messages[-1]
        if last_msg.role == "user":
            try:
                user_msg = Message(
                    session_id=body.session_id,
                    role=last_msg.role,
                    content=last_msg.content,
                    timestamp=datetime.now(timezone.utc),
                )
                db.add(user_msg)
                db.commit()
            except Exception:
                logger.exception("Failed to persist user message")

    async def event_generator() -> AsyncGenerator[dict[str, str], None]:
        # Local conversation history for the agent loop
        current_messages = [m.model_dump(exclude_none=True) for m in body.messages]
        
        # Max turns to prevent infinite loops
        max_turns = 50
        turn = 0
        request_assistant_id = None
        
        # Accumulate usage across ALL turns (tool call loops)
        total_prompt_tokens = 0
        total_completion_tokens = 0
        
        while turn < max_turns:
            turn += 1
            logger.info(f"[Turn {turn}] Starting stream to OpenRouter (model={body.model})")
            yield {"event": "turn_start", "data": json.dumps({"turn": turn})}
            full_content = ""
            turn_prompt_tokens = 0
            turn_completion_tokens = 0
            
            # Buffers for tool call reconstruction and parts
            tool_calls_buffer: Dict[int, Dict[str, Any]] = {}
            turn_parts: List[Dict[str, Any]] = []
            
            payload: dict[str, Any] = {
                "model": body.model,
                "messages": current_messages,
                "stream": True,
                "temperature": body.temperature,
            }
            if body.max_tokens:
                payload["max_tokens"] = body.max_tokens
            if body.use_tools:
                payload["tools"] = TOOLS_SCHEMA

            async with httpx.AsyncClient(timeout=300.0) as client:
                async with client.stream(
                    "POST",
                    OPENROUTER_CHAT_URL,
                    headers={
                        "Authorization": f"Bearer {api_key}",
                        "Content-Type": "application/json",
                        "HTTP-Referer": "https://cognix.app",
                        "X-Title": "Cognix",
                    },
                    json=payload,
                ) as response:
                    if response.status_code != 200:
                        error_text = await response.aread()
                        yield {"event": "error", "data": json.dumps({"error": error_text.decode(), "status": response.status_code})}
                        return

                    async for line in response.aiter_lines():
                        stripped = line.strip()
                        if not stripped or stripped == "data: :": continue
                        if stripped == "data: [DONE]": break

                        json_str = stripped[6:] if stripped.startswith("data: ") else stripped
                        try:
                            chunk = json.loads(json_str)
                        except: continue

                        choice = chunk.get("choices", [{}])[0]
                        delta = choice.get("delta", {})
                        
                        # 1. Handle Text Content
                        content = delta.get("content")
                        if content:
                            full_content += content
                            if turn_parts and turn_parts[-1]["type"] == "text":
                                turn_parts[-1]["content"] += content
                            else:
                                turn_parts.append({"type": "text", "content": content})
                            yield {"event": "message", "data": json_str}

                        # 2. Handle Tool Calls (Streamed Fragments)
                        tool_calls = delta.get("tool_calls")
                        if tool_calls:
                            for tc in tool_calls:
                                idx = tc.get("index", 0)
                                if idx not in tool_calls_buffer:
                                    tool_calls_buffer[idx] = {
                                        "id": tc.get("id"),
                                        "type": "function",
                                        "function": {"name": "", "arguments": ""}
                                    }
                                    # Add to parts when first seen
                                    turn_parts.append({"type": "tool_call", "index": idx, "tool_call": tool_calls_buffer[idx]})
                                
                                # Update ID if it arrives in a later fragment
                                if tc.get("id"):
                                    tool_calls_buffer[idx]["id"] = tc.get("id")
                                
                                # Reconstruct Name & Arguments
                                func_delta = tc.get("function", {})
                                if func_delta.get("name"):
                                    tool_calls_buffer[idx]["function"]["name"] += func_delta["name"]
                                if func_delta.get("arguments"):
                                    tool_calls_buffer[idx]["function"]["arguments"] += func_delta["arguments"]
                            
                            yield {"event": "message", "data": json_str}

                        # 3. Track Usage for this turn
                        usage = chunk.get("usage")
                        if usage:
                            turn_prompt_tokens = usage.get("prompt_tokens", 0)
                            turn_completion_tokens = usage.get("completion_tokens", 0)

            # --- End of stream for this turn ---
            logger.info(f"[Turn {turn}] Stream ended. content_len={len(full_content)}, tool_calls={len(tool_calls_buffer)}, usage=({turn_prompt_tokens},{turn_completion_tokens})")
            
            # Accumulate this turn's usage into the running total
            total_prompt_tokens += turn_prompt_tokens
            total_completion_tokens += turn_completion_tokens
            
            # Convert buffer to list and finalize
            final_tool_calls = []
            for idx in sorted(tool_calls_buffer.keys()):
                final_tool_calls.append(tool_calls_buffer[idx])
            
            # Persist assistant response (Group turns into a single database message)
            if body.session_id and (full_content or final_tool_calls):
                try:
                    if request_assistant_id is None:
                        # First turn: create new message
                        assistant_msg = Message(
                            session_id=body.session_id,
                            role="assistant",
                            content=full_content or None,
                            tool_calls=json.dumps(final_tool_calls) if final_tool_calls else None,
                            parts=json.dumps(turn_parts) if turn_parts else None,
                            timestamp=datetime.now(timezone.utc),
                        )
                        db.add(assistant_msg)
                        db.commit()
                        db.refresh(assistant_msg)
                        request_assistant_id = assistant_msg.id
                    else:
                        # Subsequent turn: update existing message
                        assistant_msg = db.get(Message, request_assistant_id)
                        if assistant_msg:
                            if full_content:
                                assistant_msg.content = (assistant_msg.content or "") + "\n\n" + full_content
                            if final_tool_calls:
                                existing_tc = json.loads(assistant_msg.tool_calls) if assistant_msg.tool_calls else []
                                existing_tc.extend(final_tool_calls)
                                assistant_msg.tool_calls = json.dumps(existing_tc)
                            
                            if turn_parts:
                                existing_parts = json.loads(assistant_msg.parts) if assistant_msg.parts else []
                                # Add a spacer if there was already text
                                if existing_parts:
                                    existing_parts.append({"type": "text", "content": "\n\n"})
                                existing_parts.extend(turn_parts)
                                assistant_msg.parts = json.dumps(existing_parts)

                            db.add(assistant_msg)
                            db.commit()
                except Exception as e:
                    logger.error(f"Failed to persist assistant message turn: {e}")

            # --- End of Stream Processing for this Turn ---

            # Update accumulated usage in the database for this assistant message
            if body.session_id and request_assistant_id:
                try:
                    total_tokens = total_prompt_tokens + total_completion_tokens
                    # input_cost_raw is already per-token from OpenRouter
                    total_cost = (
                        (total_prompt_tokens * input_cost_raw) +
                        (total_completion_tokens * output_cost_raw)
                    )
                    
                    # Check if usage log already exists for this message
                    usage_log = db.exec(select(UsageLog).where(UsageLog.message_id == request_assistant_id)).first()
                    if usage_log:
                        usage_log.prompt_tokens = total_prompt_tokens
                        usage_log.completion_tokens = total_completion_tokens
                        usage_log.total_tokens = total_tokens
                        usage_log.total_cost_usd = total_cost
                    else:
                        usage_log = UsageLog(
                            message_id=request_assistant_id,
                            model_id=body.model,
                            prompt_tokens=total_prompt_tokens,
                            completion_tokens=total_completion_tokens,
                            total_tokens=total_tokens,
                            total_cost_usd=total_cost,
                        )
                        db.add(usage_log)
                    db.commit()

                    # ALSO emit a usage event so the frontend updates LIVE
                    usage_event = {
                        "usage": {
                            "prompt_tokens": total_prompt_tokens,
                            "completion_tokens": total_completion_tokens,
                            "total_tokens": total_tokens,
                            "total_cost_usd": total_cost
                        }
                    }
                    yield {"event": "message", "data": json.dumps(usage_event)}
                except Exception as e:
                    logger.error(f"Failed to update usage log: {e}")

            # Process Tool Calls if any were produced
            if tool_calls_buffer:
                logger.info(f"[Turn {turn}] Tool calls detected: {len(final_tool_calls)} tool(s)")
                for i, tc in enumerate(final_tool_calls):
                    logger.info(f"  Tool #{i}: name={tc['function']['name']}, id={tc['id']}, args_len={len(tc['function']['arguments'])}")
                
                # Add Assistant's tool_call message to history
                assistant_tool_msg = {
                    "role": "assistant",
                    "content": full_content or None,
                    "tool_calls": final_tool_calls
                }
                current_messages.append(assistant_tool_msg)
                
                # Execute Tools and collect results
                for tc in final_tool_calls:
                    func_name = tc["function"]["name"]
                    raw_args = tc["function"]["arguments"]
                    tool_id = tc.get("id") or f"call_{func_name}_{turn}"
                    
                    logger.info(f"  Executing tool: {func_name}(args={raw_args[:200]}...)")
                    
                    try:
                        args = json.loads(raw_args) if raw_args else {}
                        handler = TOOLS_MAP.get(func_name)
                        if handler:
                            result = handler(**args)
                        else:
                            result = f"Error: Tool {func_name} not found."
                    except Exception as e:
                        result = f"Error executing tool: {str(e)}"
                        logger.error(f"  Tool execution error: {e}")
                    
                    result_preview = result[:200] if result else "(empty)"
                    logger.info(f"  Tool result: {result_preview}")
                    
                    # Add Tool Result to history
                    tool_result_msg = {
                        "role": "tool",
                        "tool_call_id": tool_id,
                        "name": func_name,
                        "content": result
                    }
                    current_messages.append(tool_result_msg)
                    
                    # Persist Tool Result to DB
                    if body.session_id:
                        db.add(Message(
                            session_id=body.session_id,
                            role="tool",
                            name=func_name,
                            tool_call_id=tool_id,
                            content=result,
                            timestamp=datetime.now(timezone.utc)
                        ))
                
                db.commit()
                logger.info(f"[Turn {turn}] All tools executed. Continuing agent loop...")
                # Continue loop for next turn
                continue
            else:
                # No tool calls — signal end of agentic turns
                yield {"event": "done", "data": "[DONE]"}
                break

    return EventSourceResponse(event_generator())


# ─── Model Discovery Endpoints ──────────────────────────────────────────────────

@router.get("/models", response_model=list[ModelOut])
def list_models(
    provider: str | None = Query(None, description="Filter by provider slug"),
    db: DBSession = Depends(get_db),
):
    """Return all cached models, optionally filtered by provider."""
    models = get_cached_models(db, provider=provider)
    return models


@router.post("/models/refresh")
async def force_refresh_models(
    api_key: str = Depends(get_api_key),
    db: DBSession = Depends(get_db),
):
    """Manually trigger a model cache refresh from OpenRouter."""
    count = await refresh_model_cache(db, api_key)
    return {"status": "ok", "models_cached": count}


# ─── Session Endpoints ──────────────────────────────────────────────────────────

@router.post("/sessions", response_model=SessionOut)
def create_session(
    body: SessionCreate,
    db: DBSession = Depends(get_db),
):
    """Create a new chat session."""
    session = Session(
        name=body.name,
        model_id=body.model_id,
        system_prompt_type=body.system_prompt_type,
        system_prompt_text=body.system_prompt_text,
    )
    db.add(session)
    db.commit()
    db.refresh(session)
    return SessionOut(**session.model_dump(), message_count=0)


@router.get("/sessions", response_model=list[SessionOut])
def list_sessions(db: DBSession = Depends(get_db)):
    """List all sessions, most recently updated first."""
    sessions = db.exec(
        select(Session).order_by(col(Session.updated_at).desc())
    ).all()
    result = []
    for s in sessions:
        msg_count = len(s.messages)
        result.append(SessionOut(**s.model_dump(), message_count=msg_count))
    return result


@router.get("/sessions/{session_id}")
def get_session(session_id: int, db: DBSession = Depends(get_db)):
    """Retrieve a session with its full message history."""
    session = db.get(Session, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    messages = db.exec(
        select(Message)
        .where(Message.session_id == session_id)
        .order_by(col(Message.timestamp))
    ).all()

    return {
        "session": session.model_dump(),
        "messages": [
            {
                **msg.model_dump(),
                "tool_calls": json.loads(msg.tool_calls) if msg.tool_calls else None,
                "parts": json.loads(msg.parts) if msg.parts else None,
                "usage": {
                    "prompt_tokens": msg.usage_log.prompt_tokens,
                    "completion_tokens": msg.usage_log.completion_tokens,
                    "total_tokens": msg.usage_log.total_tokens,
                    "total_cost_usd": msg.usage_log.total_cost_usd,
                } if msg.usage_log else None,
            }
            for msg in messages
        ],
    }


@router.delete("/sessions/{session_id}")
def delete_session(session_id: int, db: DBSession = Depends(get_db)):
    """Delete a session and all related messages/usage logs."""
    session = db.get(Session, session_id)
    if not session:
        raise HTTPException(status_code=404, detail="Session not found")

    # Delete usage logs first (foreign keys)
    messages = db.exec(select(Message).where(Message.session_id == session_id)).all()
    for msg in messages:
        if msg.usage_log:
            db.delete(msg.usage_log)
        db.delete(msg)

    db.delete(session)
    db.commit()
    return {"status": "deleted"}


# ─── Usage / Stats ───────────────────────────────────────────────────────────────

@router.get("/usage", response_model=UsageStatsOut)
def get_usage_stats(
    session_id: int | None = Query(None),
    db: DBSession = Depends(get_db),
):
    """Get aggregated usage stats, optionally scoped to a session."""
    stmt = select(UsageLog)
    if session_id:
        stmt = stmt.join(Message).where(Message.session_id == session_id)

    logs = db.exec(stmt).all()

    return UsageStatsOut(
        total_prompt_tokens=sum(l.prompt_tokens for l in logs),
        total_completion_tokens=sum(l.completion_tokens for l in logs),
        total_tokens=sum(l.total_tokens for l in logs),
        total_cost_usd=sum(l.total_cost_usd for l in logs),
        message_count=len(logs),
    )


# ─── Settings ──────────────────────────────────────────────────────────────────

@router.get("/settings")
def get_settings(db: DBSession = Depends(get_db)):
    """Retrieve all user settings."""
    settings = db.exec(select(Settings)).all()
    return {s.key: s.value for s in settings}


@router.post("/settings")
def save_settings(payload: SettingsUpdate, db: DBSession = Depends(get_db)):
    """Save user settings in bulk."""
    for key, value in payload.settings.items():
        setting = db.get(Settings, key)
        if setting:
            setting.value = value
            setting.updated_at = datetime.now(timezone.utc)
        else:
            db.add(Settings(key=key, value=value))
    db.commit()
    return {"status": "success"}


# ─── Health Check ────────────────────────────────────────────────────────────────

@router.get("/health")
def health_check():
    return {"status": "ok", "service": "cognix-backend"}
