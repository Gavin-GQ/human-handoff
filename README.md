# Human Handoff · AI Agent 远程人机验证极速接管工具

> **AI 遇到人机验证、登录授权或二次确认时，不再静默卡死。**
> 秒级推送一次性加密链接到你的手机/手表，自动将验证框高清放大铺满手机屏幕，单手 3 秒手动操作完成后，AI 无缝继续执行后续任务。

---

## 核心特性（Phase 1 MVP）

- **标准 MCP Server (`stdio`)**：开箱接入 Claude Desktop、Cursor、Antigravity、Windsurf 及任意支持 MCP 的 AI Agent。
- **GPT-6.3 Astra 智能聚焦定位**：默认集成 `gpt-6.3-astra` 多模态视觉模型定位验证弹窗边界框（无 API Key 时自动降级为 DOM 启发式定位 / 全屏视图）。
- **手机端 H5 极速接管体验**：
  - 自动裁剪并高清放大验证区域（支持一键切换 **智能聚焦 / 全屏视图**）。
  - 基于 Chrome DevTools Protocol (CDP) 实时视频帧流 + 1:1 真实触控坐标透传，滑块拖动、勾选、点选丝滑跟手。
  - 内置折叠键盘抽屉，支持远程输入短信/邮箱验证码。
- **多渠道秒级推送**：原生支持 **Bark (iPhone + Apple Watch)**、**飞书**、**企业微信**、**Telegram Bot** 及通用 Webhook。
- **安全与隐私**：20 字节随机一次性 Token、默认 3 分钟自动过期、完成或取消后立刻断开画面流并销毁会话。

---

## 快速开始

### 1. 安装依赖

```bash
npm install
cp .env.example .env
```

在 `.env` 中按需配置：
- `VISION_MODEL=gpt-6.3-astra`（默认）与 `OPENAI_API_KEY`（用于智能裁剪聚焦）
- 任意一个手机通知渠道（推荐 iPhone/Apple Watch 用户配置 `BARK_URL`，国内办公推荐 `FEISHU_WEBHOOK_URL` 或 `WECOM_WEBHOOK_URL`）

### 2. 本地零配置体验 Demo

无需启动 Chrome，直接运行模拟演示：

```bash
npm run demo
```

终端会输出局域网访问链接（如 `http://192.168.x.x:3847/h/<token>`），用手机或电脑浏览器打开即可体验完整接管与恢复流程。

### 3. 连接真实 Chrome 浏览器（CDP）

使用远程调试端口启动 Chrome：

```bash
# Windows
chrome.exe --remote-debugging-port=9222

# macOS
/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome --remote-debugging-port=9222
```

然后可单独测试一次接管：

```bash
npm run dev:server "请完成页面中的人工验证"
```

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
      "args": ["C:/Gavin/AI_projects/人机验证/dist/mcp/server.js"],
      "env": {
        "VISION_MODEL": "gpt-6.3-astra",
        "OPENAI_API_KEY": "sk-...",
        "CDP_URL": "http://127.0.0.1:9222",
        "BARK_URL": "https://api.day.app/your_key"
      }
    }
  }
}
```

可用 MCP 工具：
- `check_browser_status`：检测本地 Chrome CDP 连接及当前打开的标签页。
- `request_human_handoff`：挂起当前任务、定位验证框、向手机推送一次性接管链接，并在人类点击“我已完成，让 AI 继续”后返回执行结果。
- `get_handoff_status`：查询当前或历史接管会话状态。

---

## 演进路线图

1. **第一步（当前已完成核心 MVP）**：开发者极简 **MCP + 手机 H5 极速接管工具**（CDP 实时流 + GPT-6.3 Astra 智能聚焦 + 丝滑触控映射 + 多渠道推送）。
2. **第二步（下一步）**：增加浏览器扩展插件 + 一键安装包 + 免配置云端中继服务（Cloud Relay），降低非技术用户的接入成本。
3. **第三步（长期）**：面向大众用户的独立桌面伴侣 + 原生手机/手表 App（AI 挂机伴侣）。

## License

MIT
