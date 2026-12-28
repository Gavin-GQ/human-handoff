import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface WebRtcOfferResponse {
  sdp: string;
  type: string;
  screen: { width: number; height: number };
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3848;
      srv.close(() => resolve(port));
    });
    srv.once('error', reject);
  });
}

function resolveAgentPaths(): { pythonBin: string; scriptPath: string } {
  const root1 = path.resolve(__dirname, '../../webrtc-agent');
  const root2 = path.resolve(process.cwd(), 'webrtc-agent');
  const agentDir = fs.existsSync(root1) ? root1 : root2;
  const scriptPath = path.join(agentDir, 'server.py');

  const venvWin = path.join(agentDir, '.venv', 'Scripts', 'python.exe');
  const venvUnix = path.join(agentDir, '.venv', 'bin', 'python');
  let pythonBin = process.platform === 'win32' ? 'python' : 'python3';
  if (fs.existsSync(venvWin)) pythonBin = venvWin;
  else if (fs.existsSync(venvUnix)) pythonBin = venvUnix;

  return { pythonBin, scriptPath };
}

export class WebRtcSidecar {
  private child: ChildProcess | null = null;
  private port = 0;
  private screenSize = { width: 1920, height: 1080 };

  async start(): Promise<{ width: number; height: number }> {
    if (this.child && this.port > 0) {
      return this.screenSize;
    }

    const { pythonBin, scriptPath } = resolveAgentPaths();
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`WebRTC agent script not found at ${scriptPath}`);
    }

    this.port = await getFreePort();
    this.child = spawn(pythonBin, [scriptPath, '--host', '127.0.0.1', '--port', String(this.port)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    this.child.stderr?.on('data', (chunk) => {
      const text = chunk.toString('utf8').trim();
      if (text) console.error(`[webrtc-agent] ${text}`);
    });

    this.child.once('exit', () => {
      this.child = null;
    });

    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (!this.child) {
        throw new Error(
          'WebRTC Python agent exited early. Make sure dependencies are installed: webrtc-agent/.venv/Scripts/python.exe -m pip install -r webrtc-agent/requirements.txt'
        );
      }
      try {
        const res = await fetch(`http://127.0.0.1:${this.port}/health`, {
          signal: AbortSignal.timeout(1000),
        });
        if (res.ok) {
          const data = (await res.json()) as { ok: boolean; screen?: { width: number; height: number } };
          if (data.screen) this.screenSize = data.screen;
          console.error(
            `[webrtc-agent] Ready on 127.0.0.1:${this.port} (${this.screenSize.width}x${this.screenSize.height})`
          );
          return this.screenSize;
        }
      } catch {
        // Still starting
      }
      await new Promise((r) => setTimeout(r, 200));
    }

    await this.stop();
    throw new Error('Timed out waiting for WebRTC Python agent to start');
  }

  async exchangeOffer(payload: Record<string, unknown>): Promise<WebRtcOfferResponse> {
    if (!this.port) await this.start();
    const res = await fetch(`http://127.0.0.1:${this.port}/offer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(`WebRTC offer failed: HTTP ${res.status} ${await res.text()}`);
    }
    return (await res.json()) as WebRtcOfferResponse;
  }

  async sendInput(payload: Record<string, unknown>): Promise<void> {
    if (!this.port) return;
    await fetch(`http://127.0.0.1:${this.port}/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    });
  }

  async stopSessions(): Promise<void> {
    if (!this.port) return;
    await fetch(`http://127.0.0.1:${this.port}/stop`, {
      method: 'POST',
      signal: AbortSignal.timeout(2000),
    }).catch(() => {});
  }

  async stop(): Promise<void> {
    await this.stopSessions();
    if (this.child && !this.child.killed) {
      this.child.kill();
    }
    this.child = null;
    this.port = 0;
  }
}
