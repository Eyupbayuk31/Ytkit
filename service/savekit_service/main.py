from __future__ import annotations

import argparse
import logging
import os
import sys
from pathlib import Path

import uvicorn

from .app import create_app
from .config import ServiceConfig
from .single_instance import SingleInstanceLock
from .tray import SaveKitTray

logger = logging.getLogger("savekit.main")


def main() -> None:
    parser = argparse.ArgumentParser(description="SaveKit local media downloader service")
    parser.add_argument("--tray", action="store_true", help="Run with Windows system tray icon")
    parser.add_argument("--port", type=int, default=None, help="Override local port (127.0.0.1 only)")
    parser.add_argument("--no-lock", action="store_true", help="Disable single-instance mutex (dev only)")
    args = parser.parse_args()

    lock = SingleInstanceLock()
    if not args.no_lock and not lock.acquire():
        print("SaveKit servisi zaten çalışıyor.", file=sys.stderr)
        sys.exit(0)

    config = ServiceConfig(port=args.port)
    app = create_app(config)

    server_config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=config.port,
        log_level="info",
    )
    server = uvicorn.Server(server_config)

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
            server.should_exit = True

        tray = SaveKitTray(
            dashboard_url=f"http://127.0.0.1:{config.port}/?token={config.token}",
            get_downloads_dir=lambda: Path(app.state.db.get_settings().downloadDir),
            on_toggle_pause=toggle_pause,
            on_update=trigger_update,
            on_exit=trigger_exit,
        )
        tray.run_detached()

    try:
        server.run()
    finally:
        if tray:
            tray.stop()
        lock.release()


if __name__ == "__main__":
    main()
