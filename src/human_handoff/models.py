from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Literal, Optional

HandoffProvider = Literal["webrtc", "remote"]
RemoteAppKind = Literal["rustdesk", "todesk", "anydesk", "moonlight", "custom"]
SessionKind = Literal["takeover", "approval"]
RiskLevel = Literal["low", "medium", "high"]
HandoffStatus = Literal[
    "waiting",
    "connected",
    "resumed",
    "approved",
    "rejected",
    "cancelled",
    "timeout",
]


@dataclass
class RemoteTargetInfo:
    app: RemoteAppKind
    app_label: str
    device_id: str
    device_name: str
    deep_link: str


@dataclass
class NotifyResult:
    channel: str
    ok: bool
    error: Optional[str] = None


@dataclass
class HandoffSession:
    id: str
    token: str
    kind: SessionKind
    provider: HandoffProvider
    reason: str
    context: Optional[str]
    risk_level: RiskLevel
    status: HandoffStatus
    attempt: int
    max_attempts: int
    created_at_ms: int
    expires_at_ms: int
    handoff_url: str
    remote_target: Optional[RemoteTargetInfo]
    screen_width: int
    screen_height: int
    pin_required: bool
    note: Optional[str] = None
    duration_ms: Optional[int] = None

    def to_public_dict(self) -> dict:
        data = asdict(self)
        data.pop("token", None)
        return data
