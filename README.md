# Human Handoff · AI Agent 远程人机协同接管中心（MCP）

> **AI 挂机遇到人机验证、登录授权或二次确认时，不再静默卡死。**
> 秒级推送一次性加密链接到你的手机与手表（飞书 / Telegram / 企业微信 / ntfy / Bark），**手机端零安装任何 App**，直接在手机浏览器通过 **WebRTC 实时视频流 + 操作系统级真实键鼠** 接管电脑——**不挑浏览器（Edge / Chrome / Firefox / 任意桌面软件全支持）、不挑验证形态（弹窗 / 行内局部 / 全页验证全通吃）**，完成后一键唤醒 AI 无缝续跑。

---

## 核心特性（v0.3 · 可插拔多通道架构）

### 1. 公共大脑层
- **标准 MCP Server (`stdio`)**：开箱接入 Antigravity、Cursor、Claude Desktop、Windsurf 及任意支持 MCP 的 AI Agent。
- **多渠道秒级推送**：原生支持 **飞书卡片**、**Telegram Bot**、**企业微信**、**ntfy（Android + Samsung Watch / Wear OS）**、**Bark（iPhone + Apple Watch）** 及通用 Webhook。
- **零配置公网 HTTPS 隧道**：内置 `cloudflared`（HTTP/2 协议 + 边缘连接就绪校验）与 `localhost.run` 兜底，出门用 5G 或免开 VPN 都能秒开。
- **一次性安全会话**：20 字节随机 Token，默认 3 分钟自动过期销毁。

### 2. 可插拔接管通道（`HANDOFF_PROVIDER`）
- **`webrtc`（默认推荐 · 手机零安装）**：
  - 电脑端通过轻量 Python Sidecar（`mss` + `aiortc` + `PyAV`）实时推送桌面 WebRTC 视频流，通过 DataChannel 接收操作并调用 Windows 原生 `user32.dll SendInput` 注入物理级真实鼠标/键盘。
  - 手机端直接在浏览器 `<video>` 硬件解码播放，内置 **双指捏合缩放（1x~4x）与平移**、**👆 直接触摸 / 🖱️ 精准光标一键切换**、**右侧独立滚轮条**、**折叠键盘抽屉** 及 **底部一键「✅ 我已完成，让 AI 继续」**。
- **`remote`（可选 · 联动成熟远控）**：通过极简 5KB 手机端控制卡一键唤起 RustDesk / ToDesk / AnyDesk / Moonlight 接管电脑。
- **`cdp`（可选 · 遗留模式）**：直连 Chromium CDP 调试端口。

---

## 快速开始

### 1. 安装 Node.js 与 WebRTC 依赖

```bash
npm install
cp .env.example .env

# 安装 Stage 2 WebRTC 推流依赖（Python 3.10+）
python -m venv webrtc-agent/.venv
webrtc-agent/.venv/Scripts/python.exe -m pip install -r webrtc-agent/requirements.txt
```

*(推荐安装 Cloudflare 隧道以获得最佳公网速度：`winget install --id Cloudflare.cloudflared`)*

### 2. 配置 `.env`

```env
HANDOFF_PROVIDER=webrtc
WEBRTC_FPS=24
HANDOFF_TUNNEL=auto

# 任选一个或多个推送渠道：
FEISHU_WEBHOOK_URL=https://open.feishu.cn/open-apis/bot/v2/hook/...
TELEGRAM_BOT_TOKEN=...
TELEGRAM_CHAT_ID=...
NTFY_URL=https://ntfy.sh/你的私密主题名
```

### 3. 立刻真机体验（不挑任何浏览器）

```bash
npm run dev:server "AI 遇到人机验证，请远程操作后点击继续"
```

1. 手机和手表 2 秒内收到推送；
2. 直接点开链接进入 WebRTC 接管页（**手机无需装任何 App，免开 VPN**），双指缩放或切换精准光标完成操作；
3. 点底部 **「✅ 我已完成，让 AI 继续」**，本地进程立刻唤醒返回 `status="resumed"`！

### 4. 作为 MCP Server 接入 AI Agent

先编译项目：

```bash
npm run build
```

在你的 MCP 客户端配置文件中添加：

```json
{
  "mcpServers": {
    "human-handoff": {
      "command": "node",
      "args": ["C:/Gavin/AI_projects/人机验证/dist/mcp/server.js"]
    }
  }
}
```

可用 MCP 工具：
- `request_human_handoff`：挂起当前任务、向手机/手表推送一次性接管链接，等待人类完成操作并点击“继续”或“取消”后返回结果与备注。
- `get_handoff_status`：查询当前或历史接管会话状态。

## License

MIT
