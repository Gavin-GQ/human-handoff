from __future__ import annotations

from dataclasses import asdict
import json
import sys
from typing import Literal, Optional

try:
    from mcp.server.mcpserver import MCPServer as _McpApp
except ImportError:
    from mcp.server.fastmcp import FastMCP as _McpApp  # type: ignore[no-redef]

from .config import load_config
from .server import HandoffServer

_config = load_config()
_server = HandoffServer(_config)

mcp = _McpApp("human-handoff")


@mcp.tool()
async def request_human_handoff(
    reason: str,
    context: Optional[str] = None,
    provider: Optional[Literal["webrtc", "remote"]] = None,
    timeout_sec: Optional[int] = None,
) -> str:
    """Pause the AI agent and alert the human on their phone/watch with a one-time zero-install
    browser screen-takeover link (WebRTC with automatic 5s HTTPS fallback) so the human can
    manually complete CAPTCHAs, QR logins, 2FA, or complex UI tasks. Automatically escalates
    reminders if the human misses the first alert. Waits until the human taps Done or Cancel."""
    created = await _server.create_session(
        kind="takeover",
        reason=reason,
        context=context,
        provider=provider,
        ttl_sec=timeout_sec,
    )
    final_session = await created.wait_future
    return json.dumps(
        {
            "session_id": final_session.id,
            "kind": final_session.kind,
            "provider": final_session.provider,
            "status": final_session.status,
            "attempt": final_session.attempt,
            "max_attempts": final_session.max_attempts,
            "duration_ms": final_session.duration_ms,
            "note": final_session.note,
            "handoff_url": final_session.handoff_url,
            "notifications": [asdict(n) for n in created.notifications],
        },
        ensure_ascii=False,
        indent=2,
    )


@mcp.tool()
async def request_human_approval(
    reason: str,
    context: Optional[str] = None,
    risk_level: Literal["low", "medium", "high"] = "medium",
    timeout_sec: Optional[int] = None,
) -> str:
    """Pause the AI agent and send a lightweight 1-tap Approve / Reject card to the human's
    phone/watch (no video stream). Use before high-risk actions such as payments, sending external
    emails/messages, deleting data, or production deploys. Waits until Approved or Rejected."""
    created = await _server.create_session(
        kind="approval",
        reason=reason,
        context=context,
        risk_level=risk_level,
        ttl_sec=timeout_sec,
    )
    final_session = await created.wait_future
    return json.dumps(
        {
            "session_id": final_session.id,
            "kind": final_session.kind,
            "risk_level": final_session.risk_level,
            "status": final_session.status,
            "attempt": final_session.attempt,
            "max_attempts": final_session.max_attempts,
            "duration_ms": final_session.duration_ms,
            "note": final_session.note,
            "handoff_url": final_session.handoff_url,
            "notifications": [asdict(n) for n in created.notifications],
        },
        ensure_ascii=False,
        indent=2,
    )


@mcp.tool()
async def get_handoff_status(session_id: Optional[str] = None) -> str:
    """Inspect a specific handoff/approval session by ID, or list recent sessions."""
    if session_id:
        found = _server.get_session_by_id(session_id)
        return json.dumps(found.to_public_dict() if found else None, ensure_ascii=False, indent=2)
    return json.dumps(_server.list_sessions(), ensure_ascii=False, indent=2)


def run_mcp_stdio() -> None:
    print(
        f"[human-handoff] MCP server ready (provider={_config.provider}, retries={_config.max_retries})",
        file=sys.stderr,
    )
    mcp.run(transport="stdio")
