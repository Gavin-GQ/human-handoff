import dotenv from 'dotenv';
import os from 'node:os';

dotenv.config();

export interface AppConfig {
  visionModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  cdpUrl: string;
  host: string;
  port: number;
  publicUrl: string;
  sessionTtlSec: number;
  notifications: {
    barkUrl: string;
    ntfyUrl: string;
    ntfyToken: string;
    feishuWebhookUrl: string;
    wecomWebhookUrl: string;
    telegramBotToken: string;
    telegramChatId: string;
    genericWebhookUrl: string;
  };
}

export function getLanIpAddress(): string {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    const addrs = interfaces[name];
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        return addr.address;
      }
    }
  }
  return '127.0.0.1';
}

export function loadConfig(): AppConfig {
  const port = Number(process.env.HANDOFF_PORT || 3847);
  const host = process.env.HANDOFF_HOST || '0.0.0.0';
  const rawPublicUrl = (process.env.HANDOFF_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const publicUrl = rawPublicUrl || `http://${getLanIpAddress()}:${port}`;

  return {
    visionModel: process.env.VISION_MODEL || 'gpt-6.3-astra',
    openaiApiKey: (process.env.OPENAI_API_KEY || '').trim(),
    openaiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    cdpUrl: (process.env.CDP_URL || 'http://127.0.0.1:9222').replace(/\/+$/, ''),
    host,
    port,
    publicUrl,
    sessionTtlSec: Math.max(30, Number(process.env.HANDOFF_SESSION_TTL_SEC || 180)),
    notifications: {
      barkUrl: (process.env.BARK_URL || '').trim().replace(/\/+$/, ''),
      ntfyUrl: (process.env.NTFY_URL || '').trim().replace(/\/+$/, ''),
      ntfyToken: (process.env.NTFY_TOKEN || '').trim(),
      feishuWebhookUrl: (process.env.FEISHU_WEBHOOK_URL || '').trim(),
      wecomWebhookUrl: (process.env.WECOM_WEBHOOK_URL || '').trim(),
      telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || '').trim(),
      telegramChatId: (process.env.TELEGRAM_CHAT_ID || '').trim(),
      genericWebhookUrl: (process.env.GENERIC_WEBHOOK_URL || '').trim(),
    },
  };
}
