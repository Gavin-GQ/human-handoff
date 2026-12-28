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
  version: '0.1.0',
});

mcp.tool(
  'check_browser_status',
  'Check whether local Chrome/Edge CDP is reachable and list active browser tabs.',
  {
    cdpUrl: z
      .string()
      .optional()
      .describe('Optional CDP HTTP endpoint (defaults to CDP_URL env or http://127.0.0.1:9222)'),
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
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: false,
                cdpUrl: endpoint,
                error: (err as Error).message,
                hint: 'Launch Chrome with --remote-debugging-port=9222',
              },
              null,
              2
            ),
          },
        ],
      };
    }
  }
);

mcp.tool(
  'request_human_handoff',
  'Pause the agent and alert the human on their phone/watch with a one-time smart-cropped mobile H5 link so the human can manually complete human verification, login, 2FA, or confirmation. Waits until the human taps Resume or Cancel.',
  {
    reason: z
      .string()
      .min(1)
      .describe('Short description shown to the human (e.g. "遇到人机验证，请在手机上完成验证后点击继续")'),
    cdpUrl: z.string().optional().describe('Optional Chrome CDP URL'),
    targetId: z.string().optional().describe('Optional Chrome tab target ID from check_browser_status'),
    timeoutSec: z
      .number()
      .int()
      .min(15)
      .max(900)
      .optional()
      .describe('Timeout in seconds waiting for the human (default 180s)'),
    focusBox: z
      .object({
        x: z.number(),
        y: z.number(),
        width: z.number().positive(),
        height: z.number().positive(),
      })
      .optional()
      .describe('Optional manual bounding box (CSS px) to zoom in on; if omitted, GPT-6.3 Astra / DOM auto-detects it'),
  },
  async ({ reason, cdpUrl, targetId, timeoutSec, focusBox }) => {
    const endpoint = (cdpUrl || config.cdpUrl).replace(/\/+$/, '');
    const bridge = new CdpBrowserBridge(endpoint);
    try {
      await bridge.connect(targetId);
      const { session, notifications, waitForCompletion } = await handoffServer.createHandoff(
        bridge,
        {
          reason,
          ttlSec: timeoutSec,
          manualBox: focusBox || null,
        }
      );

      const finalSession = await waitForCompletion();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                sessionId: finalSession.id,
                status: finalSession.status,
                durationMs: finalSession.durationMs,
                note: finalSession.note || null,
                handoffUrl: session.handoffUrl,
                detectionSource: session.detection?.source || 'fullscreen',
                visionModel: session.detection?.model || null,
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
        content: [
          {
            type: 'text',
            text: JSON.stringify({ error: (err as Error).message }, null, 2),
          },
        ],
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

async function main() {
  const transport = new StdioServerTransport();
  await mcp.connect(transport);
  console.error(`[human-handoff] MCP server ready (vision model: ${config.visionModel})`);
}

process.on('SIGINT', async () => {
  await handoffServer.close();
  process.exit(0);
});

main().catch((err) => {
  console.error('[human-handoff] Fatal MCP error:', err);
  process.exit(1);
});
