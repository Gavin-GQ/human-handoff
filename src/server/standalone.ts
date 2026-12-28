#!/usr/bin/env node
import { CdpBrowserBridge } from '../browser/cdp-bridge.js';
import { loadConfig } from '../config.js';
import { HandoffServer } from './handoff-server.js';

async function main() {
  const config = loadConfig();
  const server = new HandoffServer(config);
  const reason = process.argv[2] || 'AI 遇到人机验证，请远程操作电脑完成后点击继续';
  const context = process.argv[3];

  if (config.provider === 'webrtc') {
    console.error(
      `[human-handoff] Starting Stage 2 (WebRTC) desktop stream (${config.webrtc.fps}fps, OS-level mouse/keyboard)...`
    );
    const { session, waitForCompletion } = await server.createWebRtcHandoff({
      reason,
      context,
    });
    console.error(`[human-handoff] Mobile WebRTC H5 URL: ${session.handoffUrl}`);
    const result = await waitForCompletion();
    console.error(
      `[human-handoff] Finished! status="${result.status}", duration=${((result.durationMs || 0) / 1000).toFixed(1)}s${result.note ? `, note="${result.note}"` : ''}`
    );
    await server.close();
    return;
  }

  if (config.provider === 'remote') {
    console.error(
      `[human-handoff] Starting Direction A (remote) handoff via ${config.remote.app} (device: ${config.remote.deviceName})...`
    );
    const { session, waitForCompletion } = await server.createRemoteHandoff({
      reason,
      context,
    });
    console.error(`[human-handoff] Control Card URL: ${session.handoffUrl}`);
    if (session.remoteTarget?.deepLink) {
      console.error(`[human-handoff] Remote Deep Link: ${session.remoteTarget.deepLink}`);
    }
    const result = await waitForCompletion();
    console.error(
      `[human-handoff] Finished! status="${result.status}", duration=${((result.durationMs || 0) / 1000).toFixed(1)}s${result.note ? `, note="${result.note}"` : ''}`
    );
    await server.close();
    return;
  }

  // Legacy CDP mode
  const bridge = new CdpBrowserBridge(config.cdpUrl);
  console.error(`[human-handoff] Connecting to CDP at ${config.cdpUrl} ...`);
  const target = await bridge.connect();
  console.error(`[human-handoff] Attached to tab: "${target.title}" (${target.url})`);

  const { session, waitForCompletion } = await server.createHandoff(bridge, { reason, context });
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
