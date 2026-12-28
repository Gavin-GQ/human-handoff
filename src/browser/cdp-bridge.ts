import WebSocket from 'ws';
import type {
  BoundingBox,
  BrowserBridge,
  RemoteKeyEvent,
  RemotePointerEvent,
  ScreencastFrame,
  ViewportInfo,
} from '../types.js';

export interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

interface PendingCommand {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
}

export async function listCdpTargets(cdpUrl: string): Promise<CdpTargetInfo[]> {
  const res = await fetch(`${cdpUrl}/json/list`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    throw new Error(`Failed to list CDP targets from ${cdpUrl}: HTTP ${res.status}`);
  }
  const targets = (await res.json()) as CdpTargetInfo[];
  return targets.filter((t) => t.type === 'page' && Boolean(t.webSocketDebuggerUrl));
}

export class CdpBrowserBridge implements BrowserBridge {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCommand>();
  private frameListener: ((frame: ScreencastFrame) => void) | null = null;
  private isMouseDown = false;
  private activeButton: 'left' | 'right' | 'middle' = 'left';

  constructor(private readonly cdpUrl: string) {}

  async connect(targetId?: string): Promise<CdpTargetInfo> {
    const targets = await listCdpTargets(this.cdpUrl);
    if (targets.length === 0) {
      throw new Error(
        `No active browser page targets found at ${this.cdpUrl}. Launch Chrome with --remote-debugging-port=9222`
      );
    }

    const target =
      (targetId ? targets.find((t) => t.id === targetId) : undefined) ||
      targets.find((t) => !t.url.startsWith('devtools://') && !t.url.startsWith('chrome-extension://')) ||
      targets[0];

    if (!target.webSocketDebuggerUrl) {
      throw new Error(`Selected CDP target "${target.title}" has no webSocketDebuggerUrl`);
    }

    await this.openSocket(target.webSocketDebuggerUrl);
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    return target;
  }

  private openSocket(wsUrl: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.once('open', () => resolve());
      ws.once('error', (err) => reject(err));

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf8'));
          if (typeof msg.id === 'number') {
            const cmd = this.pending.get(msg.id);
            if (cmd) {
              this.pending.delete(msg.id);
              if (msg.error) {
                cmd.reject(new Error(`CDP error (${msg.error.code}): ${msg.error.message}`));
              } else {
                cmd.resolve(msg.result);
              }
            }
          } else if (msg.method === 'Page.screencastFrame' && msg.params) {
            const { data, metadata, sessionId } = msg.params;
            this.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
            if (this.frameListener) {
              this.frameListener({
                data,
                width: metadata?.deviceWidth || 1280,
                height: metadata?.deviceHeight || 720,
                timestamp: Date.now(),
              });
            }
          }
        } catch {
          // Ignore malformed CDP payloads
        }
      });

      ws.on('close', () => {
        for (const [, cmd] of this.pending) {
          cmd.reject(new Error('CDP WebSocket closed'));
        }
        this.pending.clear();
      });
    });
  }

  private send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket is not connected'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws!.send(JSON.stringify({ id, method, params }), (err) => {
        if (err) {
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  async getViewport(): Promise<ViewportInfo> {
    const result = await this.send('Runtime.evaluate', {
      expression: `JSON.stringify({
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
        title: document.title || '',
        url: window.location.href || ''
      })`,
      returnByValue: true,
    });
    const parsed = JSON.parse(result?.result?.value || '{}');
    return {
      width: Number(parsed.width) || 1280,
      height: Number(parsed.height) || 720,
      dpr: Number(parsed.dpr) || 1,
      title: String(parsed.title || ''),
      url: String(parsed.url || ''),
    };
  }

  async captureScreenshot(): Promise<string> {
    const vp = await this.getViewport().catch(() => null);
    const params: Record<string, unknown> = {
      format: 'jpeg',
      quality: 50,
    };
    if (vp && vp.width > 800) {
      params.clip = {
        x: 0,
        y: 0,
        width: vp.width,
        height: vp.height,
        scale: Math.min(1, 800 / vp.width),
      };
    }
    const res = await this.send('Page.captureScreenshot', params);
    return String(res.data || '');
  }

  async detectModalBoxHeuristic(): Promise<BoundingBox | null> {
    const script = `(() => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const candidates = [];
      const selectors = [
        '[role="dialog"]',
        '[aria-modal="true"]',
        'iframe[src*="captcha" i]',
        'iframe[src*="challenge" i]',
        'iframe[src*="turnstile" i]',
        'iframe[src*="verify" i]',
        'iframe[title*="challenge" i]',
        'iframe[title*="verify" i]',
        '.modal',
        '.dialog',
        '[class*="verify" i]',
        '[class*="captcha" i]',
        '[id*="verify" i]',
        '[id*="captcha" i]'
      ];
      const seen = new Set();
      for (const sel of selectors) {
        for (const el of document.querySelectorAll(sel)) {
          if (seen.has(el)) continue;
          seen.add(el);
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 120 || r.height < 60) continue;
          if (r.width > vw * 0.96 && r.height > vh * 0.96) continue;
          const z = parseInt(style.zIndex, 10) || 0;
          candidates.push({ x: r.left, y: r.top, width: r.width, height: r.height, z, area: r.width * r.height });
        }
      }
      if (candidates.length === 0) return null;
      candidates.sort((a, b) => (b.z - a.z) || (b.area - a.area));
      const best = candidates[0];
      const pad = 24;
      const x = Math.max(0, Math.round(best.x - pad));
      const y = Math.max(0, Math.round(best.y - pad));
      const width = Math.min(vw - x, Math.round(best.width + pad * 2));
      const height = Math.min(vh - y, Math.round(best.height + pad * 2));
      return JSON.stringify({ x, y, width, height });
    })()`;

    try {
      const result = await this.send('Runtime.evaluate', {
        expression: script,
        returnByValue: true,
      });
      if (!result?.result?.value) return null;
      return JSON.parse(result.result.value) as BoundingBox;
    } catch {
      return null;
    }
  }

  async startScreencast(onFrame: (frame: ScreencastFrame) => void): Promise<void> {
    this.frameListener = onFrame;
    await this.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 50,
      maxWidth: 800,
      maxHeight: 600,
      everyNthFrame: 2,
    });
  }

  async stopScreencast(): Promise<void> {
    this.frameListener = null;
    try {
      await this.send('Page.stopScreencast');
    } catch {
      // ignore if already stopped or disconnected
    }
  }

  async dispatchPointer(event: RemotePointerEvent): Promise<void> {
    const x = Math.round(event.x);
    const y = Math.round(event.y);
    const button = event.button || 'left';

    if (event.type === 'down') {
      this.isMouseDown = true;
      this.activeButton = button;
      // Pipeline mouseMoved + mousePressed without waiting between them for lower click latency
      const moveP = this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: 'none',
        buttons: 0,
      });
      const downP = this.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button,
        buttons: button === 'left' ? 1 : 2,
        clickCount: 1,
      });
      await Promise.all([moveP, downP]);
    } else if (event.type === 'move') {
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: this.isMouseDown ? this.activeButton : 'none',
        buttons: this.isMouseDown ? (this.activeButton === 'left' ? 1 : 2) : 0,
      });
    } else if (event.type === 'up') {
      this.isMouseDown = false;
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button,
        buttons: 0,
        clickCount: 1,
      });
    } else if (event.type === 'wheel') {
      await this.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x,
        y,
        deltaX: 0,
        deltaY: event.deltaY || 0,
      });
    }
  }

  async dispatchKey(event: RemoteKeyEvent): Promise<void> {
    if (event.type === 'text' && event.text) {
      await this.send('Input.insertText', { text: event.text });
      return;
    }
    if (event.type === 'key' && event.key) {
      const keyMap: Record<string, { code: string; windowsVirtualKeyCode: number }> = {
        Enter: { code: 'Enter', windowsVirtualKeyCode: 13 },
        Backspace: { code: 'Backspace', windowsVirtualKeyCode: 8 },
        Tab: { code: 'Tab', windowsVirtualKeyCode: 9 },
        Escape: { code: 'Escape', windowsVirtualKeyCode: 27 },
      };
      const mapped = keyMap[event.key];
      await this.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: event.key,
        code: mapped?.code || event.key,
        windowsVirtualKeyCode: mapped?.windowsVirtualKeyCode || 0,
      });
      await this.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: event.key,
        code: mapped?.code || event.key,
        windowsVirtualKeyCode: mapped?.windowsVirtualKeyCode || 0,
      });
    }
  }

  async close(): Promise<void> {
    await this.stopScreencast();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
    this.ws = null;
  }
}
