from __future__ import annotations

import asyncio
import json
import time

from aiortc import RTCConfiguration, RTCIceServer, RTCPeerConnection, RTCSessionDescription

from .config import WebRtcConfig
from .desktop.capture import ScreenCapturer
from .desktop.input_os import DesktopInput


class WebRtcManager:
    """Manages active WebRTC peer connections per handoff session."""

    def __init__(self) -> None:
        self._pcs: dict[str, set[RTCPeerConnection]] = {}

    async def handle_offer(
        self,
        session_id: str,
        sdp: str,
        offer_type: str,
        capturer: ScreenCapturer,
        desktop_input: DesktopInput,
        webrtc_cfg: WebRtcConfig,
    ) -> dict:
        ice_servers = [
            RTCIceServer(urls=["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"])
        ]
        if webrtc_cfg.turn_url:
            ice_servers.append(
                RTCIceServer(
                    urls=[webrtc_cfg.turn_url],
                    username=webrtc_cfg.turn_username or None,
                    credential=webrtc_cfg.turn_credential or None,
                )
            )

        pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=ice_servers))
        self._pcs.setdefault(session_id, set()).add(pc)

        monitor = capturer.get_monitor_info()
        track = capturer.create_video_track(fps=webrtc_cfg.fps)
        pc.addTrack(track)

        @pc.on("datachannel")
        def on_datachannel(channel):
            @channel.on("message")
            def on_message(message):
                try:
                    data = json.loads(message)
                    if data.get("type") == "pointer" and data.get("event"):
                        desktop_input.dispatch_pointer(data["event"], monitor)
                    elif data.get("type") == "key" and data.get("event"):
                        desktop_input.dispatch_key(data["event"])
                except Exception:
                    pass

        @pc.on("connectionstatechange")
        async def on_state():
            if pc.connectionState in ("failed", "closed", "disconnected"):
                track.stop()
                await pc.close()
                bucket = self._pcs.get(session_id)
                if bucket:
                    bucket.discard(pc)

        await pc.setRemoteDescription(RTCSessionDescription(sdp=sdp, type=offer_type))
        answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)

        # Wait briefly for non-trickle ICE gathering
        deadline = time.monotonic() + 2.5
        while pc.iceGatheringState != "complete" and time.monotonic() < deadline:
            await asyncio.sleep(0.05)

        return {
            "sdp": pc.localDescription.sdp,
            "type": pc.localDescription.type,
            "screen": {"width": monitor["width"], "height": monitor["height"]},
        }

    async def close_session(self, session_id: str) -> None:
        bucket = self._pcs.pop(session_id, None)
        if not bucket:
            return
        await asyncio.gather(*(pc.close() for pc in list(bucket)), return_exceptions=True)

    async def close_all(self) -> None:
        all_pcs = [pc for bucket in self._pcs.values() for pc in bucket]
        self._pcs.clear()
        if all_pcs:
            await asyncio.gather(*(pc.close() for pc in all_pcs), return_exceptions=True)
