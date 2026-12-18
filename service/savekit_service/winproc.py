"""Keep child processes from flashing console windows.

When SaveKit runs without a console (pythonw.exe from the desktop shortcut, autostart, or a
windowed PyInstaller build), every console program it starts - ffmpeg, deno, schtasks,
powershell, pip, gallery-dl, and the ones yt-dlp starts itself - gets a brand new console
window that pops up and vanishes. Adding CREATE_NO_WINDOW to every subprocess.Popen (which
subprocess.run, asyncio and yt-dlp's own Popen subclass all go through) stops that in one place.
GUI programs (explorer, the browser) ignore the flag.
"""

from __future__ import annotations

import subprocess
import sys

CREATE_NO_WINDOW = 0x08000000
_NEW_CONSOLE_FLAGS = 0x00000010 | 0x00000008  # CREATE_NEW_CONSOLE | DETACHED_PROCESS


def has_console() -> bool:
    if sys.platform != "win32":
        return True
    import ctypes

    return bool(ctypes.windll.kernel32.GetConsoleWindow())


def hide_child_consoles(force: bool = False) -> bool:
    """Patch subprocess.Popen once. Returns True when the patch is active."""
    if sys.platform != "win32":
        return False
    if getattr(subprocess.Popen.__init__, "_savekit_no_window", False):
        return True
    if not force and has_console():
        # Started from a terminal: children share that console, nothing flashes.
        return False

    original = subprocess.Popen.__init__

    def __init__(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        flags = kwargs.get("creationflags") or 0
        if not flags & _NEW_CONSOLE_FLAGS:
            kwargs["creationflags"] = flags | CREATE_NO_WINDOW
        original(self, *args, **kwargs)

    __init__._savekit_no_window = True  # type: ignore[attr-defined]
    __init__._savekit_original = original  # type: ignore[attr-defined]
    subprocess.Popen.__init__ = __init__  # type: ignore[method-assign]
    return True


def restore_child_consoles() -> None:
    """Undo the patch (tests)."""
    original = getattr(subprocess.Popen.__init__, "_savekit_original", None)
    if original is not None:
        subprocess.Popen.__init__ = original  # type: ignore[method-assign]


def worker_job(proc: subprocess.Popen[str]) -> int | None:
    """Attach before sending stdin so every child belongs to this Windows job."""
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes.wintypes import HANDLE

    kernel = ctypes.windll.kernel32
    kernel.CreateJobObjectW.restype = HANDLE
    handle = kernel.CreateJobObjectW(None, None)
    if not handle:
        return None
    if not kernel.AssignProcessToJobObject(HANDLE(handle), HANDLE(int(proc._handle))):  # type: ignore[attr-defined]
        kernel.CloseHandle(HANDLE(handle))
        return None
    return int(handle)


def terminate_worker_job(handle: int) -> bool:
    if sys.platform != "win32":
        return False
    import ctypes

    return bool(ctypes.windll.kernel32.TerminateJobObject(ctypes.c_void_p(handle), 1))


def close_worker_job(handle: int) -> None:
    if sys.platform != "win32":
        return
    import ctypes

    ctypes.windll.kernel32.CloseHandle(ctypes.c_void_p(handle))
