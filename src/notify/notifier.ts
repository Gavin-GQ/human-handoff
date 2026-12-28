import type { AppConfig } from '../config.js';
import type { HandoffSession } from '../types.js';

export interface NotifyChannelResult {
  channel: string;
  ok: boolean;
  error?: string;
}

export async function notifyHuman(
  session: HandoffSession,
  config: AppConfig
): Promise<NotifyChannelResult[]> {
  const title = '🤖 AI 需要你接管验证';
  const body = `${session.reason}\n页面：${session.viewport.title || session.viewport.url}\n点击立即在手机上操作（${Math.round((session.expiresAt - session.createdAt) / 1000)}秒内有效）`;

  // Always log to stderr (never stdout, to keep MCP stdio transport clean)
  console.error('\n================ HUMAN HANDOFF REQUIRED ================');
  console.error(`Reason : ${session.reason}`);
  console.error(`Page   : ${session.viewport.title || '(untitled)'} (${session.viewport.url})`);
  console.error(`Focus  : ${session.detection?.source || 'fullscreen'} ${session.focusBox ? JSON.stringify(session.focusBox) : 'full'}`);
  console.error(`URL    : ${session.handoffUrl}`);
  console.error('========================================================\n');

  const tasks: Promise<NotifyChannelResult>[] = [];
  const n = config.notifications;

  if (n.barkUrl) {
    tasks.push(
      sendJson(
        'bark',
        n.barkUrl,
        {
          title,
          body,
          url: session.handoffUrl,
          level: 'timeSensitive',
          sound: 'minuet',
          group: 'human-handoff',
        }
      )
    );
  }

  if (n.ntfyUrl) {
    tasks.push(sendNtfy(n.ntfyUrl, n.ntfyToken, title, body, session.handoffUrl));
  }

  if (n.feishuWebhookUrl) {
    tasks.push(
      sendJson('feishu', n.feishuWebhookUrl, {
        msg_type: 'interactive',
        card: {
          header: {
            title: { tag: 'plain_text', content: title },
            template: 'orange',
          },
          elements: [
            {
              tag: 'markdown',
              content: `**原因**：${session.reason}\n**页面**：${session.viewport.title || session.viewport.url}`,
            },
            {
              tag: 'action',
              actions: [
                {
                  tag: 'button',
                  text: { tag: 'plain_text', content: '📱 立即手机接管' },
                  type: 'primary',
                  url: session.handoffUrl,
                },
              ],
            },
          ],
        },
      })
    );
  }

  if (n.wecomWebhookUrl) {
    tasks.push(
      sendJson('wecom', n.wecomWebhookUrl, {
        msgtype: 'markdown',
        markdown: {
          content: `### ${title}\n> 原因：${session.reason}\n> 页面：${session.viewport.title || session.viewport.url}\n\n[📱 点击立即在手机上接管](${session.handoffUrl})`,
        },
      })
    );
  }

  if (n.telegramBotToken && n.telegramChatId) {
    tasks.push(
      sendJson('telegram', `https://api.telegram.org/bot${n.telegramBotToken}/sendMessage`, {
        chat_id: n.telegramChatId,
        text: `${title}\n\n${body}`,
        reply_markup: {
          inline_keyboard: [[{ text: '📱 立即手机接管', url: session.handoffUrl }]],
        },
      })
    );
  }

  if (n.genericWebhookUrl) {
    tasks.push(
      sendJson('webhook', n.genericWebhookUrl, {
        event: 'human_handoff_required',
        sessionId: session.id,
        reason: session.reason,
        handoffUrl: session.handoffUrl,
        pageTitle: session.viewport.title,
        pageUrl: session.viewport.url,
        expiresAt: session.expiresAt,
      })
    );
  }

  if (tasks.length === 0) {
    return [{ channel: 'console', ok: true }];
  }

  const results = await Promise.all(tasks);
  return [{ channel: 'console', ok: true }, ...results];
}

async function sendNtfy(
  url: string,
  token: string,
  title: string,
  body: string,
  handoffUrl: string
): Promise<NotifyChannelResult> {
  try {
    // Use ntfy JSON publish to support UTF-8 Chinese titles & tap-to-open click URL cleanly
    const parsed = new URL(url);
    const topic = parsed.pathname.replace(/^\/+/, '');
    if (!topic) {
      return { channel: 'ntfy', ok: false, error: 'NTFY_URL must include a topic (e.g. https://ntfy.sh/my-secret-topic)' };
    }
    const endpoint = `${parsed.origin}/`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        topic,
        title,
        message: body,
        priority: 4,
        tags: ['robot', 'warning'],
        click: handoffUrl,
        actions: [
          {
            action: 'view',
            label: '立即接管',
            url: handoffUrl,
            clear: true,
          },
        ],
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      return { channel: 'ntfy', ok: false, error: `HTTP ${res.status}` };
    }
    return { channel: 'ntfy', ok: true };
  } catch (err) {
    return { channel: 'ntfy', ok: false, error: (err as Error).message };
  }
}

async function sendJson(
  channel: string,
  url: string,
  payload: Record<string, unknown>
): Promise<NotifyChannelResult> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { channel, ok: false, error: `HTTP ${res.status}` };
    }
    return { channel, ok: true };
  } catch (err) {
    return { channel, ok: false, error: (err as Error).message };
  }
}
