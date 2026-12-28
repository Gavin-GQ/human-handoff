"""
System-level WebRTC Desktop Streaming + OS Input Sidecar for Human Handoff (Stage 2 / Direction B).
Captures the primary monitor at 24-30fps via mss, streams H.264/VP8 over WebRTC,
and injects real OS-level mouse/keyboard events via Windows SendInput.
"""

import argparse
import asyncio
from fractions import Fraction
import json
import time
from aiohttp import web
from aiortc import RTCConfiguration, RTCIceServer, RTCPeerConnection, RTCSessionDescription, VideoStreamTrack
from av import VideoFrame
import mss
import numpy as np

from win_input import dispatch_key, dispatch_pointer

pcs: set[RTCPeerConnection] = set()


def get_primary_monitor():
    with mss.MSS() as sct:
        # monitors[1] is the primary monitor (monitors[0] is the combined virtual screen)
        mon = sct.monitors[1] if len(sct.monitors) > 1 else sct.monitors[0]
        return dict(mon)


class ScreenVideoTrack(VideoStreamTrack):
    """Captures the primary desktop screen and yields yuv420p VideoFrames at target FPS."""

    kind = "video"

    def __init__(self, fps: int = 24, max_width: int = 1280):
        super().__init__()
        self.fps = max(10, min(60, fps))
        self.frame_interval = 1.0 / self.fps
        self.monitor = get_primary_monitor()
        src_w = self.monitor["width"]
        src_h = self.monitor["height"]
        if src_w > max_width:
            scale = max_width / src_w
            out_w = int(src_w * scale)
            out_h = int(src_h * scale)
        else:
            out_w = src_w
            out_h = src_h
        # Video encoders require even dimensions
        self.out_w = out_w - (out_w % 2)
        self.out_h = out_h - (out_h % 2)
        self._sct = None
        self._start_time = None
        self._frame_count = 0

    def _grab_frame(self):
        if self._sct is None:
            self._sct = mss.MSS()
        raw = self._sct.grab(self.monitor)
        arr = np.frombuffer(raw.bgra, dtype=np.uint8).reshape((raw.height, raw.width, 4))
        frame = VideoFrame.from_ndarray(arr, format="bgra")
        return frame.reformat(width=self.out_w, height=self.out_h, format="yuv420p")

    async def recv(self):
        if self._start_time is None:
            self._start_time = time.monotonic()
            self._frame_count = 0
        else:
            self._frame_count += 1
            target = self._start_time + self._frame_count * self.frame_interval
            wait = target - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)

        loop = asyncio.get_running_loop()
        frame = await loop.run_in_executor(None, self._grab_frame)
        frame.pts = int(self._frame_count * (90000 / self.fps))
        frame.time_base = Fraction(1, 90000)
        return frame

    def stop(self):
        super().stop()
        if self._sct is not None:
            try:
                self._sct.close()
            except Exception:
                pass
            self._sct = None


async def handle_health(_request: web.Request):
    mon = get_primary_monitor()
    return web.json_response({"ok": True, "screen": {"width": mon["width"], "height": mon["height"]}})


async def handle_input(request: web.Request):
    try:
        payload = await request.json()
        if payload.get("type") == "pointer" and payload.get("event"):
            dispatch_pointer(payload["event"])
        elif payload.get("type") == "key" and payload.get("event"):
            dispatch_key(payload["event"])
        return web.json_response({"ok": True})
    except Exception as exc:
        return web.json_response({"ok": False, "error": str(exc)}, status=400)


async def handle_offer(request: web.Request):
    params = await request.json()
    offer = RTCSessionDescription(sdp=params["sdp"], type=params["type"])
    fps = int(params.get("fps", 24))

    ice_servers = [RTCIceServer(urls=["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"])]
    for srv in params.get("iceServers") or []:
        urls = srv.get("urls")
        if urls:
            ice_servers.append(
                RTCIceServer(
                    urls=urls,
                    username=srv.get("username"),
                    credential=srv.get("credential"),
                )
            )

    pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=ice_servers))
    pcs.add(pc)
    track = ScreenVideoTrack(fps=fps)
    pc.addTrack(track)

    @pc.on("datachannel")
    def on_datachannel(channel):
        @channel.on("message")
        def on_message(message):
            try:
                data = json.loads(message)
                if data.get("type") == "pointer" and data.get("event"):
                    dispatch_pointer(data["event"])
                elif data.get("type") == "key" and data.get("event"):
                    dispatch_key(data["event"])
            except Exception:
                pass

    @pc.on("connectionstatechange")
    async def on_connectionstatechange():
        if pc.connectionState in ("failed", "closed", "disconnected"):
            track.stop()
            await pc.close()
            pcs.discard(pc)

    await pc.setRemoteDescription(offer)
    answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)

    # Wait briefly for ICE gathering so non-trickle SDP includes host + srflx/relay candidates
    deadline = time.monotonic() + 3.0
    while pc.iceGatheringState != "complete" and time.monotonic() < deadline:
        await asyncio.sleep(0.05)

    mon = get_primary_monitor()
    return web.json_response(
        {
            "sdp": pc.localDescription.sdp,
            "type": pc.localDescription.type,
            "screen": {"width": mon["width"], "height": mon["height"]},
        }
    )


async def handle_stop(_request: web.Request):
    coros = [pc.close() for pc in list(pcs)]
    pcs.clear()
    if coros:
        await asyncio.gather(*coros, return_exceptions=True)
    return web.json_response({"ok": True})


async def on_shutdown(_app: web.Application):
    coros = [pc.close() for pc in list(pcs)]
    pcs.clear()
    if coros:
        await asyncio.gather(*coros, return_exceptions=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=3848)
    args = parser.parse_args()

    app = web.Application()
    app.router.add_get("/health", handle_health)
    app.router.add_post("/offer", handle_offer)
    app.router.add_post("/input", handle_input)
    app.router.add_post("/stop", handle_stop)
    app.on_shutdown.append(on_shutdown)

    web.run_app(app, host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
