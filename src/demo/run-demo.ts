import { loadConfig } from '../config.js';
import { HandoffServer } from '../server/handoff-server.js';
import { MockBrowserBridge } from './mock-bridge.js';

async function main() {
  const config = loadConfig();
  const server = new HandoffServer(config);
  const bridge = new MockBrowserBridge();

  const { session, waitForCompletion } = await server.createHandoff(bridge, {
    reason: '【本地演示】AI 遇到确认弹窗，请在手机或浏览器打开链接体验接管流程',
  });

  console.error(`[demo] Handoff URL ready: ${session.handoffUrl}`);
  console.error(`[demo] Waiting for you to tap "✅ 我已完成，让 AI 继续" ...`);

  const finalSession = await waitForCompletion();
  console.error(
    `[demo] Completed! status=${finalSession.status}, pointerEvents=${bridge.pointerEvents.length}, keyEvents=${bridge.keyEvents.length}`
  );

  await bridge.close();
  await server.close();
}

main().catch((err) => {
  console.error('[demo] Error:', err);
  process.exit(1);
});
