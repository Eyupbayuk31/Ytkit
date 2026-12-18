"""HKCU savekit:// URI protocol registration and dispatch for notification actions (F32.8)."""

from __future__ import annotations

import json
import logging
import os
import sys
import urllib.request
from typing import Any
from urllib.parse import parse_qs, urlparse

from .config import ServiceConfig

logger = logging.getLogger("savekit.uri")

URI_SCHEME = "savekit"


def parse_savekit_uri(uri: str) -> dict[str, Any] | None:
    """Parse savekit://retry/<jobId>, savekit://open-panel, or savekit://inspect?url=..."""
    cleaned = (uri or "").strip()
    if not cleaned.lower().startswith(f"{URI_SCHEME}://"):
        return None
    parsed = urlparse(cleaned)
    action = (parsed.netloc or "").lower().strip()
    path_parts = [p for p in (parsed.path or "").split("/") if p]
    qs = parse_qs(parsed.query)

    if action == "retry" and path_parts:
        return {"action": "retry", "jobId": path_parts[0]}
    if action == "open-panel":
        return {"action": "open_panel"}
    if action == "inspect":
        target = (qs.get("url") or [""])[0].strip()
        if target:
            return {"action": "inspect", "url": target}
    return None


def register_uri_scheme(command: str | None = None) -> bool:
    """Register HKCU\\Software\\Classes\\savekit so Windows Toast protocol actions reach SaveKit."""
    if sys.platform != "win32" or os.environ.get("SAVEKIT_SKIP_OS_TASKS") == "1":
        return False
    import winreg

    if command is None:
        if getattr(sys, "frozen", False):
            command = f'"{sys.executable}" --uri "%1"'
        else:
            command = f'"{sys.executable}" -m savekit_service.main --uri "%1"'
    try:
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{URI_SCHEME}") as root:
            winreg.SetValueEx(root, "", 0, winreg.REG_SZ, "URL:SaveKit Protocol")
            winreg.SetValueEx(root, "URL Protocol", 0, winreg.REG_SZ, "")
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\{URI_SCHEME}\shell\open\command") as cmd_key:
            winreg.SetValueEx(cmd_key, "", 0, winreg.REG_SZ, command)
        return True
    except OSError as exc:
        logger.debug("savekit:// URI scheme registration skipped: %s", exc)
        return False


def dispatch_uri_to_running_service(
    uri: str,
    config: ServiceConfig,
    *,
    opener: Any = None,
) -> tuple[bool, str]:
    """Forward a savekit:// URI call to the running local SaveKit service over loopback HTTP."""
    parsed = parse_savekit_uri(uri)
    if not parsed:
        return False, "Desteklenmeyen savekit:// adresi."

    base = f"http://127.0.0.1:{config.port}"
    action = parsed["action"]
    if action == "retry":
        job_id = parsed["jobId"]
        req = urllib.request.Request(
            f"{base}/api/jobs/{job_id}/retry",
            method="POST",
            data=b"{}",
            headers={"Content-Type": "application/json", "X-SaveKit-Token": config.token},
        )
        try:
            open_fn = opener or urllib.request.urlopen
            with open_fn(req, timeout=5) as resp:
                return (200 <= resp.status < 300), f"İş yeniden kuyruğa alındı ({job_id})."
        except Exception as exc:
            return False, f"Servisle iletişim kurulamadı: {exc}"

    if action == "open_panel":
        from .panel_window import open_panel_window

        open_panel_window(f"{base}/?token={config.token}", config.data_dir)
        return True, "Panel açıldı."

    if action == "inspect":
        from urllib.parse import quote
        from .panel_window import open_panel_window

        target = parsed["url"]
        open_panel_window(f"{base}/?token={config.token}&inspect={quote(target, safe='')}", config.data_dir)
        return True, f"İnceleme açıldı: {json.dumps(target)}"

    return False, "Bilinmeyen eylem."
