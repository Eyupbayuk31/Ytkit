"""Keep child processes from flashing console windows.

When SaveKit runs without a console (pythonw.exe from the desktop shortcut, autostart, or a
windowed PyInstaller build), every console program it starts - ffmpeg, deno, schtasks,
powershell, pip, gallery-dl, and the ones yt-dlp starts itself - gets a brand new console
window that pops up and vanishes. Adding CREATE_NO_WINDOW to every subprocess.Popen (which
subprocess.run, asyncio and yt-dlp's own Popen subclass all go through) stops that in one place.
GUI programs (explorer, the browser) ignore the flag.
"""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import threading
import time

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


def run_tree(
    cmd: list[str], timeout: float, cancel: threading.Event | None = None
) -> subprocess.CompletedProcess[str]:
    """Like subprocess.run(capture_output=True), but a timeout also ends the children.

    Setting `cancel` ends it early with InterruptedError. A venv's python.exe is only a launcher: killing it alone leaves the real process (pip) running.
    """
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        encoding="utf-8",
        errors="replace",
        start_new_session=os.name != "nt",
    )
    deadline = time.monotonic() + timeout
    try:
        while True:
            try:
                out, err = proc.communicate(timeout=0.5)
                break
            except subprocess.TimeoutExpired:
                if cancel is not None and cancel.is_set():
                    raise InterruptedError(cmd[0]) from None
                if time.monotonic() >= deadline:
                    raise subprocess.TimeoutExpired(cmd, timeout) from None
    except BaseException:
        _kill_tree(proc)
        raise
    return subprocess.CompletedProcess(cmd, proc.returncode, out, err)


def _kill_tree(proc: subprocess.Popen[str]) -> None:
    try:
        if os.name == "nt":
            subprocess.run(["taskkill.exe", "/T", "/F", "/PID", str(proc.pid)], capture_output=True, timeout=8, check=True)
        else:
            os.killpg(proc.pid, signal.SIGKILL)  # type: ignore[attr-defined]
    except (OSError, subprocess.SubprocessError):
        if proc.poll() is None:
            proc.kill()
    try:
        proc.communicate(timeout=5)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
