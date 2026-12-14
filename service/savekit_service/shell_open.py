"""Show a file in Explorer / open it with its default app, safely.

Explorer parses its own command line: `/select,` must be followed by the quoted path
(`explorer /select,"C:\\a b\\c.mp4"`). Passing ["explorer.exe", "/select,C:\\a b\\c.mp4"] to
subprocess quotes the whole argument instead, Explorer cannot read it and silently opens
Documents - which is what happened for every title with a space in it.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

# Only media is ever opened with its default app: a downloaded .exe/.bat/.lnk must never run.
MEDIA_EXTENSIONS = frozenset(
    {
        # video
        ".mp4", ".m4v", ".mkv", ".webm", ".mov", ".avi", ".flv", ".ts", ".3gp", ".wmv",
        # audio
        ".mp3", ".m4a", ".aac", ".opus", ".ogg", ".oga", ".wav", ".flac", ".wma",
        # image
        ".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".heic", ".bmp", ".tif", ".tiff",
    }
)


def is_media(path: Path) -> bool:
    return path.suffix.lower() in MEDIA_EXTENSIONS


def explorer_select_command(path: Path) -> str:
    # Windows paths cannot contain '"', so quoting is safe.
    return f'explorer.exe /select,"{path}"'


def reveal(path: Path) -> None:
    """Open the folder; when `path` is a file, select it there."""
    if sys.platform == "win32":
        if path.is_file():
            subprocess.Popen(explorer_select_command(path), close_fds=True)
        else:
            subprocess.Popen(["explorer.exe", str(path)], close_fds=True)
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(path)] if path.is_file() else ["open", str(path)], close_fds=True)
    else:
        subprocess.Popen(["xdg-open", str(path.parent if path.is_file() else path)], close_fds=True)


def open_default(path: Path) -> None:
    if not is_media(path):
        raise PermissionError("Yalnızca video, ses ve görsel dosyaları açılabilir.")
    if sys.platform == "win32":
        os.startfile(str(path))  # type: ignore[attr-defined]  # noqa: S606 - media allowlist above
    elif sys.platform == "darwin":
        subprocess.Popen(["open", str(path)], close_fds=True)
    else:
        subprocess.Popen(["xdg-open", str(path)], close_fds=True)
