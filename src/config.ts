import dotenv from 'dotenv';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TunnelMode } from './tunnel/tunnel.js';
import type { HandoffProvider, RemoteAppKind, RemoteTargetInfo } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Resolve .env relative to package root so MCP hosts (like Codex) with any cwd still load it
const packageEnvPath = path.resolve(__dirname, '../.env');
if (fs.existsSync(packageEnvPath)) {
  dotenv.config({ path: packageEnvPath });
} else {
  dotenv.config();
}

export interface AppConfig {
  provider: HandoffProvider;
  remote: {
    app: RemoteAppKind;
    deviceId: string;
    deviceName: string;
    customDeepLink: string;
  };
  webrtc: {
    fps: number;
    turnUrl: string;
    turnUsername: string;
    turnCredential: string;
  };
  visionModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  cdpUrl: string;
  host: string;
  port: number;
  publicUrl: string;
  tunnelMode: TunnelMode;
  sessionTtlSec: number;
  maxRetries: number;
  reminderIntervalSec: number;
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

export function buildRemoteTarget(remote: AppConfig['remote']): RemoteTargetInfo {
  const cleanId = remote.deviceId.replace(/\s+/g, '');
  const labels: Record<RemoteAppKind, string> = {
    rustdesk: 'RustDesk',
    todesk: 'ToDesk',
    anydesk: 'AnyDesk',
    moonlight: 'Moonlight',
    custom: '远程桌面',
  };

  let deepLink = remote.customDeepLink;
  if (!deepLink && cleanId) {
    if (remote.app === 'rustdesk') {
      deepLink = `rustdesk://connection/new/${encodeURIComponent(cleanId)}`;
    } else if (remote.app === 'anydesk') {
      deepLink = `anydesk:${encodeURIComponent(cleanId)}`;
    } else if (remote.app === 'todesk') {
      deepLink = `todesk://`;
    } else if (remote.app === 'moonlight') {
      deepLink = `moonlight://`;
    }
  } else if (!deepLink && remote.app === 'rustdesk') {
    deepLink = 'rustdesk://';
  }

  return {
    app: remote.app,
    appLabel: labels[remote.app] || '远程桌面',
    deviceId: remote.deviceId,
    deviceName: remote.deviceName || os.hostname(),
    deepLink,
  };
}

export function getLanIpAddress(): string {
  const interfaces = os.networkInterfaces();
  const candidates: { address: string; priority: number }[] = [];

  for (const name of Object.keys(interfaces)) {
    const addrs = interfaces[name];
    if (!addrs) continue;
    const lowerName = name.toLowerCase();
    const isVirtual =
      lowerName.includes('clash') ||
      lowerName.includes('tun') ||
      lowerName.includes('tap') ||
      lowerName.includes('vpn') ||
      lowerName.includes('vethernet') ||
      lowerName.includes('vmware') ||
      lowerName.includes('virtualbox') ||
      lowerName.includes('wsl') ||
      lowerName.includes('tailscale');

    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      let priority = 50;
      if (addr.address.startsWith('192.168.')) priority = 100;
      else if (addr.address.startsWith('10.')) priority = 80;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(addr.address)) priority = 70;
      else if (addr.address.startsWith('100.') || addr.address.startsWith('198.18.')) priority = 10;

      if (isVirtual) priority -= 60;
      candidates.push({ address: addr.address, priority });
    }
  }

  candidates.sort((a, b) => b.priority - a.priority);
  return candidates[0]?.address || '127.0.0.1';
}

export function loadConfig(): AppConfig {
  const port = Number(process.env.HANDOFF_PORT || 3847);
  const host = process.env.HANDOFF_HOST || '0.0.0.0';
  const rawPublicUrl = (process.env.HANDOFF_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const publicUrl = rawPublicUrl || `http://${getLanIpAddress()}:${port}`;
  const rawTunnel = (process.env.HANDOFF_TUNNEL || 'off').trim().toLowerCase();
  const tunnelMode: TunnelMode =
    rawTunnel === 'auto' || rawTunnel === 'cloudflared' || rawTunnel === 'localhost-run'
      ? rawTunnel
      : 'off';

  const rawProvider = (process.env.HANDOFF_PROVIDER || 'remote').trim().toLowerCase();
  const provider: HandoffProvider =
    rawProvider === 'webrtc' ? 'webrtc' : rawProvider === 'cdp' ? 'cdp' : 'remote';

  const rawApp = (process.env.REMOTE_APP || 'rustdesk').trim().toLowerCase();
  const app: RemoteAppKind =
    rawApp === 'rustdesk' ||
    rawApp === 'todesk' ||
    rawApp === 'anydesk' ||
    rawApp === 'moonlight' ||
    rawApp === 'custom'
      ? rawApp
      : 'rustdesk';

  return {
    provider,
    remote: {
      app,
      deviceId: (process.env.REMOTE_DEVICE_ID || '').trim(),
      deviceName: (process.env.REMOTE_DEVICE_NAME || os.hostname()).trim(),
      customDeepLink: (process.env.REMOTE_DEEP_LINK || '').trim(),
    },
    webrtc: {
      fps: Math.max(10, Math.min(60, Number(process.env.WEBRTC_FPS || 24))),
      turnUrl: (process.env.WEBRTC_TURN_URL || '').trim(),
      turnUsername: (process.env.WEBRTC_TURN_USERNAME || '').trim(),
      turnCredential: (process.env.WEBRTC_TURN_CREDENTIAL || '').trim(),
    },
    visionModel: process.env.VISION_MODEL || 'gpt-6.3-astra',
    openaiApiKey: (process.env.OPENAI_API_KEY || '').trim(),
    openaiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    cdpUrl: (process.env.CDP_URL || 'http://127.0.0.1:9222').replace(/\/+$/, ''),
    host,
    port,
    publicUrl,
    tunnelMode,
    sessionTtlSec: Math.max(30, Number(process.env.HANDOFF_SESSION_TTL_SEC || 180)),
    maxRetries: Math.max(0, Math.min(20, Number(process.env.HANDOFF_MAX_RETRIES ?? 4))),
    reminderIntervalSec: Math.max(10, Number(process.env.HANDOFF_REMINDER_INTERVAL_SEC || 120)),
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
