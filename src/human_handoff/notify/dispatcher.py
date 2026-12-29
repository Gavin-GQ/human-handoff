from __future__ import annotations

import asyncio
import sys
import time
from urllib.parse import urlparse

import aiohttp

from ..config import AppConfig
from ..models import HandoffSession, NotifyResult


async def notify_human(session: HandoffSession, config: AppConfig) -> list[NotifyResult]:
    is_retry = session.attempt > 1
    is_approval = session.kind == "approval"

    if is_approval:
        title = (
            f"⏰ [Reminder {session.attempt}/{session.max_attempts}] Approval Needed"
            if is_retry
            else f"🛡️ AI Approval Required ({session.risk_level.upper()})"
        )
        action_label = "Open Approval Card"
    else:
        title = (
            f"⏰ [Reminder {session.attempt}/{session.max_attempts}] AI Still Waiting"
            if is_retry
            else "🤖 AI Agent Needs Your Hand"
        )
        action_label = "Take Over Now"

    remaining_sec = max(1, round((session.expires_at_ms - int(time.time() * 1000)) / 1000))
    context_line = f"\nContext: {session.context}" if session.context else ""
    body = f"{session.reason}{context_line}\nExpires in ~{remaining_sec}s"

    # Always print cleanly to stderr (never stdout, keeping MCP stdio transport clean)
    print(f"\n================ HUMAN HANDOFF ({session.attempt}/{session.max_attempts}) ================", file=sys.stderr)
    print(f"Kind   : {session.kind} ({session.provider})", file=sys.stderr)
    print(f"Reason : {session.reason}", file=sys.stderr)
    if session.context:
        print(f"Context: {session.context}", file=sys.stderr)
    print(f"URL    : {session.handoff_url}", file=sys.stderr)
    print("========================================================\n", file=sys.stderr)

    n = config.notifications
    coros: list = []

    timeout = aiohttp.ClientTimeout(total=8)
    async with aiohttp.ClientSession(timeout=timeout) as http:
        if n.discord_webhook_url:
            color = 0xEF4444 if (is_retry or session.risk_level == "high") else 0x3B82F6 if is_approval else 0xF59E0B
            fields = []
            if session.context:
                fields.append({"name": "Context", "value": session.context[:1000], "inline": False})
            fields.append({"name": "Action Link", "value": f"[**{action_label}**]({session.handoff_url})", "inline": False})
            coros.append(
                _post_json(
                    http,
                    "discord",
                    n.discord_webhook_url,
                    {
                        "embeds": [
                            {
                                "title": title,
                                "description": session.reason,
                                "url": session.handoff_url,
                                "color": color,
                                "fields": fields,
                                "footer": {"text": f"human-handoff • Attempt {session.attempt}/{session.max_attempts} • ~{remaining_sec}s left"},
                            }
                        ]
                    },
                )
            )

        if n.slack_webhook_url:
            coros.append(
                _post_json(
                    http,
                    "slack",
                    n.slack_webhook_url,
                    {
                        "text": f"{title}: {session.reason} ({session.handoff_url})",
                        "blocks": [
                            {"type": "header", "text": {"type": "plain_text", "text": title}},
                            {
                                "type": "section",
                                "text": {
                                    "type": "mrkdwn",
                                    "text": f"*{session.reason}*{f'\n`{session.context}`' if session.context else ''}",
                                },
                            },
                            {
                                "type": "actions",
                                "elements": [
                                    {
                                        "type": "button",
                                        "text": {"type": "plain_text", "text": action_label},
                                        "style": "danger" if (is_retry or session.risk_level == "high") else "primary",
                                        "url": session.handoff_url,
                                    }
                                ],
                            },
                        ],
                    },
                )
            )

        if n.telegram_bot_token and n.telegram_chat_id:
            coros.append(
                _post_json(
                    http,
                    "telegram",
                    f"https://api.telegram.org/bot{n.telegram_bot_token}/sendMessage",
                    {
                        "chat_id": n.telegram_chat_id,
                        "text": f"{title}\n\n{body}",
                        "reply_markup": {
                            "inline_keyboard": [[{"text": f"📱 {action_label}", "url": session.handoff_url}]]
                        },
                    },
                )
            )

        if n.ntfy_url:
            coros.append(
                _send_ntfy(
                    http,
                    n.ntfy_url,
                    n.ntfy_token,
                    title,
                    body,
                    session.handoff_url,
                    action_label,
                    priority=5 if (is_retry or session.risk_level == "high") else 4,
                )
            )

        if n.bark_url:
            coros.append(
                _post_json(
                    http,
                    "bark",
                    n.bark_url,
                    {
                        "title": title,
                        "body": body,
                        "url": session.handoff_url,
                        "level": "timeSensitive",
                        "sound": "minuet",
                        "group": "human-handoff",
                    },
                )
            )

        if n.feishu_webhook_url:
            coros.append(
                _post_json(
                    http,
                    "feishu",
                    n.feishu_webhook_url,
                    {
                        "msg_type": "interactive",
                        "card": {
                            "header": {
                                "title": {"tag": "plain_text", "content": title},
                                "template": "red" if (is_retry or session.risk_level == "high") else "orange",
                            },
                            "elements": [
                                {
                                    "tag": "markdown",
                                    "content": f"**Reason**: {session.reason}{f'\n**Context**: {session.context}' if session.context else ''}",
                                },
                                {
                                    "tag": "action",
                                    "actions": [
                                        {
                                            "tag": "button",
                                            "text": {"tag": "plain_text", "content": f"📱 {action_label}"},
                                            "type": "primary",
                                            "url": session.handoff_url,
                                        }
                                    ],
                                },
                            ],
                        },
                    },
                )
            )

        if n.wecom_webhook_url:
            coros.append(
                _post_json(
                    http,
                    "wecom",
                    n.wecom_webhook_url,
                    {
                        "msgtype": "markdown",
                        "markdown": {
                            "content": f"### {title}\n> {session.reason}\n\n[📱 {action_label}]({session.handoff_url})"
                        },
                    },
                )
            )

        if n.generic_webhook_url:
            coros.append(
                _post_json(
                    http,
                    "webhook",
                    n.generic_webhook_url,
                    {
                        "event": "human_approval_required" if is_approval else "human_handoff_required",
                        "session": session.to_public_dict(),
                    },
                )
            )

        if not coros:
            return [NotifyResult(channel="console", ok=True)]

        results = await asyncio.gather(*coros)
        return [NotifyResult(channel="console", ok=True), *results]


async def _send_ntfy(
    http: aiohttp.ClientSession,
    url: str,
    token: str,
    title: str,
    body: str,
    handoff_url: str,
    action_label: str,
    priority: int = 4,
) -> NotifyResult:
    try:
        parsed = urlparse(url)
        topic = parsed.path.lstrip("/")
        if not topic:
            return NotifyResult(channel="ntfy", ok=False, error="NTFY_URL must include a topic")
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        payload = {
            "topic": topic,
            "title": title,
            "message": body,
            "priority": priority,
            "tags": ["rotating_light", "robot"] if priority >= 5 else ["robot", "warning"],
            "click": handoff_url,
            "actions": [{"action": "view", "label": action_label, "url": handoff_url, "clear": True}],
        }
        async with http.post(f"{parsed.scheme}://{parsed.netloc}/", json=payload, headers=headers) as resp:
            if resp.status >= 400:
                return NotifyResult(channel="ntfy", ok=False, error=f"HTTP {resp.status}")
            return NotifyResult(channel="ntfy", ok=True)
    except Exception as exc:
        return NotifyResult(channel="ntfy", ok=False, error=str(exc))


async def _post_json(
    http: aiohttp.ClientSession, channel: str, url: str, payload: dict
) -> NotifyResult:
    try:
        async with http.post(url, json=payload) as resp:
            if resp.status >= 400:
                return NotifyResult(channel=channel, ok=False, error=f"HTTP {resp.status}")
            return NotifyResult(channel=channel, ok=True)
    except Exception as exc:
        return NotifyResult(channel=channel, ok=False, error=str(exc))
