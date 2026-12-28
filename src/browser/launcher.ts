import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface BrowserCandidate {
  id: string;
  name: string;
  paths: string[];
}

const WINDOWS_BROWSERS: BrowserCandidate[] = [
  {
    id: 'edge',
    name: 'Microsoft Edge',
    paths: [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ],
  },
  {
    id: 'chrome',
    name: 'Google Chrome',
    paths: [
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(os.homedir(), 'AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'),
    ],
  },
  {
    id: 'brave',
    name: 'Brave',
    paths: [
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
      path.join(os.homedir(), 'AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
    ],
  },
];

const MAC_BROWSERS: BrowserCandidate[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    paths: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    paths: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
  },
  {
    id: 'brave',
    name: 'Brave',
    paths: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
  },
];

export function detectInstalledBrowsers(): Array<{ id: string; name: string; bin: string }> {
  const list = process.platform === 'win32' ? WINDOWS_BROWSERS : MAC_BROWSERS;
  const found: Array<{ id: string; name: string; bin: string }> = [];
  for (const b of list) {
    const hit = b.paths.find((p) => fs.existsSync(p));
    if (hit) found.push({ id: b.id, name: b.name, bin: hit });
  }
  return found;
}

async function main() {
  const preferred = (process.argv[2] || '').toLowerCase();
  const port = Number(process.env.CDP_PORT || 9222);
  const installed = detectInstalledBrowsers();

  if (installed.length === 0) {
    console.error('[launch] 未检测到已安装的 Edge / Chrome / Brave 浏览器，请手动带 --remote-debugging-port=9222 启动。');
    process.exit(1);
  }

  const chosen =
    (preferred ? installed.find((b) => b.id === preferred) : undefined) || installed[0];

  const profileDir = path.join(os.tmpdir(), `human-handoff-${chosen.id}-profile`);
  console.error(`[launch] 检测到浏览器：${installed.map((b) => `${b.name}(${b.id})`).join(', ')}`);
  console.error(`[launch] 正在启动 ${chosen.name}（CDP 端口 ${port}）...`);

  const child = spawn(
    chosen.bin,
    [`--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, 'https://www.baidu.com'],
    { detached: true, stdio: 'ignore' }
  );
  child.unref();
  console.error(`[launch] 已启动！请在该窗口打开目标网页后运行：npm.cmd run dev:server`);
}

main().catch((err) => {
  console.error('[launch] Error:', (err as Error).message);
  process.exit(1);
});
