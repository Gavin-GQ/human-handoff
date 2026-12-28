#!/usr/bin/env node
import { CdpBrowserBridge } from '../browser/cdp-bridge.js';
import { loadConfig } from '../config.js';
import { HandoffServer } from './handoff-server.js';

async function main() {
  const config = loadConfig();
  const server = new HandoffServer(config);
  const bridge = new CdpBrowserBridge(config.cdpUrl);

  console.error(`[human-handoff] Connecting to Chrome CDP at ${config.cdpUrl} ...`);
  const target = await bridge.connect();
  console.error(`[human-handoff] Attached to tab: "${target.title}" (${target.url})`);

  const { session, waitForCompletion } = await server.createHandoff(bridge, {
    reason: process.argv[2] || 'AI 遇到人机验证，请在手机上完成操作后点击继续',
  });

  console.error(`[human-handoff] Open on your phone: ${session.handoffUrl}`);
  const result = await waitForCompletion();
  console.error(
    `[human-handoff] Finished with status="${result.status}" in ${((result.durationMs || 0) / 1000).toFixed(1)}s`
  );

  await bridge.close();
  await server.close();
}

main().catch((err) => {
  console.error('[human-handoff] Error:', (err as Error).message);
  process.exit(1);
});
