"""
Windows OS-level mouse and keyboard injector via user32.dll SendInput.
Zero external dependencies, DPI-aware, works across ALL browsers (Edge, Chrome, Firefox) and desktop apps.
"""

import ctypes
from ctypes import wintypes
import sys

IS_WINDOWS = sys.platform == "win32"

if IS_WINDOWS:
    user32 = ctypes.WinDLL("user32", use_last_error=True)

    # Enable Per-Monitor DPI Awareness v2 so screen capture and SendInput coordinates align 1:1
    try:
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except Exception:
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            pass

    INPUT_MOUSE = 0
    INPUT_KEYBOARD = 1

    MOUSEEVENTF_MOVE = 0x0001
    MOUSEEVENTF_LEFTDOWN = 0x0002
    MOUSEEVENTF_LEFTUP = 0x0004
    MOUSEEVENTF_RIGHTDOWN = 0x0008
    MOUSEEVENTF_RIGHTUP = 0x0010
    MOUSEEVENTF_MIDDLEDOWN = 0x0020
    MOUSEEVENTF_MIDDLEUP = 0x0040
    MOUSEEVENTF_WHEEL = 0x0800
    MOUSEEVENTF_ABSOLUTE = 0x8000

    KEYEVENTF_KEYUP = 0x0002
    KEYEVENTF_UNICODE = 0x0004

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

    VK_MAP = {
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

    def _send_inputs(items):
        arr = (INPUT * len(items))(*items)
        user32.SendInput(len(items), arr, ctypes.sizeof(INPUT))

    def _norm_to_abs(nx: float, ny: float):
        x = max(0.0, min(1.0, float(nx)))
        y = max(0.0, min(1.0, float(ny)))
        return int(round(x * 65535)), int(round(y * 65535))


def dispatch_pointer(event: dict):
    if not IS_WINDOWS:
        return
    etype = event.get("type")
    nx = event.get("nx", 0.5)
    ny = event.get("ny", 0.5)
    button = event.get("button", "left")

    if etype == "wheel":
        delta_y = int(event.get("deltaY", 0))
        # Positive deltaY from browser means scroll down -> negative wheel delta in Windows
        wheel_amount = -delta_y
        inp = INPUT(
            type=INPUT_MOUSE,
            mi=MOUSEINPUT(0, 0, wheel_amount & 0xFFFFFFFF, MOUSEEVENTF_WHEEL, 0, 0),
        )
        _send_inputs([inp])
        return

    ax, ay = _norm_to_abs(nx, ny)
    if etype == "move":
        inp = INPUT(
            type=INPUT_MOUSE,
            mi=MOUSEINPUT(ax, ay, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0, 0),
        )
        _send_inputs([inp])
    elif etype == "down":
        flag = MOUSEEVENTF_LEFTDOWN
        if button == "right":
            flag = MOUSEEVENTF_RIGHTDOWN
        elif button == "middle":
            flag = MOUSEEVENTF_MIDDLEDOWN
        move_inp = INPUT(
            type=INPUT_MOUSE,
            mi=MOUSEINPUT(ax, ay, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0, 0),
        )
        down_inp = INPUT(
            type=INPUT_MOUSE,
            mi=MOUSEINPUT(ax, ay, 0, flag | MOUSEEVENTF_ABSOLUTE, 0, 0),
        )
        _send_inputs([move_inp, down_inp])
    elif etype == "up":
        flag = MOUSEEVENTF_LEFTUP
        if button == "right":
            flag = MOUSEEVENTF_RIGHTUP
        elif button == "middle":
            flag = MOUSEEVENTF_MIDDLEUP
        move_inp = INPUT(
            type=INPUT_MOUSE,
            mi=MOUSEINPUT(ax, ay, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0, 0),
        )
        up_inp = INPUT(
            type=INPUT_MOUSE,
            mi=MOUSEINPUT(ax, ay, 0, flag | MOUSEEVENTF_ABSOLUTE, 0, 0),
        )
        _send_inputs([move_inp, up_inp])


def dispatch_key(event: dict):
    if not IS_WINDOWS:
        return
    etype = event.get("type")
    if etype == "text":
        text = str(event.get("text", ""))
        items = []
        for ch in text:
            code = ord(ch)
            items.append(INPUT(type=INPUT_KEYBOARD, ki=KEYBDINPUT(0, code, KEYEVENTF_UNICODE, 0, 0)))
            items.append(
                INPUT(
                    type=INPUT_KEYBOARD,
                    ki=KEYBDINPUT(0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, 0, 0),
                )
            )
        if items:
            _send_inputs(items)
    elif etype == "key":
        key_name = str(event.get("key", ""))
        vk = VK_MAP.get(key_name)
        if vk:
            _send_inputs(
                [
                    INPUT(type=INPUT_KEYBOARD, ki=KEYBDINPUT(vk, 0, 0, 0, 0)),
                    INPUT(type=INPUT_KEYBOARD, ki=KEYBDINPUT(vk, 0, KEYEVENTF_KEYUP, 0, 0)),
                ]
            )
