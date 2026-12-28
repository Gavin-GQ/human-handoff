import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { buildRemoteTarget, type AppConfig } from '../config.js';
import { notifyHuman, type NotifyChannelResult } from '../notify/notifier.js';
import { startPublicTunnel, type ActiveTunnel } from '../tunnel/tunnel.js';
import { WebRtcSidecar } from '../webrtc/sidecar.js';
import type {
  BoundingBox,
  BrowserBridge,
  HandoffSession,
  HandoffStatus,
  RemoteKeyEvent,
  RemotePointerEvent,
  ScreencastFrame,
} from '../types.js';
import { detectFocusRegion } from '../vision/detector.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface ClientState {
  ws: WebSocket;
  inFlight: boolean;
  pendingFrame: ScreencastFrame | null;
  inFlightTimer: NodeJS.Timeout | null;
}

interface InternalSession {
  data: HandoffSession;
  bridge: BrowserBridge | null;
  clients: Map<WebSocket, ClientState>;
  timer: NodeJS.Timeout;
  reminderTimer: NodeJS.Timeout | null;
  resolveWait: (session: HandoffSession) => void;
  promise: Promise<HandoffSession>;
  screencastActive: boolean;
  latestFrame: ScreencastFrame | null;
}

export interface CreateHandoffOptions {
  reason: string;
  context?: string;
  ttlSec?: number;
  maxRetries?: number;
  reminderIntervalSec?: number;
  manualBox?: BoundingBox | null;
}

export interface CreatedHandoff {
  session: HandoffSession;
  notifications: NotifyChannelResult[];
  waitForCompletion: () => Promise<HandoffSession>;
}

export class HandoffServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private sessions = new Map<string, InternalSession>(); // keyed by token
  private sessionsById = new Map<string, InternalSession>();
  private htmlPath: string;
  private controlHtmlPath: string;
  private webrtcHtmlPath: string;
  private actualPort: number;
  private tunnel: ActiveTunnel | null = null;
  private webrtcSidecar: WebRtcSidecar | null = null;

  constructor(private readonly config: AppConfig) {
    this.actualPort = config.port;
    const cdp1 = path.resolve(__dirname, '../../public/index.html');
    const cdp2 = path.resolve(process.cwd(), 'public/index.html');
    this.htmlPath = fs.existsSync(cdp1) ? cdp1 : cdp2;

    const ctrl1 = path.resolve(__dirname, '../../public/control.html');
    const ctrl2 = path.resolve(process.cwd(), 'public/control.html');
    this.controlHtmlPath = fs.existsSync(ctrl1) ? ctrl1 : ctrl2;

    const rtc1 = path.resolve(__dirname, '../../public/webrtc.html');
    const rtc2 = path.resolve(process.cwd(), 'public/webrtc.html');
    this.webrtcHtmlPath = fs.existsSync(rtc1) ? rtc1 : rtc2;
  }

  async start(): Promise<void> {
    if (this.server) return;

    this.server = http.createServer((req, res) => {
      this.handleHttp(req, res).catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: (err as Error).message }));
      });
    });

    this.wss = new WebSocketServer({ noServer: true });

    this.server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url || '/', 'http://localhost');
      const match = url.pathname.match(/^\/ws\/handoff\/([a-f0-9]+)$/);
      if (!match) {
        socket.destroy();
        return;
      }
      const token = match[1];
      const internal = this.sessions.get(token);
      if (!internal || this.isTerminal(internal.data.status)) {
        socket.write('HTTP/1.1 410 Gone\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss!.handleUpgrade(req, socket, head, (ws) => {
        this.attachClient(internal, ws);
      });
    });

    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.config.port, this.config.host, () => {
        const addr = this.server!.address();
        if (addr && typeof addr === 'object') {
          this.actualPort = addr.port;
        }
        resolve();
      });
    });

    if (this.config.tunnelMode !== 'off' && !process.env.HANDOFF_PUBLIC_URL) {
      try {
        this.tunnel = await startPublicTunnel(this.actualPort, this.config.tunnelMode);
      } catch (err) {
        console.error('[tunnel] Failed to start public tunnel, using LAN URL:', (err as Error).message);
      }
    }
  }

  getPort(): number {
    return this.actualPort;
  }

  getBaseUrl(): string {
    if (this.tunnel) {
      return this.tunnel.url;
    }
    if (this.config.port === 0) {
      return `http://127.0.0.1:${this.actualPort}`;
    }
    return this.config.publicUrl;
  }

  /**
   * Direction A (Recommended): Browser-agnostic remote desktop handoff (RustDesk / ToDesk / AnyDesk / etc.).
   * Works with ANY browser (Edge, Chrome, Firefox, Safari) and ANY desktop app without CDP debugging ports.
   */
  async createRemoteHandoff(options: CreateHandoffOptions): Promise<CreatedHandoff> {
    await this.start();

    const id = `hf_${crypto.randomBytes(6).toString('hex')}`;
    const token = crypto.randomBytes(20).toString('hex');
    const now = Date.now();
    const maxRetries = options.maxRetries ?? this.config.maxRetries;
    const maxAttempts = 1 + Math.max(0, maxRetries);
    const reminderIntervalMs = Math.max(100, (options.reminderIntervalSec ?? this.config.reminderIntervalSec) * 1000);
    const baseTtlMs = Math.max(15, options.ttlSec || this.config.sessionTtlSec) * 1000;
    const totalTtlMs = Math.max(baseTtlMs, maxAttempts * reminderIntervalMs + 60_000);
    const handoffUrl = `${this.getBaseUrl()}/h/${token}`;
    const remoteTarget = buildRemoteTarget(this.config.remote);

    const sessionData: HandoffSession = {
      id,
      token,
      provider: 'remote',
      reason: options.reason,
      context: options.context,
      status: 'waiting',
      attempt: 1,
      maxAttempts,
      createdAt: now,
      expiresAt: now + totalTtlMs,
      handoffUrl,
      remoteTarget,
      viewport: { width: 0, height: 0, dpr: 1, title: remoteTarget.deviceName, url: options.context || '' },
      focusBox: null,
      detection: null,
    };

    return this.registerAndNotify(sessionData, null, null, totalTtlMs, reminderIntervalMs);
  }

  /**
   * Stage 2 (Direction B): System-level WebRTC desktop streaming + OS-level real mouse/keyboard.
   * Zero mobile app installation required — works in any mobile browser across Edge, Chrome, Firefox & desktop apps.
   */
  async createWebRtcHandoff(options: CreateHandoffOptions): Promise<CreatedHandoff> {
    await this.start();

    if (!this.webrtcSidecar) {
      this.webrtcSidecar = new WebRtcSidecar();
    }
    const screen = await this.webrtcSidecar.start();

    const id = `hf_${crypto.randomBytes(6).toString('hex')}`;
    const token = crypto.randomBytes(20).toString('hex');
    const now = Date.now();
    const maxRetries = options.maxRetries ?? this.config.maxRetries;
    const maxAttempts = 1 + Math.max(0, maxRetries);
    const reminderIntervalMs = Math.max(100, (options.reminderIntervalSec ?? this.config.reminderIntervalSec) * 1000);
    const baseTtlMs = Math.max(15, options.ttlSec || this.config.sessionTtlSec) * 1000;
    const totalTtlMs = Math.max(baseTtlMs, maxAttempts * reminderIntervalMs + 60_000);
    const handoffUrl = `${this.getBaseUrl()}/h/${token}`;

    const sessionData: HandoffSession = {
      id,
      token,
      provider: 'webrtc',
      reason: options.reason,
      context: options.context,
      status: 'waiting',
      attempt: 1,
      maxAttempts,
      createdAt: now,
      expiresAt: now + totalTtlMs,
      handoffUrl,
      remoteTarget: null,
      viewport: {
        width: screen.width,
        height: screen.height,
        dpr: 1,
        title: `${this.config.remote.deviceName} (WebRTC)`,
        url: options.context || '',
      },
      focusBox: null,
      detection: null,
    };

    return this.registerAndNotify(sessionData, null, null, totalTtlMs, reminderIntervalMs);
  }

  async createHandoff(
    bridge: BrowserBridge,
    options: CreateHandoffOptions
  ): Promise<CreatedHandoff> {
    await this.start();

    const viewport = await bridge.getViewport();
    const [screenshot, domBox] = await Promise.all([
      bridge.captureScreenshot().catch(() => ''),
      bridge.detectModalBoxHeuristic().catch(() => null),
    ]);

    const detection = await detectFocusRegion(screenshot, viewport, this.config, {
      manualBox: options.manualBox,
      domFallbackBox: domBox,
      hint: options.reason,
    });

    const id = `hf_${crypto.randomBytes(6).toString('hex')}`;
    const token = crypto.randomBytes(20).toString('hex');
    const now = Date.now();
    const maxRetries = options.maxRetries ?? this.config.maxRetries;
    const maxAttempts = 1 + Math.max(0, maxRetries);
    const reminderIntervalMs = Math.max(100, (options.reminderIntervalSec ?? this.config.reminderIntervalSec) * 1000);
    const baseTtlMs = Math.max(15, options.ttlSec || this.config.sessionTtlSec) * 1000;
    const totalTtlMs = Math.max(baseTtlMs, maxAttempts * reminderIntervalMs + 60_000);
    const handoffUrl = `${this.getBaseUrl()}/h/${token}`;

    const sessionData: HandoffSession = {
      id,
      token,
      provider: 'cdp',
      reason: options.reason,
      context: options.context,
      status: 'waiting',
      attempt: 1,
      maxAttempts,
      createdAt: now,
      expiresAt: now + totalTtlMs,
      handoffUrl,
      remoteTarget: null,
      viewport,
      focusBox: detection.box,
      detection,
    };

    const initialFrame = screenshot
      ? { data: screenshot, width: viewport.width, height: viewport.height, timestamp: now }
      : null;

    return this.registerAndNotify(sessionData, bridge, initialFrame, totalTtlMs, reminderIntervalMs);
  }

  private async registerAndNotify(
    sessionData: HandoffSession,
    bridge: BrowserBridge | null,
    initialFrame: ScreencastFrame | null,
    totalTtlMs: number,
    reminderIntervalMs: number
  ): Promise<CreatedHandoff> {
    let resolveWait!: (s: HandoffSession) => void;
    const promise = new Promise<HandoffSession>((resolve) => {
      resolveWait = resolve;
    });

    const timer = setTimeout(() => {
      this.finishSession(sessionData.token, 'timeout', 'Timed out waiting for human completion').catch(
        () => {}
      );
    }, totalTtlMs);

    const internal: InternalSession = {
      data: sessionData,
      bridge,
      clients: new Map(),
      timer,
      reminderTimer: null,
      resolveWait,
      promise,
      screencastActive: false,
      latestFrame: initialFrame,
    };

    if (sessionData.maxAttempts > 1) {
      internal.reminderTimer = setInterval(() => {
        if (this.isTerminal(internal.data.status)) {
          if (internal.reminderTimer) clearInterval(internal.reminderTimer);
          return;
        }
        // If user already opened the page and is actively working, do not spam reminders!
        if (internal.data.status === 'connected') {
          return;
        }
        if (internal.data.attempt >= internal.data.maxAttempts) {
          if (internal.reminderTimer) clearInterval(internal.reminderTimer);
          return;
        }
        internal.data.attempt += 1;
        notifyHuman(internal.data, this.config).catch(() => {});
      }, reminderIntervalMs);
    }

    this.sessions.set(sessionData.token, internal);
    this.sessionsById.set(sessionData.id, internal);

    const notifications = await notifyHuman(sessionData, this.config);

    return {
      session: { ...sessionData },
      notifications,
      waitForCompletion: () => promise,
    };
  }

  getSessionById(id: string): HandoffSession | null {
    const internal = this.sessionsById.get(id);
    if (!internal) return null;
    return { ...internal.data };
  }

  listSessions(): HandoffSession[] {
    return Array.from(this.sessionsById.values()).map((s) => ({ ...s.data }));
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          activeSessions: Array.from(this.sessions.values()).filter(
            (s) => !this.isTerminal(s.data.status)
          ).length,
          visionModel: this.config.visionModel,
        })
      );
      return;
    }

    const pageMatch = pathname.match(/^\/h\/([a-f0-9]+)\/?$/);
    if (req.method === 'GET' && pageMatch) {
      const internal = this.sessions.get(pageMatch[1]);
      const provider = internal?.data.provider || 'remote';
      if (internal && internal.data.status === 'waiting' && provider !== 'cdp') {
        internal.data.status = 'connected';
      }
      const targetHtml =
        provider === 'webrtc'
          ? this.webrtcHtmlPath
          : provider === 'cdp'
            ? this.htmlPath
            : this.controlHtmlPath;
      const html = fs.readFileSync(targetHtml, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
      return;
    }

    const offerMatch = pathname.match(/^\/api\/session\/([a-f0-9]+)\/offer$/);
    if (req.method === 'POST' && offerMatch) {
      const internal = this.sessions.get(offerMatch[1]);
      if (!internal || this.isTerminal(internal.data.status) || internal.data.provider !== 'webrtc') {
        res.writeHead(410, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'WebRTC session inactive' }));
        return;
      }
      if (!this.webrtcSidecar) {
        this.webrtcSidecar = new WebRtcSidecar();
        await this.webrtcSidecar.start();
      }
      const body = await readJsonBody(req);
      const iceServers: Array<Record<string, unknown>> = [];
      if (this.config.webrtc.turnUrl) {
        iceServers.push({
          urls: this.config.webrtc.turnUrl,
          username: this.config.webrtc.turnUsername || undefined,
          credential: this.config.webrtc.turnCredential || undefined,
        });
      }
      const answer = await this.webrtcSidecar.exchangeOffer({
        sdp: body.sdp,
        type: body.type,
        fps: this.config.webrtc.fps,
        iceServers,
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(answer));
      return;
    }

    const frameMatch = pathname.match(/^\/api\/frame\/([a-f0-9]+)$/);
    if (req.method === 'GET' && frameMatch) {
      const internal = this.sessions.get(frameMatch[1]);
      if (!internal || !internal.latestFrame) {
        res.writeHead(404);
        res.end();
        return;
      }
      const buf = Buffer.from(internal.latestFrame.data, 'base64');
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': buf.length,
        'Cache-Control': 'no-store',
      });
      res.end(buf);
      return;
    }

    const infoMatch = pathname.match(/^\/api\/session\/([a-f0-9]+)$/);
    if (req.method === 'GET' && infoMatch) {
      const internal = this.sessions.get(infoMatch[1]);
      if (!internal) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }
      const { token: _omit, ...safeSession } = internal.data;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(safeSession));
      return;
    }

    const inputMatch = pathname.match(/^\/api\/session\/([a-f0-9]+)\/input$/);
    if (req.method === 'POST' && inputMatch) {
      const internal = this.sessions.get(inputMatch[1]);
      if (!internal || this.isTerminal(internal.data.status)) {
        res.writeHead(410, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Session inactive' }));
        return;
      }
      const body = await readJsonBody(req);
      if (internal.data.provider === 'webrtc' && this.webrtcSidecar) {
        await this.webrtcSidecar.sendInput(body);
      } else if (internal.bridge && body.type === 'pointer' && body.event) {
        await internal.bridge.dispatchPointer(body.event as RemotePointerEvent);
        if ((body.event as RemotePointerEvent).type === 'up') {
          this.scheduleFreshFrame(internal, 180);
        }
      } else if (internal.bridge && body.type === 'key' && body.event) {
        await internal.bridge.dispatchKey(body.event as RemoteKeyEvent);
        this.scheduleFreshFrame(internal, 180);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    const actionMatch = pathname.match(/^\/api\/session\/([a-f0-9]+)\/(complete|cancel)$/);
    if (req.method === 'POST' && actionMatch) {
      const token = actionMatch[1];
      const action = actionMatch[2];
      const internal = this.sessions.get(token);
      if (!internal) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Session not found' }));
        return;
      }
      const body = await readJsonBody(req);
      const status: HandoffStatus = action === 'complete' ? 'resumed' : 'cancelled';
      const updated = await this.finishSession(
        token,
        status,
        typeof body.note === 'string' ? body.note : undefined
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, status: updated.status, durationMs: updated.durationMs }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  }

  private scheduleFreshFrame(internal: InternalSession, delayMs: number): void {
    const requestedAt = Date.now();
    setTimeout(() => {
      if (!internal.bridge || this.isTerminal(internal.data.status) || internal.clients.size === 0) return;
      // Skip extra screenshot if screencast already pushed a newer frame after the click
      if (internal.latestFrame && internal.latestFrame.timestamp > requestedAt) return;
      internal.bridge
        .captureScreenshot()
        .then((data) => {
          if (!data || this.isTerminal(internal.data.status)) return;
          const frame: ScreencastFrame = {
            data,
            width: internal.data.viewport.width,
            height: internal.data.viewport.height,
            timestamp: Date.now(),
          };
          internal.latestFrame = frame;
          for (const client of internal.clients.values()) {
            this.queueFrameForClient(client, frame);
          }
        })
        .catch(() => {});
    }, delayMs);
  }

  private queueFrameForClient(client: ClientState, frame: ScreencastFrame): void {
    client.pendingFrame = frame;
    this.flushClientFrame(client);
  }

  private flushClientFrame(client: ClientState): void {
    if (client.inFlight || !client.pendingFrame) return;
    if (client.ws.readyState !== WebSocket.OPEN) return;

    const frame = client.pendingFrame;
    client.pendingFrame = null;
    client.inFlight = true;

    if (client.inFlightTimer) clearTimeout(client.inFlightTimer);
    client.inFlightTimer = setTimeout(() => {
      client.inFlight = false;
      this.flushClientFrame(client);
    }, 5000);

    // Send raw binary JPEG buffer (33% smaller than base64 JSON, zero client JSON.parse overhead)
    const buf = Buffer.from(frame.data, 'base64');
    client.ws.send(buf, { binary: true }, (err) => {
      if (err) {
        client.inFlight = false;
        if (client.inFlightTimer) {
          clearTimeout(client.inFlightTimer);
          client.inFlightTimer = null;
        }
      }
    });
  }

  private attachClient(internal: InternalSession, ws: WebSocket): void {
    const clientState: ClientState = {
      ws,
      inFlight: false,
      pendingFrame: null,
      inFlightTimer: null,
    };
    internal.clients.set(ws, clientState);
    if (internal.data.status === 'waiting') {
      internal.data.status = 'connected';
    }

    const { token: _omit, ...safeSession } = internal.data;
    ws.send(JSON.stringify({ type: 'init', session: safeSession }));

    // Immediately send cached initial frame (1-in-flight flow control prevents SSH tunnel bufferbloat)
    if (internal.latestFrame) {
      this.queueFrameForClient(clientState, internal.latestFrame);
    }

    if (!internal.screencastActive && internal.bridge) {
      internal.screencastActive = true;
      internal.bridge
        .startScreencast((frame) => {
          internal.latestFrame = frame;
          for (const client of internal.clients.values()) {
            this.queueFrameForClient(client, frame);
          }
        })
        .catch((err) => {
          console.error('[handoff] Failed to start screencast:', (err as Error).message);
        });
    }

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'frame_ack') {
          clientState.inFlight = false;
          if (clientState.inFlightTimer) {
            clearTimeout(clientState.inFlightTimer);
            clientState.inFlightTimer = null;
          }
          this.flushClientFrame(clientState);
          return;
        }
        if (this.isTerminal(internal.data.status)) return;

        if (internal.bridge && msg.type === 'pointer' && msg.event) {
          const ev = msg.event as RemotePointerEvent;
          await internal.bridge.dispatchPointer(ev);
          if (ev.type === 'up') {
            this.scheduleFreshFrame(internal, 180);
          }
        } else if (internal.bridge && msg.type === 'key' && msg.event) {
          await internal.bridge.dispatchKey(msg.event as RemoteKeyEvent);
          this.scheduleFreshFrame(internal, 180);
        } else if (msg.type === 'action') {
          if (msg.action === 'resume') {
            await this.finishSession(internal.data.token, 'resumed', msg.note);
          } else if (msg.action === 'cancel') {
            await this.finishSession(internal.data.token, 'cancelled', msg.note);
          }
        }
      } catch (err) {
        console.error('[handoff] WS message error:', (err as Error).message);
      }
    });

    ws.on('close', () => {
      if (clientState.inFlightTimer) {
        clearTimeout(clientState.inFlightTimer);
        clientState.inFlightTimer = null;
      }
      internal.clients.delete(ws);
      if (internal.clients.size === 0 && internal.screencastActive && internal.bridge) {
        internal.screencastActive = false;
        internal.bridge.stopScreencast().catch(() => {});
      }
    });
  }

  private async finishSession(
    token: string,
    status: HandoffStatus,
    note?: string
  ): Promise<HandoffSession> {
    const internal = this.sessions.get(token);
    if (!internal) {
      throw new Error('Session not found');
    }
    if (this.isTerminal(internal.data.status)) {
      return { ...internal.data };
    }

    clearTimeout(internal.timer);
    if (internal.reminderTimer) {
      clearInterval(internal.reminderTimer);
      internal.reminderTimer = null;
    }
    internal.data.status = status;
    internal.data.note = note;
    internal.data.durationMs = Date.now() - internal.data.createdAt;

    if (internal.screencastActive && internal.bridge) {
      internal.screencastActive = false;
      await internal.bridge.stopScreencast().catch(() => {});
    }
    if (internal.data.provider === 'webrtc' && this.webrtcSidecar) {
      await this.webrtcSidecar.stopSessions().catch(() => {});
    }

    const donePayload = JSON.stringify({
      type: 'done',
      status,
      durationMs: internal.data.durationMs,
    });
    for (const client of internal.clients.values()) {
      if (client.inFlightTimer) {
        clearTimeout(client.inFlightTimer);
        client.inFlightTimer = null;
      }
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(donePayload);
        client.ws.close();
      }
    }
    internal.clients.clear();

    const snapshot = { ...internal.data };
    internal.resolveWait(snapshot);
    return snapshot;
  }

  private isTerminal(status: HandoffStatus): boolean {
    return status === 'resumed' || status === 'cancelled' || status === 'timeout';
  }

  async close(): Promise<void> {
    for (const [token, internal] of this.sessions) {
      if (!this.isTerminal(internal.data.status)) {
        await this.finishSession(token, 'cancelled', 'Server shutting down').catch(() => {});
      }
    }
    if (this.webrtcSidecar) {
      await this.webrtcSidecar.stop().catch(() => {});
      this.webrtcSidecar = null;
    }
    if (this.tunnel) {
      await this.tunnel.close().catch(() => {});
      this.tunnel = null;
    }
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}
