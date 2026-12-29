from __future__ import annotations

import argparse
import asyncio
from pathlib import Path
import sys

from . import __version__
from .config import get_default_env_path, load_config
from .desktop.input_os import get_os_permission_hint
from .mcp_server import run_mcp_stdio
from .server import HandoffServer
from .tunnel import resolve_cloudflared_bin


def _ask(prompt: str, default: str = "") -> str:
    suffix = f" [{default}]" if default else ""
    try:
        val = input(f"{prompt}{suffix}: ").strip()
    except EOFError:
        return default
    return val if val else default


def run_setup_wizard() -> None:
    print(f"\n=== Human Handoff v{__version__} · Interactive Setup ===\n")

    cf = resolve_cloudflared_bin()
    if cf:
        print(f"[OK] cloudflared detected: {cf}")
    else:
        print("[TIP] cloudflared not found (will fall back to SSH localhost.run).")
        if sys.platform == "win32":
            print("      Install for fastest global tunnels: winget install --id Cloudflare.cloudflared")
        elif sys.platform == "darwin":
            print("      Install for fastest global tunnels: brew install cloudflared")
        else:
            print("      Install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/")

    hint = get_os_permission_hint()
    if hint:
        print(f"[OS]  {hint}")

    print("\nConfigure at least one mobile/watch push notification channel (leave blank to skip):")
    discord = _ask("1. Discord Webhook URL")
    slack = _ask("2. Slack Incoming Webhook URL")
    tg_token = _ask("3. Telegram Bot Token")
    tg_chat = _ask("   Telegram Chat ID") if tg_token else ""
    ntfy = _ask("4. ntfy Topic URL (e.g. https://ntfy.sh/my-secret-topic)")
    feishu = _ask("5. Feishu Webhook URL (optional)")

    print("\nSecurity & Reliability:")
    pin = _ask("Optional 4-digit PIN gate (leave blank to disable)")
    turn_url = _ask("Optional WebRTC TURN URL (leave blank; HTTPS fallback is automatic after 5s)")
    turn_user = _ask("   TURN Username") if turn_url else ""
    turn_cred = _ask("   TURN Credential") if turn_url else ""

    target_env = get_default_env_path()
    target_env.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        "HANDOFF_PROVIDER=webrtc",
        "HANDOFF_HOST=0.0.0.0",
        "HANDOFF_PORT=3847",
        "HANDOFF_TUNNEL=auto",
        "HANDOFF_SESSION_TTL_SEC=180",
        "HANDOFF_MAX_RETRIES=4",
        "HANDOFF_REMINDER_INTERVAL_SEC=120",
        "HANDOFF_LOCK_FIRST_DEVICE=true",
        f"HANDOFF_PIN={pin}",
        "WEBRTC_FPS=24",
        f"WEBRTC_TURN_URL={turn_url}",
        f"WEBRTC_TURN_USERNAME={turn_user}",
        f"WEBRTC_TURN_CREDENTIAL={turn_cred}",
        f"DISCORD_WEBHOOK_URL={discord}",
        f"SLACK_WEBHOOK_URL={slack}",
        f"TELEGRAM_BOT_TOKEN={tg_token}",
        f"TELEGRAM_CHAT_ID={tg_chat}",
        f"NTFY_URL={ntfy}",
        f"FEISHU_WEBHOOK_URL={feishu}",
    ]
    target_env.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"\n[SAVED] Configuration written to: {target_env}\n")

    exe = Path(sys.executable).resolve()
    print("=== Connect to Your AI Agent (Copy & Paste) ===")
    print("\n[Codex CLI]")
    print(f'codex mcp add human-handoff -- "{exe}" -m human_handoff.cli mcp')
    print("# Tip: In ~/.codex/config.toml under [mcp_servers.human-handoff], add: tool_timeout_sec = 900")
    print("\n[Claude Code]")
    print(f'claude mcp add human-handoff -- "{exe}" -m human_handoff.cli mcp')
    print("\n[Cursor / Claude Desktop (mcp.json)]")
    print(
        '{\n'
        '  "mcpServers": {\n'
        '    "human-handoff": {\n'
        f'      "command": "{exe.as_posix()}",\n'
        '      "args": ["-m", "human_handoff.cli", "mcp"]\n'
        '    }\n'
        '  }\n'
        '}\n'
    )
    print("Run `human-handoff test` now to send a live test alert to your phone!")


async def run_live_test(mode: str, reason: str, context: str | None) -> None:
    cfg = load_config()
    server = HandoffServer(cfg)
    try:
        kind = "approval" if mode == "approval" else "takeover"
        created = await server.create_session(
            kind=kind,
            reason=reason,
            context=context,
            risk_level="high" if kind == "approval" else "medium",
        )
        print(f"[test] Live {kind} URL ready: {created.session.handoff_url}", file=sys.stderr)
        print("[test] Waiting for your response on mobile...", file=sys.stderr)
        result = await created.wait_future
        print(
            f"[test] Finished! status={result.status}, attempt={result.attempt}/{result.max_attempts}, "
            f"duration={((result.duration_ms or 0) / 1000):.1f}s, note={result.note}",
            file=sys.stderr,
        )
    finally:
        await server.close()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="human-handoff",
        description="Local-First Human-in-the-Loop MCP for AI Agents",
    )
    parser.add_argument("--version", action="version", version=f"human-handoff {__version__}")
    sub = parser.add_subparsers(dest="command")

    sub.add_parser("mcp", help="Run the MCP stdio server (default)")
    sub.add_parser("setup", help="Interactive 3-minute setup wizard")

    p_test = sub.add_parser("test", help="Send a live test handoff or approval alert")
    p_test.add_argument("--mode", choices=["takeover", "approval"], default="takeover")
    p_test.add_argument("--context", default=None)
    p_test.add_argument("reason", nargs="?", default="Live test from human-handoff CLI")

    args = parser.parse_args(argv)
    cmd = args.command or "mcp"

    if cmd == "setup":
        run_setup_wizard()
    elif cmd == "test":
        asyncio.run(run_live_test(args.mode, args.reason, args.context))
    else:
        run_mcp_stdio()


if __name__ == "__main__":
    main()
