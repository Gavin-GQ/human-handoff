# Human Handoff（中文文档）

**面向本地 AI Agent 的人机协同接管中心（MCP）** —— 手机零安装浏览器实时接管本地屏幕 + 1 秒高危审批，原生支持 **Codex / Claude Code / Cursor** 与 Windows / macOS / Linux 三平台。

[English Documentation](./README.md)

---

## 核心能力（v1.0 纯 Python 单运行时）

1. **两种高频 MCP 工具**：
   - `request_human_approval`：极速 **同意 / 拒绝** 审批卡（无需传视频），适合付款、发邮件、删文件、生产部署前 1 秒确认。
   - `request_human_handoff`：**手机零安装浏览器接管电脑屏幕**（WebRTC 实时视频流 + 系统级真实键鼠），不挑任何浏览器（Edge / Chrome / Firefox / Safari）与桌面软件。
2. **永不黑屏双层保底**：
   - 正常网络走 WebRTC 实时视频流 + DataChannel；
   - 若遇到严格 5G CGNAT / 公司防火墙 / 双 VPN 导致 WebRTC 5 秒内未连上，手机端**自动无缝降级为 HTTPS 实时画面流**，双指缩放、直接触摸/精准光标切换、滚轮、键盘与 F5 刷新全部照常工作。
3. **错过自动阶梯重推**：
   - 默认最多 5 次提醒（首推 + 4 次升级重推），一旦打开接管页立刻静音防打扰。
4. **安全与隐私（100% Local-First）**：
   - 无第三方中心服务器存画面；
   - 20 字节随机一次性 Token + 默认开启**首访设备 Cookie 锁定**（防链接泄露被他人二次打开）+ 可选 **4 位 PIN 码**。
5. **全渠道秒级推送**：原生支持 **Discord、Slack、Telegram、ntfy、Bark、飞书、企业微信、通用 Webhook**。

---

## 3 分钟快速开始

### 1. 安装（单一 Python 3.10+ 运行时）

```powershell
git clone https://github.com/Gavin-GQ/human-handoff.git
cd human-handoff
python -m venv .venv
.venv\Scripts\python.exe -m pip install -e .
```

### 2. 运行交互式配置向导

```powershell
.venv\Scripts\human-handoff.exe setup
```

按提示配置通知渠道（Discord / Slack / Telegram / ntfy / 飞书）、可选 PIN 码，并自动生成 Codex / Claude Code / Cursor 接入命令。

### 3. 一行命令真机实测

```powershell
# 测试 1 秒高危审批卡
.venv\Scripts\human-handoff.exe test --mode approval "确认将 v1.0 发布到生产环境？"

# 测试手机零安装屏幕接管
.venv\Scripts\human-handoff.exe test --mode takeover "测试 WebRTC 与 5 秒自动 HTTPS 降级"
```

### 4. 接入 Codex（支持长达 15 分钟自动等待续跑）

```powershell
codex.cmd mcp add human-handoff -- C:/Gavin/AI_projects/人机验证/.venv/Scripts/python.exe -m human_handoff.cli mcp
```

并在 `C:\Users\<用户名>\.codex\config.toml` 的 `[mcp_servers.human-handoff]` 下添加 `tool_timeout_sec = 900`。

## License

MIT
