"""Open the dashboard as its own desktop window instead of a browser tab.

Chromium's app mode (`--app=URL`) gives a frameless-chrome window: no tabs, no address bar,
its own taskbar entry. A dedicated `--user-data-dir` keeps it a separate process tree from the
user's normal browser (so it opens even while that browser is running, with the window size
we ask for) and remembers its own window position. Falls back to a normal browser tab.
"""

from __future__ import annotations

import logging
import subprocess
import webbrowser
from pathlib import Path

from .onboarding import detect_browsers

logger = logging.getLogger("savekit.window")

# Edge first: it ships with Windows 10/11, so the app window works on every machine.
_PREFERENCE = ("edge", "chrome", "brave")


def build_app_window_command(browser_exe: str, url: str, profile_dir: Path) -> list[str]:
    return [
        browser_exe,
        f"--app={url}",
        f"--user-data-dir={profile_dir}",
        "--window-size=1440,900",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-features=Translate",
    ]


def open_panel_window(url: str, data_dir: Path) -> str:
    """Returns 'app' when a dedicated window was launched, 'tab' on browser fallback."""
    browsers = {b["id"]: b["path"] for b in detect_browsers()}
    exe = next((browsers[b] for b in _PREFERENCE if b in browsers), None)
    if exe:
        profile = data_dir / "panel-window"
        profile.mkdir(parents=True, exist_ok=True)
        try:
            subprocess.Popen(build_app_window_command(exe, url, profile), close_fds=True)
            return "app"
        except OSError as exc:
            logger.warning("Panel window could not be started (%s); falling back to a browser tab", exc)
    webbrowser.open(url)
    return "tab"
