from __future__ import annotations

import argparse
import logging
import os
import socket
import sys
import threading
import time
from pathlib import Path

import uvicorn

from .app import create_app
from .config import ServiceConfig
from .panel_window import open_panel_window
from .single_instance import SingleInstanceLock
from .winproc import hide_child_consoles
from .tray import SaveKitTray

logger = logging.getLogger("savekit.main")


def _open_panel_when_ready(port: int, url: str, data_dir: Path, timeout: float = 20.0) -> None:
    """Wait until the loopback port accepts connections, then open the dashboard."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                break
        except OSError:
            time.sleep(0.25)
    else:
        logger.warning("Panel açılamadı: servis %ss içinde hazır olmadı", timeout)
        return
    open_panel_window(url, data_dir)


def _ensure_std_streams() -> None:
    """pythonw.exe (desktop shortcut, autostart) and windowed PyInstaller builds start with
    sys.stdout/sys.stderr = None; uvicorn's logging setup and print() then crash before our own
    file log exists. Point the missing streams at os.devnull: real logs still go to savekit.log."""
    for name in ("stdout", "stderr"):
        if getattr(sys, name) is None:
            setattr(sys, name, open(os.devnull, "w", encoding="utf-8"))


def main() -> None:
    hide_child_consoles()  # before _ensure_std_streams: it checks for a real console
    _ensure_std_streams()
    parser = argparse.ArgumentParser(description="SaveKit local media downloader service")
    parser.add_argument("--tray", action="store_true", help="Run with Windows system tray icon")
    parser.add_argument("--port", type=int, default=None, help="Override local port (127.0.0.1 only)")
    parser.add_argument("--no-lock", action="store_true", help="Disable single-instance mutex (dev only)")
    parser.add_argument(
        "--open-panel",
        action="store_true",
        help="Open the dashboard in its own app window once the service is up (also when it is already running)",
    )
    args = parser.parse_args()

    lock = SingleInstanceLock()
    if not args.no_lock and not lock.acquire():
        if args.open_panel:
            # Second launch from the desktop shortcut: just bring up the panel of the running instance.
            existing = ServiceConfig(port=args.port)
            open_panel_window(f"http://127.0.0.1:{existing.port}/?token={existing.token}", existing.data_dir)
        print("SaveKit servisi zaten çalışıyor.", file=sys.stderr)
        sys.exit(0)

    config = ServiceConfig(port=args.port)
    app = create_app(config)

    if args.open_panel:
        threading.Thread(
            target=_open_panel_when_ready,
            args=(config.port, f"http://127.0.0.1:{config.port}/?token={config.token}", config.data_dir),
            daemon=True,
        ).start()

    server_config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=config.port,
        log_level="info",
    )
    server = uvicorn.Server(server_config)

    # Record why the service stops (signal vs tray), so a silent shutdown can be diagnosed from savekit.log.
    _orig_handle_exit = server.handle_exit

    def _logged_handle_exit(sig: int, frame) -> None:  # type: ignore[no-untyped-def]
        logger.warning("Shutdown signal received: %s", sig)
        _orig_handle_exit(sig, frame)

    server.handle_exit = _logged_handle_exit  # type: ignore[method-assign]

    tray: SaveKitTray | None = None
    if args.tray:
        paused_state = {"paused": False}

        def toggle_pause() -> bool:
            if paused_state["paused"]:
                app.state.jobs.resume_all()
                paused_state["paused"] = False
            else:
                app.state.jobs.pause_all()
                paused_state["paused"] = True
            return paused_state["paused"]

        def trigger_update() -> None:
            app.state.updater.update_engines(include_ffmpeg=False)

        def trigger_exit() -> None:
            logger.info("Exit requested from the tray menu")
            server.should_exit = True

        tray = SaveKitTray(
            dashboard_url=f"http://127.0.0.1:{config.port}/?token={config.token}",
            get_downloads_dir=lambda: Path(app.state.db.get_settings().downloadDir),
            on_toggle_pause=toggle_pause,
            on_update=trigger_update,
            on_exit=trigger_exit,
            data_dir=config.data_dir,
        )
        tray.run_detached()

    try:
        server.run()
    except BaseException as exc:
        logger.exception("Service stopped by an unexpected error: %r", exc)
        raise
    finally:
        if tray:
            tray.stop()
        lock.release()


if __name__ == "__main__":
    main()
