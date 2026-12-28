# Human Handoff · AI Agent 远程人机协同接管中心（MCP）

> **AI 挂机遇到人机验证、登录授权或二次确认时，不再静默卡死。**
> 秒级推送到你的手机与手表（飞书 / Telegram / 企业微信 / ntfy / Bark），一键唤起 60fps 远程桌面（RustDesk / ToDesk / AnyDesk）接管电脑——**不挑浏览器（Edge / Chrome / Firefox / 任意桌面软件全支持）、不挑验证形态（弹窗 / 行内局部 / 全页验证全通吃）**，点完后一键唤醒 AI 无缝续跑。

---

## 核心架构（Direction A · 可插拔通道）

- **大脑层（公共核心）**：
  - 标准 **MCP Server (`stdio`)**，开箱接入 Claude Desktop、Cursor、Antigravity、Windsurf 及任意支持 MCP 的 Agent。
  - **多渠道秒级推送**：原生支持 **飞书卡片**、**Telegram Bot**、**企业微信**、**ntfy（Android + Samsung Watch / Wear OS）**、**Bark（iPhone + Apple Watch）**。
  - **零配置公网 HTTPS 隧道**：内置 `cloudflared`（优先）与 `localhost.run` 兜底，出门用 5G 或开/关 VPN 都能秒开控制卡。
  - **一次性安全会话**：20 字节随机 Token，默认 3 分钟自动过期销毁。
- **接管通道层（`HANDOFF_PROVIDER`）**：
  - `remote`（**默认推荐**）：通过极简 5KB 移动端**接管控制卡**一键拉起 **RustDesk / ToDesk / AnyDesk / Moonlight**（60fps 硬件编码 + 真实系统鼠标 + 自由双指缩放），完全不依赖浏览器调试端口。
  - `cdp`（可选遗留模式）：直接连接 Chromium CDP。

---

## 快速开始（3 分钟上手）

### 1. 安装依赖与配置 `.env`

```bash
npm install
cp .env.example .env
```

在 `.env` 中配置你的远控设备 ID 与至少一个通知渠道：

```env
HANDOFF_PROVIDER=remote
REMOTE_APP=rustdesk
REMOTE_DEVICE_ID=你的9位RustDesk设备ID
REMOTE_DEVICE_NAME=我的主力电脑
HANDOFF_TUNNEL=auto

# 任选一个或多个推送渠道：
FEISHU_WEBHOOK_URL=https://open.feishu.cn/open-apis/bot/v2/hook/...
TELEGRAM_BOT_TOKEN=...
TELEGRAM_CHAT_ID=...
NTFY_URL=https://ntfy.sh/你的私密主题名
```

*(提示：在电脑端 RustDesk 设置固定密码、手机端勾选记住密码，即可实现 1~3 秒免密一键直连！)*

### 2. 立刻测试一次远程接管

无需启动任何特殊浏览器，直接运行：

```bash
npm run dev:server "AI 遇到人机验证，请远程操作后点击继续"
```

1. 2 秒内手机和手表收到通知；
2. 点开 **接管控制卡** → 点击 **「🖥️ 一键打开 RustDesk 接管电脑」** 完成验证；
3. 切回控制卡点击 **「✅ 我已完成，让 AI 继续」**，本地进程立刻唤醒返回 `status="resumed"`！

### 3. 作为 MCP Server 接入 AI Agent

先编译：

```bash
npm run build
```

在你的 MCP 客户端配置中添加：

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
- `request_human_handoff`：挂起当前任务、向手机/手表推送一次性接管控制卡链接，等待人类完成操作并点击“继续”或“取消”后返回结果与备注。
- `get_handoff_status`：查询当前或历史接管会话状态。

## License

MIT
