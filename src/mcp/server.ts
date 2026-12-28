#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { CdpBrowserBridge, listCdpTargets } from '../browser/cdp-bridge.js';
import { loadConfig } from '../config.js';
import { HandoffServer } from '../server/handoff-server.js';

const config = loadConfig();
const handoffServer = new HandoffServer(config);

const mcp = new McpServer({
  name: 'human-handoff',
  version: '0.2.0',
});

mcp.tool(
  'request_human_handoff',
  'Pause the AI agent and alert the human on their phone/watch with a one-time Mobile Handoff Control Card (1-tap launch RustDesk/remote desktop + Resume/Cancel). Works with ANY browser (Edge, Chrome, Firefox, Safari) and ANY desktop app. Waits until the human taps Resume or Cancel.',
  {
    reason: z
      .string()
      .min(1)
      .describe('Short description shown to the human (e.g. "遇到人机验证，请远程操作电脑完成后点击继续")'),
    context: z
      .string()
      .optional()
      .describe('Optional context such as current URL, browser name, or task step'),
    provider: z
      .enum(['remote', 'webrtc', 'cdp'])
      .optional()
      .describe('Handoff provider: "webrtc" (zero-install mobile H5 60fps desktop stream), "remote" (RustDesk/remote desktop app), or "cdp" (legacy)'),
    timeoutSec: z
      .number()
      .int()
      .min(15)
      .max(900)
      .optional()
      .describe('Timeout in seconds waiting for the human (default 180s)'),
    cdpUrl: z.string().optional().describe('Optional Chrome CDP URL (only used when provider="cdp")'),
    targetId: z.string().optional().describe('Optional Chrome tab target ID (only used when provider="cdp")'),
  },
  async ({ reason, context, provider, timeoutSec, cdpUrl, targetId }) => {
    const mode = provider || config.provider;

    if (mode === 'webrtc') {
      try {
        const { session, notifications, waitForCompletion } =
          await handoffServer.createWebRtcHandoff({
            reason,
            context,
            ttlSec: timeoutSec,
          });
        const finalSession = await waitForCompletion();
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  sessionId: finalSession.id,
                  provider: 'webrtc',
                  status: finalSession.status,
                  durationMs: finalSession.durationMs,
                  note: finalSession.note || null,
                  handoffUrl: session.handoffUrl,
                  notifications,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: (err as Error).message }, null, 2) }],
        };
      }
    }

    if (mode === 'remote') {
      try {
        const { session, notifications, waitForCompletion } =
          await handoffServer.createRemoteHandoff({
            reason,
            context,
            ttlSec: timeoutSec,
          });
        const finalSession = await waitForCompletion();
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  sessionId: finalSession.id,
                  provider: 'remote',
                  status: finalSession.status,
                  durationMs: finalSession.durationMs,
                  note: finalSession.note || null,
                  handoffUrl: session.handoffUrl,
                  remoteTarget: session.remoteTarget,
                  notifications,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: (err as Error).message }, null, 2) }],
        };
      }
    }

    // Legacy CDP mode
    const endpoint = (cdpUrl || config.cdpUrl).replace(/\/+$/, '');
    const bridge = new CdpBrowserBridge(endpoint);
    try {
      await bridge.connect(targetId);
      const { session, notifications, waitForCompletion } = await handoffServer.createHandoff(
        bridge,
        { reason, context, ttlSec: timeoutSec }
      );
      const finalSession = await waitForCompletion();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                sessionId: finalSession.id,
                provider: 'cdp',
                status: finalSession.status,
                durationMs: finalSession.durationMs,
                note: finalSession.note || null,
                handoffUrl: session.handoffUrl,
                notifications,
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: (err as Error).message }, null, 2) }],
      };
    } finally {
      await bridge.close().catch(() => {});
    }
  }
);

mcp.tool(
  'get_handoff_status',
  'Inspect recent or specific human handoff sessions.',
  {
    sessionId: z.string().optional().describe('Optional session ID; omit to list recent sessions'),
  },
  async ({ sessionId }) => {
    if (sessionId) {
      const found = handoffServer.getSessionById(sessionId);
      return {
        content: [{ type: 'text', text: JSON.stringify(found, null, 2) }],
      };
    }
    const list = handoffServer.listSessions().map(({ token: _omit, ...rest }) => rest);
    return {
      content: [{ type: 'text', text: JSON.stringify(list, null, 2) }],
    };
  }
);

mcp.tool(
  'check_browser_status',
  'Optional (legacy CDP mode): Check whether local Chromium CDP is reachable and list active tabs.',
  {
    cdpUrl: z.string().optional().describe('Optional CDP HTTP endpoint'),
  },
  async ({ cdpUrl }) => {
    const endpoint = (cdpUrl || config.cdpUrl).replace(/\/+$/, '');
    try {
      const targets = await listCdpTargets(endpoint);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: true,
                cdpUrl: endpoint,
                tabCount: targets.length,
                tabs: targets.map((t) => ({ id: t.id, title: t.title, url: t.url })),
              },
              null,
              2
            ),
          },
        ],
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ ok: false, error: (err as Error).message }, null, 2) }],
      };
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await mcp.connect(transport);
  console.error(`[human-handoff] MCP server ready (provider: ${config.provider}, remoteApp: ${config.remote.app})`);
}

process.on('SIGINT', async () => {
  await handoffServer.close();
  process.exit(0);
});

main().catch((err) => {
  console.error('[human-handoff] Fatal MCP error:', err);
  process.exit(1);
});
