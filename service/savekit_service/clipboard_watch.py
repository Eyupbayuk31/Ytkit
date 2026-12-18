"""Event-driven clipboard watcher for supported media URLs (F13.2).

- On Windows, listens via Win32 AddClipboardFormatListener on a hidden message-only window
  (zero polling). On non-Windows or when a custom poll_reader is provided, falls back to 1 s
  polling (or no-op when disabled).
- Never reads the clipboard while disabled.
- Applies SSRF validation (validate_public_url) and deduplicates repeated URLs for 60 seconds.
"""

from __future__ import annotations

import logging
import os
import sys
import threading
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

from .engines.direct_engine import DIRECT_EXTS
from .engines.ytdlp_engine import detect_platform
from .security import validate_public_url

logger = logging.getLogger("savekit.clipboard")

KNOWN_CLIPBOARD_PLATFORMS = frozenset(
    {
        "youtube",
        "tiktok",
        "instagram",
        "x",
        "facebook",
        "reddit",
        "twitch",
        "vimeo",
        "soundcloud",
        "pinterest",
        "dailymotion",
        "kick",
        "bilibili",
    }
)


def is_supported_clipboard_url(text: str) -> tuple[str, str] | None:
    """Return (clean_url, platform) if text is a single-line public media URL, else None."""
    if not isinstance(text, str):
        return None
    stripped = text.strip()
    if not stripped or "\n" in stripped or "\r" in stripped or any(ch.isspace() for ch in stripped):
        return None
    if not (stripped.startswith("http://") or stripped.startswith("https://")):
        return None
    try:
        clean = validate_public_url(stripped, resolve_dns=False)
    except ValueError:
        return None

    platform = detect_platform(clean)
    if platform in KNOWN_CLIPBOARD_PLATFORMS:
        return clean, platform

    suffix = Path(urlparse(clean).path).suffix.lower()
    if suffix in DIRECT_EXTS:
        return clean, platform or "direct"
    return None


@dataclass
class ClipboardEvent:
    url: str
    platform: str
    detectedAt: str
    action: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "url": self.url,
            "platform": self.platform,
            "detectedAt": self.detectedAt,
            "action": self.action,
        }


class ClipboardDeduper:
    """Suppress duplicate URL notifications within ttl_seconds and keep last max_recent items."""

    def __init__(
        self,
        *,
        ttl_seconds: float = 60.0,
        max_recent: int = 50,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._ttl = ttl_seconds
        self._max_recent = max_recent
        self._clock = clock
        self._seen_at: dict[str, float] = {}
        self._recent: deque[ClipboardEvent] = deque(maxlen=max_recent)
        self._lock = threading.Lock()

    def accept(self, url: str, platform: str, action: str) -> ClipboardEvent | None:
        now = self._clock()
        with self._lock:
            prev = self._seen_at.get(url)
            if prev is not None and (now - prev) < self._ttl:
                return None
            self._seen_at[url] = now
            # Prune stale dedupe keys periodically
            if len(self._seen_at) > self._max_recent * 4:
                cutoff = now - self._ttl
                self._seen_at = {k: v for k, v in self._seen_at.items() if v >= cutoff}
            ev = ClipboardEvent(
                url=url,
                platform=platform,
                detectedAt=datetime.now(timezone.utc).isoformat(),
                action=action,
            )
            self._recent.appendleft(ev)
            return ev

    def recent(self) -> list[dict[str, Any]]:
        with self._lock:
            return [e.to_dict() for e in self._recent]


def _read_win32_clipboard_text() -> str | None:
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    CF_UNICODETEXT = 13
    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    user32.GetClipboardData.restype = wintypes.HANDLE
    kernel32.GlobalLock.argtypes = [wintypes.HANDLE]
    kernel32.GlobalLock.restype = ctypes.c_void_p
    kernel32.GlobalUnlock.argtypes = [wintypes.HANDLE]

    if not user32.OpenClipboard(None):
        return None
    try:
        handle = user32.GetClipboardData(CF_UNICODETEXT)
        if not handle:
            return None
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            return None
        try:
            return ctypes.wstring_at(ptr)
        finally:
            kernel32.GlobalUnlock(handle)
    finally:
        user32.CloseClipboard()


class ClipboardWatcher:
    """Monitors clipboard changes when enabled and dispatches detected URLs."""

    def __init__(
        self,
        *,
        on_detected: Callable[[ClipboardEvent], None],
        get_action: Callable[[], str] = lambda: "notify",
        ttl_seconds: float = 60.0,
        poll_reader: Callable[[], str | None] | None = None,
        poll_interval_sec: float = 1.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._on_detected = on_detected
        self._get_action = get_action
        self._deduper = ClipboardDeduper(ttl_seconds=ttl_seconds, clock=clock)
        self._poll_reader = poll_reader
        self._poll_interval = poll_interval_sec

        self._lock = threading.RLock()
        self._enabled = False
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._hwnd: int | None = None

    @property
    def enabled(self) -> bool:
        with self._lock:
            return self._enabled

    def recent(self) -> list[dict[str, Any]]:
        return self._deduper.recent()

    def handle_text(self, text: str | None) -> ClipboardEvent | None:
        """Process raw clipboard text; returns ClipboardEvent if accepted and dispatched."""
        if not text:
            return None
        match = is_supported_clipboard_url(text)
        if not match:
            return None
        clean_url, platform = match
        action = self._get_action()
        ev = self._deduper.accept(clean_url, platform, action)
        if ev is None:
            return None
        try:
            self._on_detected(ev)
        except Exception as exc:
            logger.warning("Clipboard detection callback failed: %s", exc)
        return ev

    def set_enabled(self, enabled: bool) -> None:
        if enabled:
            self.start()
        else:
            self.stop()

    def start(self) -> None:
        with self._lock:
            if self._enabled:
                return
            self._enabled = True
            self._stop_event.clear()

            use_win32 = (
                sys.platform == "win32"
                and self._poll_reader is None
                and os.environ.get("SAVEKIT_NO_CLIPBOARD_WIN32") != "1"
            )
            if use_win32:
                self._thread = threading.Thread(
                    target=self._run_win32_loop, name="savekit-clipboard", daemon=True
                )
                self._thread.start()
            elif self._poll_reader is not None:
                self._thread = threading.Thread(
                    target=self._run_poll_loop, name="savekit-clipboard-poll", daemon=True
                )
                self._thread.start()
            logger.info("Clipboard watcher started (win32=%s)", use_win32)

    def stop(self) -> None:
        with self._lock:
            if not self._enabled:
                return
            self._enabled = False
            self._stop_event.set()
            hwnd = self._hwnd
            thread = self._thread
            self._thread = None

        if hwnd and sys.platform == "win32":
            try:
                import ctypes

                WM_QUIT = 0x0012
                ctypes.windll.user32.PostMessageW(hwnd, WM_QUIT, 0, 0)
            except Exception:
                pass
        if thread and thread.is_alive():
            thread.join(timeout=2.0)
        logger.info("Clipboard watcher stopped")

    def _run_poll_loop(self) -> None:
        last_raw: str | None = None
        while not self._stop_event.is_set():
            try:
                raw = self._poll_reader() if self._poll_reader else None
                if raw and raw != last_raw:
                    last_raw = raw
                    self.handle_text(raw)
            except Exception as exc:
                logger.debug("Clipboard poll error: %s", exc)
            self._stop_event.wait(self._poll_interval)

    def _run_win32_loop(self) -> None:  # pragma: no cover - Win32 message loop
        if sys.platform != "win32":
            return
        import ctypes
        from ctypes import wintypes

        WM_CLIPBOARDUPDATE = 0x031D
        HWND_MESSAGE = wintypes.HWND(-3)

        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32

        LRESULT = ctypes.c_ssize_t
        WNDPROC = ctypes.WINFUNCTYPE(
            LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM
        )

        class WNDCLASSEXW(ctypes.Structure):
            _fields_ = [
                ("cbSize", wintypes.UINT),
                ("style", wintypes.UINT),
                ("lpfnWndProc", WNDPROC),
                ("cbClsExtra", ctypes.c_int),
                ("cbWndExtra", ctypes.c_int),
                ("hInstance", wintypes.HINSTANCE),
                ("hIcon", wintypes.HICON),
                ("hCursor", wintypes.HANDLE),
                ("hbrBackground", wintypes.HBRUSH),
                ("lpszMenuName", wintypes.LPCWSTR),
                ("lpszClassName", wintypes.LPCWSTR),
                ("hIconSm", wintypes.HICON),
            ]

        user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        user32.DefWindowProcW.restype = LRESULT

        def wnd_proc(hwnd, msg, wparam, lparam):
            if msg == WM_CLIPBOARDUPDATE:
                try:
                    text = _read_win32_clipboard_text()
                    self.handle_text(text)
                except Exception as exc:
                    logger.debug("Win32 clipboard read failed: %s", exc)
                return 0
            return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

        cb = WNDPROC(wnd_proc)
        hinstance = kernel32.GetModuleHandleW(None)
        cls_name = f"SaveKitClipboardWatcher_{threading.get_ident()}"

        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.lpfnWndProc = cb
        wc.hInstance = hinstance
        wc.lpszClassName = cls_name

        atom = user32.RegisterClassExW(ctypes.byref(wc))
        if not atom:
            logger.warning("Clipboard watcher RegisterClassExW failed")
            return

        hwnd = user32.CreateWindowExW(
            0, cls_name, "SaveKitClipboard", 0, 0, 0, 0, 0, HWND_MESSAGE, None, hinstance, None
        )
        if not hwnd:
            user32.UnregisterClassW(cls_name, hinstance)
            logger.warning("Clipboard watcher CreateWindowExW failed")
            return

        with self._lock:
            self._hwnd = hwnd

        added = user32.AddClipboardFormatListener(hwnd)
        if not added:
            logger.warning("AddClipboardFormatListener failed")

        msg = wintypes.MSG()
        try:
            while not self._stop_event.is_set():
                res = user32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                if res <= 0:
                    break
                user32.TranslateMessage(ctypes.byref(msg))
                user32.DispatchMessageW(ctypes.byref(msg))
        finally:
            if added:
                user32.RemoveClipboardFormatListener(hwnd)
            user32.DestroyWindow(hwnd)
            user32.UnregisterClassW(cls_name, hinstance)
            with self._lock:
                self._hwnd = None
