from __future__ import annotations

import asyncio
from dataclasses import dataclass
from pathlib import Path
import re
import shutil
import sys
from typing import Optional


@dataclass
class ActiveTunnel:
    url: str
    provider: str
    process: asyncio.subprocess.Process

    async def close(self) -> None:
        if self.process.returncode is None:
            try:
                self.process.terminate()
                await asyncio.wait_for(self.process.wait(), timeout=3.0)
            except Exception:
                try:
                    self.process.kill()
                except Exception:
                    pass


def resolve_cloudflared_bin() -> Optional[str]:
    found = shutil.which("cloudflared")
    if found:
        return found
    if sys.platform == "win32":
        for candidate in (
            r"C:\Program Files (x86)\cloudflared\cloudflared.exe",
            r"C:\Program Files\cloudflared\cloudflared.exe",
        ):
            if Path(candidate).exists():
                return candidate
    elif sys.platform == "darwin":
        for candidate in ("/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared"):
            if Path(candidate).exists():
                return candidate
    return None


async def start_public_tunnel(port: int, mode: str) -> Optional[ActiveTunnel]:
    if mode == "off":
        return None
    if mode == "cloudflared":
        return await _spawn_cloudflared(port)
    if mode == "localhost-run":
        return await _spawn_localhost_run(port)

    # auto: prefer cloudflared HTTP/2, fallback to built-in SSH localhost.run
    if resolve_cloudflared_bin():
        try:
            return await _spawn_cloudflared(port)
        except Exception as exc:
            print(f"[tunnel] cloudflared failed ({exc}), falling back to localhost.run...", file=sys.stderr)
    return await _spawn_localhost_run(port)


async def _spawn_cloudflared(port: int) -> ActiveTunnel:
    bin_path = resolve_cloudflared_bin()
    if not bin_path:
        raise FileNotFoundError("cloudflared binary not found")
    return await _spawn_and_match(
        provider="cloudflared",
        cmd=[bin_path, "tunnel", "--no-autoupdate", "--protocol", "http2", "--url", f"http://127.0.0.1:{port}"],
        url_regex=re.compile(r"https://(?!api\.)[a-z0-9-]+\.trycloudflare\.com", re.I),
        ready_regex=re.compile(r"Registered tunnel connection", re.I),
        post_ready_delay=1.5,
        timeout=25.0,
    )


async def _spawn_localhost_run(port: int) -> ActiveTunnel:
    ssh_bin = shutil.which("ssh")
    if not ssh_bin:
        raise FileNotFoundError("ssh binary not found")
    null_dev = "NUL" if sys.platform == "win32" else "/dev/null"
    return await _spawn_and_match(
        provider="localhost-run",
        cmd=[
            ssh_bin,
            "-o", "StrictHostKeyChecking=no",
            "-o", f"UserKnownHostsFile={null_dev}",
            "-o", "ServerAliveInterval=30",
            "-o", "ExitOnForwardFailure=yes",
            "-R", f"80:127.0.0.1:{port}",
            "nokey@localhost.run",
        ],
        url_regex=re.compile(r"https://[a-z0-9.-]+\.lhr\.life", re.I),
        ready_regex=None,
        post_ready_delay=0.5,
        timeout=15.0,
    )


async def _spawn_and_match(
    provider: str,
    cmd: list[str],
    url_regex: re.Pattern[str],
    ready_regex: Optional[re.Pattern[str]],
    post_ready_delay: float,
    timeout: float,
) -> ActiveTunnel:
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )

    output_buf = ""
    matched_url: Optional[str] = None
    ready_event = asyncio.Event()

    async def reader(stream: Optional[asyncio.StreamReader]) -> None:
        nonlocal output_buf, matched_url
        if stream is None:
            return
        while True:
            chunk = await stream.read(2048)
            if not chunk:
                break
            output_buf += chunk.decode("utf-8", errors="ignore")
            if matched_url is None:
                m = url_regex.search(output_buf)
                if m:
                    matched_url = m.group(0).rstrip("/")
            if matched_url and (ready_regex is None or ready_regex.search(output_buf)):
                ready_event.set()

    t1 = asyncio.create_task(reader(proc.stdout))
    t2 = asyncio.create_task(reader(proc.stderr))

    try:
        await asyncio.wait_for(ready_event.wait(), timeout=timeout)
    except asyncio.TimeoutError:
        if not matched_url:
            t1.cancel()
            t2.cancel()
            try:
                proc.kill()
            except Exception:
                pass
            raise TimeoutError(f"Tunnel ({provider}) timed out after {timeout}s")

    if post_ready_delay > 0:
        await asyncio.sleep(post_ready_delay)

    assert matched_url is not None
    print(f"[tunnel] Public HTTPS tunnel ready ({provider}): {matched_url}", file=sys.stderr)
    return ActiveTunnel(url=matched_url, provider=provider, process=proc)
