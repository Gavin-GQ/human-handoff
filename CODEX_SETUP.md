# Codex 一键接入 Human Handoff 指南

本指南帮助你将 `human-handoff` 接入 **OpenAI Codex（CLI / App）**，让 Codex 在执行网页或自动化任务遇到人机验证、登录、2FA 或高危确认时，自动向你的手机/手表推送 WebRTC 零安装接管链接，并在你错过第一次提醒时自动进行第 2、3、4、5 次升级提醒。

---

## 第一步：将 `human-handoff` 注册为 Codex MCP Server

先确保项目已编译：

```powershell
cd C:\Gavin\AI_projects\人机验证
npm.cmd run build
```

### 方式 1：命令行一键添加（推荐）

```powershell
codex mcp add human-handoff -- node C:/Gavin/AI_projects/人机验证/dist/mcp/server.js
```

### 方式 2：手动写入 `~/.codex/config.toml`

打开 `C:\Users\<你的用户名>\.codex\config.toml`，追加以下配置：

```toml
[mcp_servers.human-handoff]
command = "node"
args = ["C:/Gavin/AI_projects/人机验证/dist/mcp/server.js"]
# 允许长时间等待人工响应（含错过自动重推，建议设为 900 秒 = 15 分钟）
tool_timeout_sec = 900
```

---

## 第二步：给 Codex 配置自动触发规则（`AGENTS.md`）

在你项目的 `AGENTS.md`（或全局 `~/.codex/AGENTS.md`）中加入以下规则：

```markdown
## Human-in-the-Loop 接管规则

在执行网页操作、浏览器自动化或长耗时任务时，一旦遇到以下任一情况，**不要死等、不要直接报错放弃**，请立即调用 MCP 工具 `request_human_handoff` 呼叫人工接管：

1. 页面出现人机验证（滑动拼图、图形点选、Cloudflare 验证等）
2. 需要账号登录、扫码登录或短信/邮箱二次验证码（2FA）
3. 涉及付款、发送外部消息、删除重要数据等高危确认步骤

调用参数建议：
- `reason`：用一句简短中文说明当前卡在哪里（例如 `"目标网站弹出人机验证，请在手机上完成后点击继续"`）
- `context`：附上当前网页 URL 或正在执行的步骤
- 等待 `request_human_handoff` 返回结果：
  - 若 `status === "resumed"`：根据用户留下的 `note`（如有），立刻恢复执行后续任务；
  - 若 `status === "cancelled"`：尊重用户决定，停止当前操作并汇报。
```

---

## 第三步：错过提醒自动重推配置（`.env`）

在 `C:\Gavin\AI_projects\人机验证\.env` 中可自定义重推节奏（默认已开启，无需额外修改即可生效）：

```env
# 最多自动补发 4 次（共 5 次提醒：首推 + 4 次升级重推）
HANDOFF_MAX_RETRIES=4
# 每隔 120 秒（2 分钟）若仍未打开接管页，自动升级为紧急强提醒重发
HANDOFF_REMINDER_INTERVAL_SEC=120
```

**智能防打扰与防过期机制**：
- 只要你在第 1~5 次任意一次点开链接（进入操作状态），自动重推立刻静音停止，绝不打扰；
- 链接在整个重试周期内持续有效，**点旧通知或最新通知都能直接打开**；
- 如果错过十几分钟后页面上的验证码自己过期了，直接点手机画面右上角 **「🔄 刷新」**（发送 `F5`）即可远程刷新网页重新验证，完全不用回电脑前！
