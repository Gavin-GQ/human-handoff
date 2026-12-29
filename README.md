# Human Handoff

**Local-First Human-in-the-Loop MCP for AI Agents** — 1-tap mobile approvals & zero-install browser screen takeover for Codex, Claude Code, Cursor, and local agents.

[中文文档 (Chinese Docs)](./README.zh-CN.md)

---

## Why Human Handoff?

You kick off an autonomous AI agent task and walk away. Twenty minutes later you come back only to find it stalled on step 1 — waiting on a CAPTCHA, QR code login, 2FA prompt, or a high-risk confirmation.

**Human Handoff** gives your local AI agents a direct pager to your phone and smartwatch:

1. **Instant Mobile & Watch Alerts (< 2s)** — Push via **Discord, Slack, Telegram, ntfy, Bark, Feishu, WeCom, or Webhook**.
2. **Two First-Class MCP Tools**:
   - `request_human_approval`: 1-tap **Approve / Reject** card (4KB, no video) before payments, emails, deletions, or deploys.
   - `request_human_handoff`: **Zero-install mobile browser screen takeover** (WebRTC desktop video + OS-level real mouse/keyboard) — works with **any browser** (Chrome, Edge, Firefox, Safari) and **any desktop app** on **Windows, macOS, and Linux**.
3. **Zero Black-Screen Guarantee** — If carrier 5G CGNAT or strict corporate firewalls block WebRTC UDP, the mobile UI automatically switches to a **live HTTPS frame stream after 5 seconds** with full touch, pinch-to-zoom, precision cursor, scroll rail, keyboard, and F5 refresh support.
4. **Escalating Reminders When You Miss the First Alert** — Automatically re-notifies up to 5 times with elevated urgency, then goes silent the instant you open the link.

---

## Architecture & Privacy (100% Local-First)

```mermaid
flowchart LR
    Agent["AI Agent<br/>(Codex / Claude Code / Cursor)"] -- "MCP (stdio)" --> Core["human-handoff (Local Python)"]
    Core --> Notify["Discord / Slack / Telegram / ntfy"]
    Core --> Tunnel["HTTPS Tunnel (cloudflared HTTP/2)"]
    Notify -- "One-Time Link" --> Phone["Phone / Smartwatch"]
    Phone -- "HTTPS + WebRTC / HTTPS Fallback" --> Tunnel
    Tunnel --> Core
```

- **No central SaaS backend**: Nothing is stored on third-party servers. Video frames and inputs stream directly between your machine and your phone over TLS/DTLS.
- **One-time 20-byte cryptographic tokens** with automatic expiration and instant teardown on completion.
- **First-device cookie lock** (enabled by default): once your phone opens the link, any second device attempting to open the same URL receives `HTTP 403 Locked`.
- **Optional 4-digit PIN gate** (`HANDOFF_PIN`) for extra security on shared networks.

---

## Quick Start (3 Minutes)

### 1. Install (Single Python Runtime)

Requires **Python 3.10+**:

```bash
git clone https://github.com/Gavin-GQ/human-handoff.git
cd human-handoff
python -m venv .venv

# Windows
.venv\Scripts\python.exe -m pip install -e .
# macOS / Linux
.venv/bin/python -m pip install -e .
```

*(Recommended for fastest global HTTPS tunnels: install `cloudflared` via `brew install cloudflared` on macOS or `winget install --id Cloudflare.cloudflared` on Windows.)*

### 2. Run the Interactive Setup Wizard

```bash
# Windows
.venv\Scripts\human-handoff.exe setup
# macOS / Linux
.venv/bin/human-handoff setup
```

This configures your preferred push channel (**Discord / Slack / Telegram / ntfy**), optional PIN & TURN relay, and prints exact copy-paste MCP commands for **Codex**, **Claude Code**, and **Cursor**.

### 3. Test Live on Your Phone

```bash
# Test 1-tap Approval Card
human-handoff test --mode approval "Deploy v1.0.0 to production?"

# Test Zero-Install Mobile Screen Takeover
human-handoff test --mode takeover "Complete login verification on my desktop"
```

---

## Connecting to AI Agents

### Codex CLI

```bash
codex mcp add human-handoff -- /path/to/.venv/bin/python -m human_handoff.cli mcp
```

In `~/.codex/config.toml`, add a longer wait timeout so Codex patiently waits while you respond (including escalation retries):

```toml
[mcp_servers.human-handoff]
tool_timeout_sec = 900
```

### Claude Code

```bash
claude mcp add human-handoff -- /path/to/.venv/bin/python -m human_handoff.cli mcp
```

### Cursor / Claude Desktop (`mcp.json`)

```json
{
  "mcpServers": {
    "human-handoff": {
      "command": "/path/to/.venv/bin/python",
      "args": ["-m", "human_handoff.cli", "mcp"]
    }
  }
}
```

### Recommended Agent Prompt / `AGENTS.md` Rule

```markdown
## Human-in-the-Loop Rules
- When encountering a CAPTCHA, QR code login, 2FA prompt, or complex UI blocker, call `request_human_handoff` immediately and wait for `status == "resumed"`.
- Before high-risk actions (payments, sending external emails/messages, deleting data, production deploys), call `request_human_approval` and proceed only if `status == "approved"`.
```

---

## Optional: Free TURN Relay for 60fps Over Strict 5G CGNAT

Even without a TURN server, Human Handoff **never shows a black screen** — it automatically switches to HTTPS live frames after 5 seconds. For full 24-30fps WebRTC video over strict mobile carrier NAT, configure a free TURN server (e.g. [Cloudflare Calls TURN](https://developers.cloudflare.com/calls/turn/), 1 TB/month free) in `.env`:

```env
WEBRTC_TURN_URL=turns:turn.cloudflare.com:5349?transport=tcp
WEBRTC_TURN_USERNAME=...
WEBRTC_TURN_CREDENTIAL=...
```

## Platform Notes

- **Windows**: Native `user32.dll SendInput` (Per-Monitor DPI v2 aware, full Unicode support).
- **macOS**: Grant **Accessibility** and **Screen Recording** permissions to your terminal/IDE under *System Settings → Privacy & Security*.
- **Linux**: Requires an active X11 / XWayland display session (`DISPLAY`).

## License

MIT
