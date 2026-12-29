from __future__ import annotations

from dataclasses import dataclass, field
import os
from pathlib import Path
import socket
from urllib.parse import quote

from dotenv import load_dotenv

from .models import HandoffProvider, RemoteAppKind, RemoteTargetInfo

TunnelMode = str  # "auto" | "cloudflared" | "localhost-run" | "off"


@dataclass
class NotificationConfig:
    discord_webhook_url: str = ""
    slack_webhook_url: str = ""
    telegram_bot_token: str = ""
    telegram_chat_id: str = ""
    ntfy_url: str = ""
    ntfy_token: str = ""
    bark_url: str = ""
    feishu_webhook_url: str = ""
    wecom_webhook_url: str = ""
    generic_webhook_url: str = ""


@dataclass
class RemoteConfig:
    app: RemoteAppKind = "rustdesk"
    device_id: str = ""
    device_name: str = ""
    custom_deep_link: str = ""


@dataclass
class WebRtcConfig:
    fps: int = 24
    turn_url: str = ""
    turn_username: str = ""
    turn_credential: str = ""


@dataclass
class AppConfig:
    provider: HandoffProvider = "webrtc"
    host: str = "0.0.0.0"
    port: int = 3847
    public_url: str = ""
    tunnel_mode: TunnelMode = "auto"
    session_ttl_sec: int = 180
    max_retries: int = 4
    reminder_interval_sec: int = 120
    lock_first_device: bool = True
    pin: str = ""
    remote: RemoteConfig = field(default_factory=RemoteConfig)
    webrtc: WebRtcConfig = field(default_factory=WebRtcConfig)
    notifications: NotificationConfig = field(default_factory=NotificationConfig)


def get_default_env_path() -> Path:
    pkg_root = Path(__file__).resolve().parents[2]
    local_env = pkg_root / ".env"
    if local_env.exists():
        return local_env
    home_env = Path.home() / ".human-handoff" / ".env"
    if home_env.exists():
        return home_env
    return local_env


def load_env_files() -> None:
    explicit = os.environ.get("HUMAN_HANDOFF_ENV", "").strip()
    if explicit and Path(explicit).exists():
        load_dotenv(explicit, override=False)
        return

    candidates = [
        Path(__file__).resolve().parents[2] / ".env",
        Path.home() / ".human-handoff" / ".env",
        Path.cwd() / ".env",
    ]
    for path in candidates:
        if path.exists():
            load_dotenv(path, override=False)


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127.") and not ip.startswith("100.") and not ip.startswith("198.18."):
                return ip
    except Exception:
        pass
    return "127.0.0.1"


def build_remote_target(remote: RemoteConfig) -> RemoteTargetInfo:
    clean_id = "".join(remote.device_id.split())
    labels: dict[RemoteAppKind, str] = {
        "rustdesk": "RustDesk",
        "todesk": "ToDesk",
        "anydesk": "AnyDesk",
        "moonlight": "Moonlight",
        "custom": "Remote Desktop",
    }
    deep_link = remote.custom_deep_link
    if not deep_link and clean_id:
        if remote.app == "rustdesk":
            deep_link = f"rustdesk://connection/new/{quote(clean_id)}"
        elif remote.app == "anydesk":
            deep_link = f"anydesk:{quote(clean_id)}"
        elif remote.app == "todesk":
            deep_link = "todesk://"
        elif remote.app == "moonlight":
            deep_link = "moonlight://"
    elif not deep_link and remote.app == "rustdesk":
        deep_link = "rustdesk://"

    return RemoteTargetInfo(
        app=remote.app,
        app_label=labels.get(remote.app, "Remote Desktop"),
        device_id=remote.device_id,
        device_name=remote.device_name or socket.gethostname(),
        deep_link=deep_link,
    )


def load_config() -> AppConfig:
    load_env_files()

    port = int(os.environ.get("HANDOFF_PORT") or 3847)
    host = (os.environ.get("HANDOFF_HOST") or "0.0.0.0").strip()
    raw_public = (os.environ.get("HANDOFF_PUBLIC_URL") or "").strip().rstrip("/")
    public_url = raw_public or f"http://{get_lan_ip()}:{port}"

    raw_tunnel = (os.environ.get("HANDOFF_TUNNEL") or "auto").strip().lower()
    tunnel_mode = raw_tunnel if raw_tunnel in ("auto", "cloudflared", "localhost-run", "off") else "auto"

    raw_provider = (os.environ.get("HANDOFF_PROVIDER") or "webrtc").strip().lower()
    provider: HandoffProvider = "remote" if raw_provider == "remote" else "webrtc"

    raw_app = (os.environ.get("REMOTE_APP") or "rustdesk").strip().lower()
    app: RemoteAppKind = (
        raw_app if raw_app in ("rustdesk", "todesk", "anydesk", "moonlight", "custom") else "rustdesk"
    )  # type: ignore[assignment]

    lock_raw = (os.environ.get("HANDOFF_LOCK_FIRST_DEVICE") or "true").strip().lower()
    lock_first_device = lock_raw not in ("0", "false", "no", "off")

    return AppConfig(
        provider=provider,
        host=host,
        port=port,
        public_url=public_url,
        tunnel_mode=tunnel_mode,
        session_ttl_sec=max(30, int(os.environ.get("HANDOFF_SESSION_TTL_SEC") or 180)),
        max_retries=max(0, min(20, int(os.environ.get("HANDOFF_MAX_RETRIES") or 4))),
        reminder_interval_sec=max(10, int(os.environ.get("HANDOFF_REMINDER_INTERVAL_SEC") or 120)),
        lock_first_device=lock_first_device,
        pin=(os.environ.get("HANDOFF_PIN") or "").strip(),
        remote=RemoteConfig(
            app=app,
            device_id=(os.environ.get("REMOTE_DEVICE_ID") or "").strip(),
            device_name=(os.environ.get("REMOTE_DEVICE_NAME") or socket.gethostname()).strip(),
            custom_deep_link=(os.environ.get("REMOTE_DEEP_LINK") or "").strip(),
        ),
        webrtc=WebRtcConfig(
            fps=max(10, min(60, int(os.environ.get("WEBRTC_FPS") or 24))),
            turn_url=(os.environ.get("WEBRTC_TURN_URL") or "").strip(),
            turn_username=(os.environ.get("WEBRTC_TURN_USERNAME") or "").strip(),
            turn_credential=(os.environ.get("WEBRTC_TURN_CREDENTIAL") or "").strip(),
        ),
        notifications=NotificationConfig(
            discord_webhook_url=(os.environ.get("DISCORD_WEBHOOK_URL") or "").strip(),
            slack_webhook_url=(os.environ.get("SLACK_WEBHOOK_URL") or "").strip(),
            telegram_bot_token=(os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip(),
            telegram_chat_id=(os.environ.get("TELEGRAM_CHAT_ID") or "").strip(),
            ntfy_url=(os.environ.get("NTFY_URL") or "").strip().rstrip("/"),
            ntfy_token=(os.environ.get("NTFY_TOKEN") or "").strip(),
            bark_url=(os.environ.get("BARK_URL") or "").strip().rstrip("/"),
            feishu_webhook_url=(os.environ.get("FEISHU_WEBHOOK_URL") or "").strip(),
            wecom_webhook_url=(os.environ.get("WECOM_WEBHOOK_URL") or "").strip(),
            generic_webhook_url=(os.environ.get("GENERIC_WEBHOOK_URL") or "").strip(),
        ),
    )
