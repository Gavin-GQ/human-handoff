"""
Cross-platform OS-level mouse and keyboard injector.
- Windows: native user32.dll SendInput (Per-Monitor DPI v2 aware, Unicode support)
- macOS / Linux: pynput mouse & keyboard controllers mapped to primary display geometry
"""

from __future__ import annotations

import ctypes
import sys
from typing import Protocol


class DesktopInput(Protocol):
    def dispatch_pointer(self, event: dict, monitor: dict[str, int]) -> None: ...
    def dispatch_key(self, event: dict) -> None: ...


def get_os_permission_hint() -> str | None:
    if sys.platform == "darwin":
        return (
            "macOS requires Accessibility & Screen Recording permissions for your terminal/IDE "
            "(System Settings -> Privacy & Security -> Accessibility & Screen Recording)."
        )
    if sys.platform.startswith("linux"):
        return "Linux requires an active X11/XWayland session (DISPLAY env var) for desktop control."
    return None


class WindowsDesktopInput:
    """Native Windows SendInput backend (zero external dependencies, DPI-aware)."""

    def __init__(self) -> None:
        from ctypes import wintypes

        self.user32 = ctypes.WinDLL("user32", use_last_error=True)
        try:
            self.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        except Exception:
            try:
                ctypes.windll.shcore.SetProcessDpiAwareness(2)
            except Exception:
                pass

        ULONG_PTR = ctypes.c_uint64 if ctypes.sizeof(ctypes.c_void_p) == 8 else ctypes.c_uint32

        class MOUSEINPUT(ctypes.Structure):
            _fields_ = [
                ("dx", wintypes.LONG),
                ("dy", wintypes.LONG),
                ("mouseData", wintypes.DWORD),
                ("dwFlags", wintypes.DWORD),
                ("time", wintypes.DWORD),
                ("dwExtraInfo", ULONG_PTR),
            ]

        class KEYBDINPUT(ctypes.Structure):
            _fields_ = [
                ("wVk", wintypes.WORD),
                ("wScan", wintypes.WORD),
                ("dwFlags", wintypes.DWORD),
                ("time", wintypes.DWORD),
                ("dwExtraInfo", ULONG_PTR),
            ]

        class HARDWAREINPUT(ctypes.Structure):
            _fields_ = [
                ("uMsg", wintypes.DWORD),
                ("wParamL", wintypes.WORD),
                ("wParamH", wintypes.WORD),
            ]

        class _INPUT_UNION(ctypes.Union):
            _fields_ = [
                ("mi", MOUSEINPUT),
                ("ki", KEYBDINPUT),
                ("hi", HARDWAREINPUT),
            ]

        class INPUT(ctypes.Structure):
            _anonymous_ = ("_u",)
            _fields_ = [
                ("type", wintypes.DWORD),
                ("_u", _INPUT_UNION),
            ]

        self.MOUSEINPUT = MOUSEINPUT
        self.KEYBDINPUT = KEYBDINPUT
        self.INPUT = INPUT
        self.VK_MAP = {
            "Enter": 0x0D,
            "Backspace": 0x08,
            "Tab": 0x09,
            "Escape": 0x1B,
            "ArrowLeft": 0x25,
            "ArrowUp": 0x26,
            "ArrowRight": 0x27,
            "ArrowDown": 0x28,
            "Delete": 0x2E,
            "F5": 0x74,
            " ": 0x20,
        }

    def _send(self, items: list) -> None:
        arr = (self.INPUT * len(items))(*items)
        self.user32.SendInput(len(items), arr, ctypes.sizeof(self.INPUT))

    @staticmethod
    def _norm_to_abs(nx: float, ny: float) -> tuple[int, int]:
        x = max(0.0, min(1.0, float(nx)))
        y = max(0.0, min(1.0, float(ny)))
        return int(round(x * 65535)), int(round(y * 65535))

    def dispatch_pointer(self, event: dict, monitor: dict[str, int]) -> None:
        etype = event.get("type")
        nx = event.get("nx", 0.5)
        ny = event.get("ny", 0.5)
        button = event.get("button", "left")

        if etype == "wheel":
            wheel_amount = -int(event.get("deltaY", 0))
            inp = self.INPUT(
                type=0,
                mi=self.MOUSEINPUT(0, 0, wheel_amount & 0xFFFFFFFF, 0x0800, 0, 0),
            )
            self._send([inp])
            return

        ax, ay = self._norm_to_abs(nx, ny)
        if etype == "move":
            self._send([self.INPUT(type=0, mi=self.MOUSEINPUT(ax, ay, 0, 0x0001 | 0x8000, 0, 0))])
        elif etype == "down":
            flag = 0x0008 if button == "right" else 0x0020 if button == "middle" else 0x0002
            self._send(
                [
                    self.INPUT(type=0, mi=self.MOUSEINPUT(ax, ay, 0, 0x0001 | 0x8000, 0, 0)),
                    self.INPUT(type=0, mi=self.MOUSEINPUT(ax, ay, 0, flag | 0x8000, 0, 0)),
                ]
            )
        elif etype == "up":
            flag = 0x0010 if button == "right" else 0x0040 if button == "middle" else 0x0004
            self._send(
                [
                    self.INPUT(type=0, mi=self.MOUSEINPUT(ax, ay, 0, 0x0001 | 0x8000, 0, 0)),
                    self.INPUT(type=0, mi=self.MOUSEINPUT(ax, ay, 0, flag | 0x8000, 0, 0)),
                ]
            )

    def dispatch_key(self, event: dict) -> None:
        etype = event.get("type")
        if etype == "text":
            text = str(event.get("text", ""))
            items = []
            for ch in text:
                code = ord(ch)
                items.append(self.INPUT(type=1, ki=self.KEYBDINPUT(0, code, 0x0004, 0, 0)))
                items.append(self.INPUT(type=1, ki=self.KEYBDINPUT(0, code, 0x0004 | 0x0002, 0, 0)))
            if items:
                self._send(items)
        elif etype == "key":
            vk = self.VK_MAP.get(str(event.get("key", "")))
            if vk:
                self._send(
                    [
                        self.INPUT(type=1, ki=self.KEYBDINPUT(vk, 0, 0, 0, 0)),
                        self.INPUT(type=1, ki=self.KEYBDINPUT(vk, 0, 0x0002, 0, 0)),
                    ]
                )


class PynputDesktopInput:
    """Cross-platform macOS & Linux input backend via pynput (lazy-initialized)."""

    def __init__(self) -> None:
        self._mouse = None
        self._keyboard = None
        self._button_map = None
        self._key_map = None

    def _ensure_init(self) -> None:
        if self._mouse is not None:
            return
        from pynput.keyboard import Controller as KeyController, Key
        from pynput.mouse import Button, Controller as MouseController

        self._mouse = MouseController()
        self._keyboard = KeyController()
        self._button_map = {
            "left": Button.left,
            "right": Button.right,
            "middle": Button.middle,
        }
        self._key_map = {
            "Enter": Key.enter,
            "Backspace": Key.backspace,
            "Tab": Key.tab,
            "Escape": Key.esc,
            "ArrowLeft": Key.left,
            "ArrowUp": Key.up,
            "ArrowRight": Key.right,
            "ArrowDown": Key.down,
            "Delete": Key.delete,
            "F5": Key.f5,
            " ": Key.space,
        }

    def dispatch_pointer(self, event: dict, monitor: dict[str, int]) -> None:
        self._ensure_init()
        assert self._mouse is not None and self._button_map is not None
        etype = event.get("type")

        if etype == "wheel":
            delta_y = int(event.get("deltaY", 0))
            steps = max(-10, min(10, -round(delta_y / 40) or (-1 if delta_y > 0 else 1)))
            self._mouse.scroll(0, steps)
            return

        nx = max(0.0, min(1.0, float(event.get("nx", 0.5))))
        ny = max(0.0, min(1.0, float(event.get("ny", 0.5))))
        px = int(monitor.get("left", 0) + nx * monitor.get("width", 1920))
        py = int(monitor.get("top", 0) + ny * monitor.get("height", 1080))
        btn = self._button_map.get(event.get("button", "left"), self._button_map["left"])

        self._mouse.position = (px, py)
        if etype == "down":
            self._mouse.press(btn)
        elif etype == "up":
            self._mouse.release(btn)

    def dispatch_key(self, event: dict) -> None:
        self._ensure_init()
        assert self._keyboard is not None and self._key_map is not None
        etype = event.get("type")
        if etype == "text":
            text = str(event.get("text", ""))
            if text:
                self._keyboard.type(text)
        elif etype == "key":
            key_obj = self._key_map.get(str(event.get("key", "")))
            if key_obj is not None:
                self._keyboard.press(key_obj)
                self._keyboard.release(key_obj)


class MockDesktopInput:
    """In-memory input recorder for unit tests & headless CI."""

    def __init__(self) -> None:
        self.pointer_events: list[dict] = []
        self.key_events: list[dict] = []

    def dispatch_pointer(self, event: dict, monitor: dict[str, int]) -> None:
        self.pointer_events.append(event)

    def dispatch_key(self, event: dict) -> None:
        self.key_events.append(event)


def create_desktop_input() -> DesktopInput:
    if sys.platform == "win32":
        return WindowsDesktopInput()
    return PynputDesktopInput()
