import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';

export type TunnelMode = 'off' | 'auto' | 'cloudflared' | 'localhost-run';

export interface ActiveTunnel {
  url: string;
  provider: 'cloudflared' | 'localhost-run';
  close: () => Promise<void>;
}

export async function startPublicTunnel(
  port: number,
  mode: TunnelMode
): Promise<ActiveTunnel | null> {
  if (mode === 'off') return null;

  if (mode === 'cloudflared') {
    return spawnCloudflared(port);
  }
  if (mode === 'localhost-run') {
    return spawnLocalhostRun(port);
  }

  // auto: try cloudflared first, fall back to built-in ssh + localhost.run
  try {
    return await spawnCloudflared(port);
  } catch {
    console.error('[tunnel] cloudflared not available, falling back to built-in SSH tunnel (localhost.run)...');
    return await spawnLocalhostRun(port);
  }
}

function resolveCloudflaredBin(): string {
  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) return p;
    }
  }
  return 'cloudflared';
}

function spawnCloudflared(port: number): Promise<ActiveTunnel> {
  return spawnAndMatchUrl({
    provider: 'cloudflared',
    command: resolveCloudflaredBin(),
    args: ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`],
    regex: /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i,
    readyRegex: /Registered tunnel connection/i,
    postReadyDelayMs: 1500,
    timeoutMs: 25000,
  });
}

function spawnLocalhostRun(port: number): Promise<ActiveTunnel> {
  const nullDev = process.platform === 'win32' ? 'NUL' : '/dev/null';
  return spawnAndMatchUrl({
    provider: 'localhost-run',
    command: 'ssh',
    args: [
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      `UserKnownHostsFile=${nullDev}`,
      '-o',
      'ServerAliveInterval=30',
      '-o',
      'ExitOnForwardFailure=yes',
      '-R',
      `80:127.0.0.1:${port}`,
      'nokey@localhost.run',
    ],
    regex: /https:\/\/[a-z0-9.-]+\.lhr\.life/i,
    timeoutMs: 15000,
  });
}

function spawnAndMatchUrl(opts: {
  provider: 'cloudflared' | 'localhost-run';
  command: string;
  args: string[];
  regex: RegExp;
  readyRegex?: RegExp;
  postReadyDelayMs?: number;
  timeoutMs: number;
}): Promise<ActiveTunnel> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn(opts.command, opts.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    let outputBuf = '';
    let matchedUrl: string | null = null;

    const finish = (url: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const delay = opts.postReadyDelayMs || 0;
      setTimeout(() => {
        console.error(`[tunnel] Public HTTPS tunnel ready (${opts.provider}): ${url}`);
        resolve({
          url,
          provider: opts.provider,
          close: async () => {
            if (!child.killed) {
              child.kill();
            }
          },
        });
      }, delay);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      if (matchedUrl) {
        finish(matchedUrl);
        return;
      }
      settled = true;
      child.kill();
      reject(new Error(`Tunnel (${opts.provider}) timed out after ${opts.timeoutMs}ms`));
    }, opts.timeoutMs);

    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      outputBuf += text;
      if (!matchedUrl) {
        const match = outputBuf.match(opts.regex);
        if (match) {
          matchedUrl = match[0].replace(/\/+$/, '');
        }
      }
      if (matchedUrl && (!opts.readyRegex || opts.readyRegex.test(outputBuf))) {
        finish(matchedUrl);
      }
    };

    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.once('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Tunnel (${opts.provider}) exited early with code ${code}`));
    });
  });
}
