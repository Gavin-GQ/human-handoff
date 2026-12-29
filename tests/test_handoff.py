from __future__ import annotations

import asyncio

import aiohttp
import pytest

from human_handoff.config import AppConfig, NotificationConfig, RemoteConfig
from human_handoff.desktop.capture import MockScreenCapturer
from human_handoff.desktop.input_os import MockDesktopInput
from human_handoff.server import HandoffServer


def make_test_config(**overrides) -> AppConfig:
    cfg = AppConfig(
        provider="webrtc",
        host="127.0.0.1",
        port=0,
        tunnel_mode="off",
        session_ttl_sec=30,
        max_retries=0,
        reminder_interval_sec=10,
        lock_first_device=True,
        pin="",
        notifications=NotificationConfig(),
        remote=RemoteConfig(app="rustdesk", device_id="123 456 789", device_name="Dev-PC"),
    )
    for k, v in overrides.items():
        setattr(cfg, k, v)
    return cfg


@pytest.mark.asyncio
async def test_takeover_https_fallback_and_input_resume():
    capturer = MockScreenCapturer(1280, 720)
    inp = MockDesktopInput()
    server = HandoffServer(make_test_config(), capturer=capturer, desktop_input=inp)
    try:
        created = await server.create_session(kind="takeover", reason="Solve verification", context="https://example.com")
        base = f"http://127.0.0.1:{server.port}"
        token = created.session.token

        async with aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as http:
            # 1. Open takeover H5 page (sets first-device lock cookie)
            async with http.get(f"{base}/h/{token}") as resp:
                assert resp.status == 200
                text = await resp.text()
                assert "Human Handoff" in text

            # 2. Fetch session info (token must never leak)
            async with http.get(f"{base}/api/session/{token}") as resp:
                assert resp.status == 200
                info = await resp.json()
                assert "token" not in info
                assert info["status"] == "connected"

            # 3. Fetch HTTPS live fallback JPEG frame (guarantees 0% black screen)
            async with http.get(f"{base}/api/session/{token}/frame") as resp:
                assert resp.status == 200
                assert resp.content_type == "image/jpeg"
                jpeg = await resp.read()
                assert jpeg[:2] == b"\xff\xd8"  # valid JPEG SOI header

            # 4. Dispatch pointer + F5 key over HTTPS
            async with http.post(
                f"{base}/api/session/{token}/input",
                json={"type": "pointer", "event": {"type": "down", "nx": 0.5, "ny": 0.4, "button": "left"}},
            ) as resp:
                assert resp.status == 200
            async with http.post(
                f"{base}/api/session/{token}/input",
                json={"type": "key", "event": {"type": "key", "key": "F5"}},
            ) as resp:
                assert resp.status == 200

            assert len(inp.pointer_events) == 1
            assert inp.key_events[0]["key"] == "F5"

            # 5. Complete session -> wakes MCP future
            async with http.post(f"{base}/api/session/{token}/complete", json={"note": "done"}) as resp:
                assert resp.status == 200

        final = await created.wait_future
        assert final.status == "resumed"
        assert final.note == "done"
    finally:
        await server.close()


@pytest.mark.asyncio
async def test_first_device_lock_blocks_second_device():
    server = HandoffServer(
        make_test_config(lock_first_device=True),
        capturer=MockScreenCapturer(),
        desktop_input=MockDesktopInput(),
    )
    try:
        created = await server.create_session(kind="approval", reason="Deploy to prod", risk_level="high")
        base = f"http://127.0.0.1:{server.port}"
        token = created.session.token

        async with (
            aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as phone_a,
            aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as phone_b,
        ):
            # First device claims the session
            async with phone_a.get(f"{base}/h/{token}") as resp:
                assert resp.status == 200

            # Second unauthorized device is blocked with 403
            async with phone_b.get(f"{base}/h/{token}") as resp:
                assert resp.status == 403
            async with phone_b.post(f"{base}/api/session/{token}/approve", json={}) as resp:
                assert resp.status == 403

            # Original device approves cleanly
            async with phone_a.post(f"{base}/api/session/{token}/approve", json={"note": "LGTM"}) as resp:
                assert resp.status == 200

        final = await created.wait_future
        assert final.status == "approved"
        assert final.note == "LGTM"
    finally:
        await server.close()


@pytest.mark.asyncio
async def test_optional_pin_gate_protects_session():
    server = HandoffServer(
        make_test_config(pin="2468", lock_first_device=False),
        capturer=MockScreenCapturer(),
        desktop_input=MockDesktopInput(),
    )
    try:
        created = await server.create_session(kind="approval", reason="Delete 100 rows", risk_level="high")
        base = f"http://127.0.0.1:{server.port}"
        token = created.session.token

        async with aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as http:
            # Action rejected before PIN unlock
            async with http.post(f"{base}/api/session/{token}/approve", json={}) as resp:
                assert resp.status == 403

            # Wrong PIN rejected
            async with http.post(f"{base}/api/session/{token}/unlock", json={"pin": "0000"}) as resp:
                assert resp.status == 403

            # Correct PIN unlocks and sets cookie
            async with http.post(f"{base}/api/session/{token}/unlock", json={"pin": "2468"}) as resp:
                assert resp.status == 200

            # Now rejection succeeds
            async with http.post(f"{base}/api/session/{token}/reject", json={"note": "Too risky"}) as resp:
                assert resp.status == 200

        final = await created.wait_future
        assert final.status == "rejected"
        assert final.note == "Too risky"
    finally:
        await server.close()


@pytest.mark.asyncio
async def test_auto_retry_escalates_and_pauses_on_connect():
    server = HandoffServer(
        make_test_config(lock_first_device=False),
        capturer=MockScreenCapturer(),
        desktop_input=MockDesktopInput(),
    )
    try:
        created = await server.create_session(
            kind="takeover",
            provider="remote",
            reason="Missed alert test",
            max_retries=3,
            reminder_interval_sec=0.1,
            ttl_sec=15,
        )
        assert created.session.attempt == 1
        assert created.session.max_attempts == 4
        assert created.session.remote_target is not None
        assert created.session.remote_target.deep_link == "rustdesk://connection/new/123456789"

        # Let at least one reminder fire
        await asyncio.sleep(0.28)
        mid = server.get_session_by_id(created.session.id)
        assert mid is not None and mid.attempt >= 2

        # Human opens link -> status becomes connected, stopping reminders
        base = f"http://127.0.0.1:{server.port}"
        async with aiohttp.ClientSession(cookie_jar=aiohttp.CookieJar(unsafe=True)) as http:
            async with http.get(f"{base}/h/{created.session.token}") as resp:
                assert resp.status == 200
            attempt_at_open = server.get_session_by_id(created.session.id).attempt  # type: ignore[union-attr]
            await asyncio.sleep(0.25)
            assert server.get_session_by_id(created.session.id).attempt == attempt_at_open  # type: ignore[union-attr]

            async with http.post(f"{base}/api/session/{created.session.token}/complete", json={}) as resp:
                assert resp.status == 200

        final = await created.wait_future
        assert final.status == "resumed"
    finally:
        await server.close()


def test_mcp_server_and_cli_import_cleanly():
    import human_handoff.cli as cli
    import human_handoff.mcp_server as mcp_mod

    assert mcp_mod.mcp.name == "human-handoff"
    assert callable(cli.main)
