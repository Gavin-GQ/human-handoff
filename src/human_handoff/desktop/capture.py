from __future__ import annotations

import asyncio
from fractions import Fraction
import io
import time
from typing import Protocol

from aiortc import VideoStreamTrack
from av import VideoFrame
import mss
import numpy as np
from PIL import Image


class ScreenCapturer(Protocol):
    def get_monitor_info(self) -> dict[str, int]: ...
    def grab_jpeg(self, max_width: int = 960, quality: int = 55) -> bytes: ...
    def create_video_track(self, fps: int = 24, max_width: int = 1280) -> VideoStreamTrack: ...


class DesktopScreenCapturer:
    """Cross-platform desktop screen capturer using mss (Windows / macOS / Linux)."""

    def get_monitor_info(self) -> dict[str, int]:
        with mss.MSS() as sct:
            mon = sct.monitors[1] if len(sct.monitors) > 1 else sct.monitors[0]
            return {
                "left": int(mon["left"]),
                "top": int(mon["top"]),
                "width": int(mon["width"]),
                "height": int(mon["height"]),
            }

    def grab_jpeg(self, max_width: int = 960, quality: int = 55) -> bytes:
        mon = self.get_monitor_info()
        with mss.MSS() as sct:
            raw = sct.grab(mon)
        img = Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
        if img.width > max_width:
            ratio = max_width / img.width
            img = img.resize((max_width, max(2, int(img.height * ratio))), Image.Resampling.BILINEAR)
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality, optimize=True)
        return buf.getvalue()

    def create_video_track(self, fps: int = 24, max_width: int = 1280) -> VideoStreamTrack:
        return ScreenVideoTrack(self.get_monitor_info(), fps=fps, max_width=max_width)


class ScreenVideoTrack(VideoStreamTrack):
    """WebRTC video stream track emitting yuv420p frames from the primary display."""

    kind = "video"

    def __init__(self, monitor: dict[str, int], fps: int = 24, max_width: int = 1280):
        super().__init__()
        self.monitor = monitor
        self.fps = max(10, min(60, fps))
        self.frame_interval = 1.0 / self.fps
        src_w = monitor["width"]
        src_h = monitor["height"]
        if src_w > max_width:
            scale = max_width / src_w
            out_w = int(src_w * scale)
            out_h = int(src_h * scale)
        else:
            out_w = src_w
            out_h = src_h
        self.out_w = max(2, out_w - (out_w % 2))
        self.out_h = max(2, out_h - (out_h % 2))
        self._sct = None
        self._start_time: float | None = None
        self._frame_count = 0

    def _grab_frame(self) -> VideoFrame:
        if self._sct is None:
            self._sct = mss.MSS()
        raw = self._sct.grab(self.monitor)
        arr = np.frombuffer(raw.bgra, dtype=np.uint8).reshape((raw.height, raw.width, 4))
        frame = VideoFrame.from_ndarray(arr, format="bgra")
        return frame.reformat(width=self.out_w, height=self.out_h, format="yuv420p")

    async def recv(self) -> VideoFrame:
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

    def stop(self) -> None:
        super().stop()
        if self._sct is not None:
            try:
                self._sct.close()
            except Exception:
                pass
            self._sct = None


class MockScreenCapturer:
    """Headless mock capturer for unit tests and multi-OS CI without a physical display."""

    def __init__(self, width: int = 1280, height: int = 720):
        self.width = width
        self.height = height

    def get_monitor_info(self) -> dict[str, int]:
        return {"left": 0, "top": 0, "width": self.width, "height": self.height}

    def grab_jpeg(self, max_width: int = 960, quality: int = 55) -> bytes:
        w = min(self.width, max_width)
        h = max(2, int(self.height * (w / self.width)))
        img = Image.new("RGB", (w, h), color=(18, 25, 38))
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality)
        return buf.getvalue()

    def create_video_track(self, fps: int = 24, max_width: int = 1280) -> VideoStreamTrack:
        return _MockVideoTrack(fps=fps)


class _MockVideoTrack(VideoStreamTrack):
    kind = "video"

    def __init__(self, fps: int = 24):
        super().__init__()
        self.fps = fps
        self._count = 0

    async def recv(self) -> VideoFrame:
        await asyncio.sleep(1.0 / self.fps)
        self._count += 1
        arr = np.zeros((360, 640, 3), dtype=np.uint8)
        frame = VideoFrame.from_ndarray(arr, format="rgb24").reformat(format="yuv420p")
        frame.pts = int(self._count * (90000 / self.fps))
        frame.time_base = Fraction(1, 90000)
        return frame
