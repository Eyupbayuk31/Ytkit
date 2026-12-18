"""Completion hooks: loopback-only local webhooks & argv-only program runner (F22.4)."""

from __future__ import annotations

import json
import logging
import subprocess
import urllib.request
from pathlib import Path, PureWindowsPath
from typing import Any
from urllib.parse import urlparse

logger = logging.getLogger("savekit.hooks")

LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}


def validate_loopback_webhook_url(url: str) -> str:
    """Enforce inverse-SSRF invariant: webhooks may ONLY target loopback (127.0.0.1/localhost)."""
    cleaned = (url or "").strip()
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Webhook adresi http:// veya https:// olmalıdır.")
    host = (parsed.hostname or "").lower()
    if host not in LOOPBACK_HOSTS:
        raise ValueError("Güvenlik gereği yerel webhook yalnızca 127.0.0.1 / localhost adresine gönderilebilir.")
    return cleaned


def send_local_webhook(url: str, event: str, payload: dict[str, Any], *, opener: Any = None) -> bool:
    safe_url = validate_loopback_webhook_url(url)
    body = json.dumps({"event": event, "payload": payload}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        safe_url,
        method="POST",
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": "SaveKit-Hook/1.0"},
    )
    open_fn = opener or urllib.request.urlopen
    try:
        with open_fn(req, timeout=5) as resp:
            return 200 <= getattr(resp, "status", 200) < 300
    except Exception as exc:
        logger.warning("Local webhook failed (%s -> %s): %s", event, safe_url, exc)
        return False


def validate_hook_program(program: str) -> str:
    prog = program.strip()
    path = PureWindowsPath(prog)
    blocked = {"cmd", "powershell", "powershell_ise", "pwsh", "wscript", "cscript", "mshta"}
    if (not path.is_absolute() or path.suffix.lower() != ".exe" or '"' in prog
            or path.stem.casefold().rstrip(" .") in blocked):
        raise ValueError("Kanca için tam bir .exe yolu seçin. Komut yorumlayıcıları kullanılamaz.")
    return prog


def build_hook_argv(program: str, args_template: list[str], job: dict[str, Any]) -> list[str]:
    """Substitute placeholders per argv token without ever invoking a shell."""
    prog = validate_hook_program(program)
    replacements = {
        "{path}": str(job.get("outputPath") or ""),
        "{title}": str(job.get("title") or ""),
        "{url}": str(job.get("url") or ""),
        "{platform}": str(job.get("platform") or ""),
        "{id}": str(job.get("id") or ""),
    }
    argv = [prog]
    for raw_arg in args_template:
        token = str(raw_arg)
        for placeholder, val in replacements.items():
            token = token.replace(placeholder, val)
        argv.append(token)
    return argv


def run_program_hook(program: str, args_template: list[str], job: dict[str, Any], *, timeout: int = 60) -> tuple[bool, str]:
    try:
        argv = build_hook_argv(program, args_template, job)
    except ValueError as exc:
        return False, str(exc)
    prog_path = Path(argv[0])
    if not prog_path.exists():
        return False, f"Program bulunamadı: {prog_path}"
    try:
        proc = subprocess.run(argv, shell=False, capture_output=True, encoding="utf-8", errors="replace", timeout=timeout, check=False)
        out = ((proc.stdout or "") + "\n" + (proc.stderr or "")).strip()[:500]
        if proc.returncode != 0:
            logger.warning("Program hook exited with %s: %s", proc.returncode, out)
            return False, out
        logger.info("Program hook succeeded (%s)", prog_path.name)
        return True, out
    except Exception as exc:
        logger.warning("Program hook failed: %s", exc)
        return False, str(exc)


def dispatch_job_hooks(event: str, job: dict[str, Any], hooks_cfg: Any) -> None:
    if hooks_cfg is None:
        return
    if event == "job.completed":
        if getattr(hooks_cfg, "onCompleteWebhookUrl", None):
            try:
                send_local_webhook(hooks_cfg.onCompleteWebhookUrl, event, job)
            except ValueError as exc:
                logger.warning("Webhook skipped: %s", exc)
        if getattr(hooks_cfg, "onCompleteProgram", None):
            run_program_hook(hooks_cfg.onCompleteProgram, list(getattr(hooks_cfg, "onCompleteArgs", []) or []), job)
    elif event == "job.failed":
        if getattr(hooks_cfg, "onFailedWebhookUrl", None):
            try:
                send_local_webhook(hooks_cfg.onFailedWebhookUrl, event, job)
            except ValueError as exc:
                logger.warning("Webhook skipped: %s", exc)
