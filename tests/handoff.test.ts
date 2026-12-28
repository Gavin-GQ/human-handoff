import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';
import { loadConfig } from '../src/config.js';
import { MockBrowserBridge } from '../src/demo/mock-bridge.js';
import { HandoffServer } from '../src/server/handoff-server.js';
import { detectFocusRegion, expandAndClampBox } from '../src/vision/detector.js';

test('expandAndClampBox adds padding and clamps to viewport bounds', () => {
  const viewport = { width: 1280, height: 720, dpr: 1, title: 'T', url: 'https://a.test' };
  const box = expandAndClampBox({ x: 5, y: 10, width: 200, height: 100 }, viewport, 0.15);
  assert.equal(box.x, 0);
  assert.equal(box.y, 0);
  assert.ok(box.width > 200 && box.width <= 1280);
  assert.ok(box.height > 100 && box.height <= 720);
});

test('detectFocusRegion falls back to DOM heuristic when no API key is configured', async () => {
  const config = loadConfig();
  config.openaiApiKey = '';
  const viewport = { width: 1280, height: 720, dpr: 1, title: 'T', url: 'https://a.test' };

  const res = await detectFocusRegion('base64data', viewport, config, {
    domFallbackBox: { x: 400, y: 200, width: 300, height: 220 },
    hint: 'Need verification',
  });

  assert.equal(res.detected, true);
  assert.equal(res.source, 'dom-heuristic');
  assert.ok(res.box);
  assert.ok(res.box.width >= 300);
});

test('HandoffServer end-to-end WebSocket streaming, pointer forwarding, and resume', async () => {
  const config = loadConfig();
  config.port = 0; // ephemeral free port
  config.tunnelMode = 'off';
  config.openaiApiKey = '';
  config.notifications = {
    barkUrl: '',
    ntfyUrl: '',
    ntfyToken: '',
    feishuWebhookUrl: '',
    wecomWebhookUrl: '',
    telegramBotToken: '',
    telegramChatId: '',
    genericWebhookUrl: '',
  };

  const server = new HandoffServer(config);
  const bridge = new MockBrowserBridge();

  try {
    const { session, waitForCompletion } = await server.createHandoff(bridge, {
      reason: 'Unit test verification handoff',
      ttlSec: 30,
    });

    const port = server.getPort();
    assert.ok(port > 0);
    assert.equal(session.status, 'waiting');
    assert.ok(session.handoffUrl.includes(`/h/${session.token}`));

    // 1. Check H5 HTML page serves properly
    const htmlRes = await fetch(`http://127.0.0.1:${port}/h/${session.token}`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('Human Handoff'));

    // 2. Check session API does not leak token
    const apiRes = await fetch(`http://127.0.0.1:${port}/api/session/${session.token}`);
    assert.equal(apiRes.status, 200);
    const apiData = (await apiRes.json()) as Record<string, unknown>;
    assert.equal(apiData.token, undefined);
    assert.equal(apiData.reason, 'Unit test verification handoff');

    // 3. Connect WebSocket, receive init + frame, send pointer & key, then resume
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/handoff/${session.token}`);
    let gotInit = false;
    let gotFrame = false;

    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject);
      ws.on('message', (raw, isBinary) => {
        if (isBinary) {
          gotFrame = true;
          ws.send(JSON.stringify({ type: 'frame_ack' }));
          ws.send(
            JSON.stringify({
              type: 'pointer',
              event: { type: 'down', x: 512, y: 310, button: 'left' },
            })
          );
          ws.send(
            JSON.stringify({
              type: 'pointer',
              event: { type: 'move', x: 640, y: 310, button: 'left' },
            })
          );
          ws.send(
            JSON.stringify({
              type: 'pointer',
              event: { type: 'up', x: 640, y: 310, button: 'left' },
            })
          );
          ws.send(JSON.stringify({ type: 'key', event: { type: 'text', text: '123456' } }));
          ws.send(JSON.stringify({ type: 'action', action: 'resume', note: 'Verified by human' }));
          return;
        }
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'init') gotInit = true;
        if (msg.type === 'done') {
          assert.equal(msg.status, 'resumed');
          resolve();
        }
      });
    });

    const completed = await waitForCompletion();
    assert.equal(gotInit, true);
    assert.equal(gotFrame, true);
    assert.equal(completed.status, 'resumed');
    assert.equal(completed.note, 'Verified by human');
    assert.equal(bridge.pointerEvents.length, 3);
    assert.deepEqual(bridge.pointerEvents[0], { type: 'down', x: 512, y: 310, button: 'left' });
    assert.deepEqual(bridge.keyEvents[0], { type: 'text', text: '123456' });
  } finally {
    await bridge.close();
    await server.close();
  }
});

test('Direction A (remote) handoff serves Control Card, builds RustDesk deep link, and resumes cleanly', async () => {
  const config = loadConfig();
  config.port = 0;
  config.tunnelMode = 'off';
  config.provider = 'remote';
  config.remote = {
    app: 'rustdesk',
    deviceId: '123 456 789',
    deviceName: 'Gavin-PC',
    customDeepLink: '',
  };
  config.notifications = {
    barkUrl: '',
    ntfyUrl: '',
    ntfyToken: '',
    feishuWebhookUrl: '',
    wecomWebhookUrl: '',
    telegramBotToken: '',
    telegramChatId: '',
    genericWebhookUrl: '',
  };

  const server = new HandoffServer(config);
  try {
    const { session, waitForCompletion } = await server.createRemoteHandoff({
      reason: 'Edge 浏览器遇到人机验证',
      context: 'https://example.com/login',
      ttlSec: 30,
    });

    const port = server.getPort();
    assert.equal(session.provider, 'remote');
    assert.equal(session.remoteTarget?.deepLink, 'rustdesk://connection/new/123456789');

    const htmlRes = await fetch(`http://127.0.0.1:${port}/h/${session.token}`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('AI 远程接管控制卡'));

    const completeRes = await fetch(`http://127.0.0.1:${port}/api/session/${session.token}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '已通过验证' }),
    });
    assert.equal(completeRes.status, 200);

    const finalSession = await waitForCompletion();
    assert.equal(finalSession.status, 'resumed');
    assert.equal(finalSession.note, '已通过验证');
  } finally {
    await server.close();
  }
});

test('Auto-retry escalates reminders when missed and pauses once human opens the link', async () => {
  const config = loadConfig();
  config.port = 0;
  config.tunnelMode = 'off';
  config.provider = 'remote';
  config.notifications = {
    barkUrl: '',
    ntfyUrl: '',
    ntfyToken: '',
    feishuWebhookUrl: '',
    wecomWebhookUrl: '',
    telegramBotToken: '',
    telegramChatId: '',
    genericWebhookUrl: '',
  };

  const server = new HandoffServer(config);
  try {
    const { session, waitForCompletion } = await server.createRemoteHandoff({
      reason: 'Retry escalation test',
      maxRetries: 3,
      reminderIntervalSec: 0.12, // 120ms for fast unit test
      ttlSec: 15,
    });

    assert.equal(session.attempt, 1);
    assert.equal(session.maxAttempts, 4);

    // Wait ~300ms without opening: should have auto-retried at least once (attempt >= 2)
    await new Promise((r) => setTimeout(r, 320));
    const mid = server.getSessionById(session.id);
    assert.ok(mid && mid.attempt >= 2, `Expected attempt >= 2, got ${mid?.attempt}`);

    // Now simulate human opening the page -> status becomes 'connected', stopping further retries
    const port = server.getPort();
    await fetch(`http://127.0.0.1:${port}/h/${session.token}`);
    const afterOpen = server.getSessionById(session.id);
    assert.equal(afterOpen?.status, 'connected');
    const attemptWhenOpened = afterOpen!.attempt;

    await new Promise((r) => setTimeout(r, 260));
    const afterWait = server.getSessionById(session.id);
    assert.equal(afterWait?.attempt, attemptWhenOpened, 'Should not spam retries after human connects');

    // Complete session
    await fetch(`http://127.0.0.1:${port}/api/session/${session.token}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'recovered on retry' }),
    });
    const done = await waitForCompletion();
    assert.equal(done.status, 'resumed');
  } finally {
    await server.close();
  }
});
