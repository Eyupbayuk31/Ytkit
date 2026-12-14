"""First-run setup wizard support: browser detection, extension folder, and setup progress.

Chromium does not let a program install an unpacked extension by itself, so the wizard
automates everything around that one click: it opens the browser's extensions page,
reveals the extension folder, and notices when the extension says hello and pairs.
"""

from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

logger = logging.getLogger("savekit.onboarding")

# id -> (display name, exe name, extensions page URL, fallback install paths relative to env roots)
_BROWSERS: dict[str, tuple[str, str, str, list[tuple[str, str]]]] = {
    "chrome": (
        "Google Chrome",
        "chrome.exe",
        "chrome://extensions",
        [
            ("PROGRAMFILES", r"Google\Chrome\Application\chrome.exe"),
            ("PROGRAMFILES(X86)", r"Google\Chrome\Application\chrome.exe"),
            ("LOCALAPPDATA", r"Google\Chrome\Application\chrome.exe"),
        ],
    ),
    "edge": (
        "Microsoft Edge",
        "msedge.exe",
        "edge://extensions",
        [
            ("PROGRAMFILES(X86)", r"Microsoft\Edge\Application\msedge.exe"),
            ("PROGRAMFILES", r"Microsoft\Edge\Application\msedge.exe"),
        ],
    ),
    "brave": (
        "Brave",
        "brave.exe",
        "brave://extensions",
        [
            ("PROGRAMFILES", r"BraveSoftware\Brave-Browser\Application\brave.exe"),
            ("PROGRAMFILES(X86)", r"BraveSoftware\Brave-Browser\Application\brave.exe"),
            ("LOCALAPPDATA", r"BraveSoftware\Brave-Browser\Application\brave.exe"),
        ],
    ),
}


def _app_paths_lookup(exe_name: str) -> Path | None:
    """Read HKLM/HKCU ...\\App Paths\\<exe> (how Windows itself resolves `start chrome`)."""
    if sys.platform != "win32":
        return None
    import winreg

    key_path = rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe_name}"
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        try:
            with winreg.OpenKey(hive, key_path) as key:
                value, _ = winreg.QueryValueEx(key, None)
                candidate = Path(str(value).strip('"'))
                if candidate.exists():
                    return candidate
        except OSError:
            continue
    return None


def detect_browsers() -> list[dict[str, str]]:
    """Installed Chromium browsers that can load an unpacked extension."""
    found: list[dict[str, str]] = []
    for browser_id, (name, exe, _url, fallbacks) in _BROWSERS.items():
        path = _app_paths_lookup(exe)
        if path is None:
            for env_var, rel in fallbacks:
                root = os.environ.get(env_var)
                if root and (Path(root) / rel).exists():
                    path = Path(root) / rel
                    break
        if path is not None:
            found.append({"id": browser_id, "name": name, "path": str(path)})
    return found


def open_extensions_page(browser_id: str) -> str:
    """Launch the browser on its extensions page. Fixed exe path + argument list, no shell."""
    meta = _BROWSERS.get(browser_id)
    if meta is None:
        raise KeyError(browser_id)
    match = next((b for b in detect_browsers() if b["id"] == browser_id), None)
    if match is None:
        raise FileNotFoundError(f"{meta[0]} bu bilgisayarda bulunamadı.")
    subprocess.Popen([match["path"], meta[2]], close_fds=True)
    return meta[2]


def find_extension_dir() -> Path | None:
    """The built MV3 extension: env override, installed layout, then the dev build output."""
    candidates: list[Path] = []
    env_dir = os.environ.get("SAVEKIT_EXTENSION_DIR")
    if env_dir:
        candidates.append(Path(env_dir))
    if getattr(sys, "frozen", False):
        # Installed by Inno Setup: {app}\service\SaveKitService.exe and {app}\extension
        candidates.append(Path(sys.executable).resolve().parent.parent / "extension")
    candidates.append(Path(__file__).resolve().parents[2] / "extension" / ".output" / "chrome-mv3")
    for c in candidates:
        if (c / "manifest.json").exists():
            return c.resolve()
    return None


def reveal_folder(path: Path) -> None:
    if sys.platform == "win32":
        subprocess.Popen(["explorer.exe", str(path)], close_fds=True)
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)], close_fds=True)
    else:
        subprocess.Popen(["xdg-open", str(path)], close_fds=True)


class OnboardingState:
    """Setup progress persisted in the settings table under key 'onboarding'."""

    _KEY = "onboarding"

    def __init__(self, db: Any) -> None:
        self._db = db
        self._lock = threading.Lock()
        self._data: dict[str, Any] = self._load()
        self.ffmpeg_installing = False

    def _load(self) -> dict[str, Any]:
        raw = self._db.get_meta(self._KEY)
        if not raw:
            return {}
        try:
            data = json.loads(raw)
            return data if isinstance(data, dict) else {}
        except ValueError:
            return {}

    def _save(self) -> None:
        self._db.set_meta(self._KEY, json.dumps(self._data))

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._data)

    def mark_extension_seen(self, version: str | None, browser: str | None) -> bool:
        """Returns True when this is news (first hello, or new version), so callers can broadcast."""
        with self._lock:
            now = time.time()
            first = "extensionSeenAt" not in self._data
            changed = first or self._data.get("extensionVersion") != version
            stale = now - float(self._data.get("extensionSeenAt") or 0) > 60
            if changed or stale:
                self._data["extensionSeenAt"] = now
                self._data["extensionVersion"] = version
                if browser:
                    self._data["extensionBrowser"] = browser[:80]
                self._save()
            return changed

    def mark_paired(self) -> None:
        with self._lock:
            self._data["pairedAt"] = time.time()
            self._save()

    def mark_completed(self) -> None:
        with self._lock:
            self._data["completedAt"] = time.time()
            self._save()
