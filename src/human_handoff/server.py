from __future__ import annotations

import asyncio
from dataclasses import dataclass
from pathlib import Path
import secrets
import sys
import time
from typing import Optional

from aiohttp import web

from . import __version__
from .config import AppConfig, build_remote_target
from .desktop.capture import DesktopScreenCapturer, ScreenCapturer
from .desktop.input_os import DesktopInput, create_desktop_input
from .models import HandoffProvider, HandoffSession, HandoffStatus, NotifyResult, RiskLevel, SessionKind
from .notify.dispatcher import notify_human
from .tunnel import ActiveTunnel, start_public_tunnel
from .webrtc import WebRtcManager

WEB_DIR = Path(__file__).resolve().parent / "web"
DEVICE_COOKIE = "hh_dev"
PIN_COOKIE = "hh_pin"

LOCKED_HTML = """<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Session Locked</title><style>body{margin:0;height:100dvh;display:flex;align-items:center;justify-content:center;background:#0b0f17;color:#eef3fb;font-family:-apple-system,sans-serif;text-align:center;padding:24px;}
.box{max-width:400px;background:#141b27;border:1px solid #26344d;border-radius:16px;padding:28px;}h2{margin:0 0 10px;}p{margin:0;color:#8b9bb4;line-height:1.5;}</style></head>
<body><div class="box"><h2>🔒 Session Locked</h2><p>This one-time link is already bound to another device for your security.<br/>此一次性接管链接已绑定到首次打开的设备。</p></div></body></html>"""


@dataclass
class _InternalSession:
    data: HandoffSession
    future: asyncio.Future[HandoffSession]
    timeout_task: Optional[asyncio.Task] = None
    reminder_task: Optional[asyncio.Task] = None
    locked_device_id: Optional[str] = None


@dataclass
class CreatedSession:
    session: HandoffSession
    notifications: list[NotifyResult]
    wait_future: asyncio.Future[HandoffSession]


class HandoffServer:
    """Unified pure-Python HTTP, WebRTC signaling, HTTPS fallback frame, and reminder server."""

    def __init__(
        self,
        config: AppConfig,
        capturer: Optional[ScreenCapturer] = None,
        desktop_input: Optional[DesktopInput] = None,
    ) -> None:
        self.config = config
        self.capturer: ScreenCapturer = capturer or DesktopScreenCapturer()
        self.desktop_input: DesktopInput = desktop_input or create_desktop_input()
        self.webrtc = WebRtcManager()

        self._app: Optional[web.Application] = None
        self._runner: Optional[web.AppRunner] = None
        self._site: Optional[web.TCPSite] = None
        self._actual_port: int = config.port
        self._tunnel: Optional[ActiveTunnel] = None

        self._sessions: dict[str, _InternalSession] = {}  # keyed by token
        self._sessions_by_id: dict[str, _InternalSession] = {}

    @property
    def port(self) -> int:
        return self._actual_port

    def get_base_url(self) -> str:
        if self._tunnel:
            return self._tunnel.url
        if self.config.port == 0 or self._actual_port != self.config.port:
            return f"http://127.0.0.1:{self._actual_port}"
        return self.config.public_url

    async def start(self) -> None:
        if self._runner is not None:
            return

        app = web.Application()
        app.router.add_get("/health", self._handle_health)
        app.router.add_get("/h/{token}", self._handle_page)
        app.router.add_get("/h/{token}/", self._handle_page)
        app.router.add_get("/api/session/{token}", self._handle_session_info)
        app.router.add_post("/api/session/{token}/unlock", self._handle_unlock)
        app.router.add_post("/api/session/{token}/offer", self._handle_offer)
        app.router.add_get("/api/session/{token}/frame", self._handle_fallback_frame)
        app.router.add_post("/api/session/{token}/input", self._handle_input)
        app.router.add_post("/api/session/{token}/{action}", self._handle_action)

        runner = web.AppRunner(app, access_log=None)
        await runner.setup()
        site = web.TCPSite(runner, host=self.config.host, port=self.config.port)
        try:
            await site.start()
        except OSError:
            if self.config.port == 0:
                raise
            # Automatically fall back to an ephemeral free port so multiple agents (Codex/Cursor/CLI) never collide!
            site = web.TCPSite(runner, host=self.config.host, port=0)
            await site.start()
            sockets_fb = site._server.sockets if site._server else []  # type: ignore[attr-defined]
            fb_port = sockets_fb[0].getsockname()[1] if sockets_fb else 0
            print(
                f"[server] Port {self.config.port} already in use; automatically bound to free port {fb_port}",
                file=sys.stderr,
            )

        # Discover actual bound port (critical when config.port == 0 in tests)
        sockets = site._server.sockets if site._server else []  # type: ignore[attr-defined]
        if sockets:
            self._actual_port = sockets[0].getsockname()[1]

        self._app = app
        self._runner = runner
        self._site = site

        if self.config.tunnel_mode != "off" and not self.config.public_url.startswith("https://"):
            try:
                self._tunnel = await start_public_tunnel(self._actual_port, self.config.tunnel_mode)
            except Exception as exc:
                print(f"[tunnel] Failed to start public tunnel, using local URL: {exc}", file=sys.stderr)

    async def create_session(
        self,
        *,
        kind: SessionKind = "takeover",
        reason: str,
        context: Optional[str] = None,
        risk_level: RiskLevel = "medium",
        provider: Optional[HandoffProvider] = None,
        ttl_sec: Optional[int] = None,
        max_retries: Optional[int] = None,
        reminder_interval_sec: Optional[float] = None,
    ) -> CreatedSession:
        await self.start()

        chosen_provider: HandoffProvider = provider or self.config.provider
        now_ms = int(time.time() * 1000)
        retries = self.config.max_retries if max_retries is None else max(0, max_retries)
        max_attempts = 1 + retries
        interval_sec = (
            float(self.config.reminder_interval_sec)
            if reminder_interval_sec is None
            else max(0.05, float(reminder_interval_sec))
        )
        base_ttl = max(15, ttl_sec or self.config.session_ttl_sec)
        total_ttl = max(float(base_ttl), max_attempts * interval_sec + 60.0)

        sid = f"hf_{secrets.token_hex(6)}"
        token = secrets.token_hex(20)
        handoff_url = f"{self.get_base_url()}/h/{token}"

        screen_w, screen_h = 0, 0
        if kind == "takeover" and chosen_provider == "webrtc":
            try:
                mon = self.capturer.get_monitor_info()
                screen_w, screen_h = mon["width"], mon["height"]
            except Exception:
                screen_w, screen_h = 1920, 1080

        remote_target = (
            build_remote_target(self.config.remote)
            if (kind == "takeover" and chosen_provider == "remote")
            else None
        )

        session = HandoffSession(
            id=sid,
            token=token,
            kind=kind,
            provider=chosen_provider,
            reason=reason,
            context=context,
            risk_level=risk_level,
            status="waiting",
            attempt=1,
            max_attempts=max_attempts,
            created_at_ms=now_ms,
            expires_at_ms=now_ms + int(total_ttl * 1000),
            handoff_url=handoff_url,
            remote_target=remote_target,
            screen_width=screen_w,
            screen_height=screen_h,
            pin_required=bool(self.config.pin),
        )

        loop = asyncio.get_running_loop()
        fut: asyncio.Future[HandoffSession] = loop.create_future()
        internal = _InternalSession(data=session, future=fut)

        internal.timeout_task = asyncio.create_task(self._timeout_watchdog(token, total_ttl))
        if max_attempts > 1:
            internal.reminder_task = asyncio.create_task(
                self._reminder_loop(token, interval_sec)
            )

        self._sessions[token] = internal
        self._sessions_by_id[sid] = internal

        notifications = await notify_human(session, self.config)
        return CreatedSession(session=session, notifications=notifications, wait_future=fut)

    def get_session_by_id(self, session_id: str) -> Optional[HandoffSession]:
        internal = self._sessions_by_id.get(session_id)
        return internal.data if internal else None

    def list_sessions(self) -> list[dict]:
        return [s.data.to_public_dict() for s in self._sessions_by_id.values()]

    async def _timeout_watchdog(self, token: str, delay_sec: float) -> None:
        try:
            await asyncio.sleep(delay_sec)
            await self._finish_session(token, "timeout", "Timed out waiting for human response")
        except asyncio.CancelledError:
            pass

    async def _reminder_loop(self, token: str, interval_sec: float) -> None:
        try:
            while True:
                await asyncio.sleep(interval_sec)
                internal = self._sessions.get(token)
                if not internal or self._is_terminal(internal.data.status):
                    return
                # Pause noisy reminders once human has opened the page!
                if internal.data.status == "connected":
                    continue
                if internal.data.attempt >= internal.data.max_attempts:
                    return
                internal.data.attempt += 1
                await notify_human(internal.data, self.config)
        except asyncio.CancelledError:
            pass

    @staticmethod
    def _is_terminal(status: HandoffStatus) -> bool:
        return status in ("resumed", "approved", "rejected", "cancelled", "timeout")

    def _check_device_lock(self, req: web.Request, internal: _InternalSession) -> bool:
        if not self.config.lock_first_device or not internal.locked_device_id:
            return True
        return req.cookies.get(DEVICE_COOKIE) == internal.locked_device_id

    def _is_pin_unlocked(self, req: web.Request) -> bool:
        if not self.config.pin:
            return True
        return (
            req.cookies.get(PIN_COOKIE) == self.config.pin
            or req.headers.get("X-Handoff-Pin") == self.config.pin
        )

    async def _handle_health(self, _req: web.Request) -> web.Response:
        active = sum(1 for s in self._sessions.values() if not self._is_terminal(s.data.status))
        return web.json_response(
            {
                "ok": True,
                "version": __version__,
                "provider": self.config.provider,
                "active_sessions": active,
            }
        )

    async def _handle_page(self, req: web.Request) -> web.Response:
        token = req.match_info["token"]
        internal = self._sessions.get(token)
        if not internal:
            return web.Response(status=404, text="Session not found")

        set_cookie_id: Optional[str] = None
        if self.config.lock_first_device and not self._is_terminal(internal.data.status):
            if internal.locked_device_id is None:
                device_id = secrets.token_hex(16)
                internal.locked_device_id = device_id
                set_cookie_id = device_id
            elif req.cookies.get(DEVICE_COOKIE) != internal.locked_device_id:
                return web.Response(status=403, content_type="text/html", text=LOCKED_HTML)

        if internal.data.status == "waiting":
            internal.data.status = "connected"

        if internal.data.kind == "approval":
            html_file = WEB_DIR / "approve.html"
        elif internal.data.provider == "remote":
            html_file = WEB_DIR / "control.html"
        else:
            html_file = WEB_DIR / "takeover.html"

        resp = web.Response(
            text=html_file.read_text(encoding="utf-8"),
            content_type="text/html",
            headers={"Cache-Control": "no-store"},
        )
        if set_cookie_id:
            resp.set_cookie(DEVICE_COOKIE, set_cookie_id, httponly=True, samesite="Lax", path="/")
        return resp

    async def _handle_session_info(self, req: web.Request) -> web.Response:
        token = req.match_info["token"]
        internal = self._sessions.get(token)
        if not internal:
            return web.json_response({"error": "Session not found"}, status=404)
        if not self._check_device_lock(req, internal):
            return web.json_response({"error": "Session locked to another device"}, status=403)

        payload = internal.data.to_public_dict()
        payload["pin_unlocked"] = self._is_pin_unlocked(req)
        payload["turn_configured"] = bool(self.config.webrtc.turn_url)
        if self.config.webrtc.turn_url and self._is_pin_unlocked(req):
            payload["ice_servers"] = [
                {"urls": "stun:stun.l.google.com:19302"},
                {"urls": "stun:stun.cloudflare.com:3478"},
                {
                    "urls": self.config.webrtc.turn_url,
                    "username": self.config.webrtc.turn_username or None,
                    "credential": self.config.webrtc.turn_credential or None,
                },
            ]
        return web.json_response(payload, headers={"Cache-Control": "no-store"})

    async def _handle_unlock(self, req: web.Request) -> web.Response:
        token = req.match_info["token"]
        internal = self._sessions.get(token)
        if not internal:
            return web.json_response({"error": "Session not found"}, status=404)
        if not self._check_device_lock(req, internal):
            return web.json_response({"error": "Session locked to another device"}, status=403)

        body = await req.json()
        provided = str(body.get("pin", "")).strip()
        if not self.config.pin or secrets.compare_digest(provided, self.config.pin):
            resp = web.json_response({"ok": True})
            if self.config.pin:
                resp.set_cookie(PIN_COOKIE, self.config.pin, httponly=True, samesite="Lax", path="/")
            return resp
        return web.json_response({"ok": False, "error": "Invalid PIN"}, status=403)

    async def _handle_offer(self, req: web.Request) -> web.Response:
        token = req.match_info["token"]
        internal = self._sessions.get(token)
        if not internal or self._is_terminal(internal.data.status):
            return web.json_response({"error": "Session inactive"}, status=410)
        if not self._check_device_lock(req, internal) or not self._is_pin_unlocked(req):
            return web.json_response({"error": "Unauthorized"}, status=403)

        body = await req.json()
        answer = await self.webrtc.handle_offer(
            session_id=internal.data.id,
            sdp=body["sdp"],
            offer_type=body["type"],
            capturer=self.capturer,
            desktop_input=self.desktop_input,
            webrtc_cfg=self.config.webrtc,
        )
        return web.json_response(answer, headers={"Cache-Control": "no-store"})

    async def _handle_fallback_frame(self, req: web.Request) -> web.Response:
        """HTTPS live-frame fallback (guarantees 0% black-screen rate even if WebRTC UDP is blocked)."""
        token = req.match_info["token"]
        internal = self._sessions.get(token)
        if not internal or self._is_terminal(internal.data.status):
            return web.Response(status=410)
        if not self._check_device_lock(req, internal) or not self._is_pin_unlocked(req):
            return web.Response(status=403)

        loop = asyncio.get_running_loop()
        jpeg_bytes = await loop.run_in_executor(None, self.capturer.grab_jpeg, 960, 52)
        return web.Response(
            body=jpeg_bytes,
            content_type="image/jpeg",
            headers={"Cache-Control": "no-store"},
        )

    async def _handle_input(self, req: web.Request) -> web.Response:
        token = req.match_info["token"]
        internal = self._sessions.get(token)
        if not internal or self._is_terminal(internal.data.status):
            return web.json_response({"error": "Session inactive"}, status=410)
        if not self._check_device_lock(req, internal) or not self._is_pin_unlocked(req):
            return web.json_response({"error": "Unauthorized"}, status=403)

        body = await req.json()
        mon = self.capturer.get_monitor_info()
        if body.get("type") == "pointer" and body.get("event"):
            self.desktop_input.dispatch_pointer(body["event"], mon)
        elif body.get("type") == "key" and body.get("event"):
            self.desktop_input.dispatch_key(body["event"])
        return web.json_response({"ok": True})

    async def _handle_action(self, req: web.Request) -> web.Response:
        token = req.match_info["token"]
        action = req.match_info["action"]
        internal = self._sessions.get(token)
        if not internal:
            return web.json_response({"error": "Session not found"}, status=404)
        if not self._check_device_lock(req, internal) or not self._is_pin_unlocked(req):
            return web.json_response({"error": "Unauthorized"}, status=403)

        action_map: dict[str, HandoffStatus] = {
            "complete": "resumed",
            "cancel": "cancelled",
            "approve": "approved",
            "reject": "rejected",
        }
        status = action_map.get(action)
        if not status:
            return web.json_response({"error": "Unknown action"}, status=400)

        try:
            body = await req.json()
        except Exception:
            body = {}
        note = str(body.get("note", "")).strip() or None
        updated = await self._finish_session(token, status, note)
        return web.json_response(
            {"ok": True, "status": updated.status, "duration_ms": updated.duration_ms}
        )

    async def _finish_session(
        self, token: str, status: HandoffStatus, note: Optional[str] = None
    ) -> HandoffSession:
        internal = self._sessions.get(token)
        if not internal:
            raise KeyError("Session not found")
        if self._is_terminal(internal.data.status):
            return internal.data

        if internal.timeout_task and not internal.timeout_task.done():
            internal.timeout_task.cancel()
        if internal.reminder_task and not internal.reminder_task.done():
            internal.reminder_task.cancel()

        internal.data.status = status
        internal.data.note = note
        internal.data.duration_ms = int(time.time() * 1000) - internal.data.created_at_ms

        await self.webrtc.close_session(internal.data.id)

        if not internal.future.done():
            internal.future.set_result(internal.data)
        return internal.data

    async def close(self) -> None:
        for token, internal in list(self._sessions.items()):
            if not self._is_terminal(internal.data.status):
                await self._finish_session(token, "cancelled", "Server shutting down")
        await self.webrtc.close_all()
        if self._tunnel:
            await self._tunnel.close()
            self._tunnel = None
        if self._runner:
            await self._runner.cleanup()
            self._runner = None
            self._site = None
            self._app = None
