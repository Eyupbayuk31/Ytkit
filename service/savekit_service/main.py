from __future__ import annotations

import argparse
import json
import logging
import os
import socket
import sys
import threading
import time
import urllib.request
from pathlib import Path

import uvicorn

from . import __version__
from .app import _find_dashboard_dist, _find_onboarding_html, create_app, detect_engines
from .autostart import set_autostart
from .config import ServiceConfig
from .engines.ffmpeg_manager import FFmpegManager
from .engines.runtime_manager import EngineRuntimeManager
from .notifications import DownloadNotifier
from . import onboarding as onboarding_mod
from .panel_window import open_panel_window
from .single_instance import SingleInstanceLock
from .tray import SaveKitTray, format_tray_tooltip
from .uri_scheme import dispatch_uri_to_running_service
from .winproc import hide_child_consoles

logger = logging.getLogger("savekit.main")

PORT_FALLBACK_START = 48721
PORT_FALLBACK_END = 48725


def _is_port_free(port: int, host: str = "127.0.0.1") -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, port))
            return True
        except OSError:
            return False


def _probe_savekit_on_port(port: int, timeout: float = 0.6) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
            return isinstance(data, dict) and data.get("service") == "savekit"
    except Exception:
        return False


def select_available_port(
    preferred_port: int,
    *,
    fallback_end: int = PORT_FALLBACK_END,
    is_free_fn=_is_port_free,
    probe_savekit_fn=_probe_savekit_on_port,
) -> tuple[int | None, str]:
    """Select an available loopback port.

    Returns (port, status) where status is:
    - "ok": preferred_port is free
    - "fallback": preferred_port was busy (non-SaveKit), picked a free port in [preferred+1..fallback_end]
    - "already_running": a SaveKit instance is already responding on preferred_port
    - "exhausted": no port in range is available
    """
    if is_free_fn(preferred_port):
        return preferred_port, "ok"
    if probe_savekit_fn(preferred_port):
        return preferred_port, "already_running"
    for candidate in range(max(preferred_port + 1, PORT_FALLBACK_START + 1), fallback_end + 1):
        if is_free_fn(candidate):
            return candidate, "fallback"
        if probe_savekit_fn(candidate):
            return candidate, "already_running"
    return None, "exhausted"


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
    """pythonw.exe and windowed PyInstaller builds start with sys.stdout/sys.stderr = None."""
    for name in ("stdout", "stderr"):
        if getattr(sys, name) is None:
            setattr(sys, name, open(os.devnull, "w", encoding="utf-8"))


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="SaveKit local media downloader service")
    parser.add_argument("--tray", action="store_true", help="Run with Windows system tray icon")
    parser.add_argument("--port", type=int, default=None, help="Override local port (127.0.0.1 only)")
    parser.add_argument("--no-lock", action="store_true", help="Disable single-instance mutex (dev only)")
    parser.add_argument(
        "--open-panel",
        action="store_true",
        help="Open the dashboard in its own app window once the service is up",
    )
    parser.add_argument(
        "--background",
        action="store_true",
        help="Start silently in background (do not open panel window, even if already running)",
    )
    parser.add_argument(
        "--startup-delay",
        type=float,
        default=0.0,
        help="Wait N seconds before starting the service (used on Windows login autostart)",
    )
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="Print runtime/engine/asset diagnostics JSON to stdout and exit",
    )
    parser.add_argument(
        "--uri",
        type=str,
        default=None,
        help="Handle a savekit:// protocol URI and forward it to the running service",
    )
    return parser


def run_self_test(config: ServiceConfig | None = None) -> dict[str, object]:
    cfg = config or ServiceConfig()
    ffmpeg = FFmpegManager(cfg.engines_dir)
    runtime = EngineRuntimeManager(cfg.engines_dir)
    engines = detect_engines(cfg, ffmpeg=ffmpeg, runtime=runtime)
    dash = _find_dashboard_dist()
    ext_dir = onboarding_mod.find_extension_dir()
    onboard = _find_onboarding_html()
    py_path = runtime.resolve_python()
    return {
        "ok": True,
        "version": __version__,
        "frozen": bool(getattr(sys, "frozen", False)),
        "exe": sys.executable,
        "dataDir": str(cfg.data_dir),
        "runtimePython": str(py_path) if py_path else None,
        "engines": engines,
        "dashboardDist": str(dash) if dash else None,
        "extensionDir": str(ext_dir) if ext_dir else None,
        "onboardingHtml": str(onboard) if onboard else None,
    }


def main(argv: list[str] | None = None) -> None:
    hide_child_consoles()  # before _ensure_std_streams: it checks for a real console
    _ensure_std_streams()
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.self_test:
        payload = run_self_test()
        sys.stdout.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
        sys.stdout.flush()
        sys.exit(0)

    if args.uri:
        cfg = ServiceConfig(port=args.port)
        ok, msg = dispatch_uri_to_running_service(args.uri, cfg)
        if ok:
            print(msg)
            sys.exit(0)
        print(msg, file=sys.stderr)
        sys.exit(1)

    if args.startup_delay and args.startup_delay > 0:
        time.sleep(float(args.startup_delay))

    lock = SingleInstanceLock()
    if not args.no_lock and not lock.acquire():
        # F27.5: On second launch, always open the panel unless explicitly --background
        if not args.background:
            existing = ServiceConfig(port=args.port)
            open_panel_window(f"http://127.0.0.1:{existing.port}/?token={existing.token}", existing.data_dir)
        print("SaveKit servisi zaten çalışıyor.", file=sys.stderr)
        sys.exit(0)

    config = ServiceConfig(port=args.port)

    # F27.8: Handle port conflict cleanly with fallback to 48722-48725
    chosen_port, port_status = select_available_port(config.port)
    if port_status == "already_running" and chosen_port is not None:
        if not args.background:
            open_panel_window(f"http://127.0.0.1:{chosen_port}/?token={config.token}", config.data_dir)
        lock.release()
        sys.exit(0)
    if port_status == "exhausted" or chosen_port is None:
        msg = f"SaveKit başlatılamadı: port {config.port} kullanımda"
        logger.error(msg)
        DownloadNotifier(
            get_mode=lambda: "all",
            get_download_root=lambda: config.data_dir,
        ).info_message("SaveKit başlatılamadı", f"Port {config.port} (ve 48722–48725 aralığı) kullanımda.")
        lock.release()
        sys.exit(1)
    if chosen_port != config.port:
        logger.warning("Port %s busy; falling back to port %s", config.port, chosen_port)
        config.save_port(chosen_port)

    app = create_app(config)

    if args.open_panel and not args.background:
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

    def _trigger_server_exit() -> None:
        server.should_exit = True

    app.state.shutdown_callback = _trigger_server_exit

    _orig_handle_exit = server.handle_exit

    def _logged_handle_exit(sig: int, frame) -> None:  # type: ignore[no-untyped-def]
        logger.warning("Shutdown signal received: %s", sig)
        _orig_handle_exit(sig, frame)

    server.handle_exit = _logged_handle_exit  # type: ignore[method-assign]

    tray: SaveKitTray | None = None
    if args.tray:
        def toggle_pause() -> bool:
            if app.state.jobs.is_paused:
                app.state.jobs.resume_all()
            else:
                app.state.jobs.pause_all()
            return app.state.jobs.is_paused

        def toggle_autostart() -> bool:
            s = app.state.db.get_settings()
            s.autoStart = not s.autoStart
            app.state.db.save_settings(s)
            if os.environ.get("SAVEKIT_SKIP_OS_TASKS") != "1":
                set_autostart(s.autoStart)
            return s.autoStart

        def tooltip_text() -> str:
            active_cnt, speed_bps = app.state.jobs.active_summary()
            return format_tray_tooltip(active_cnt, speed_bps, paused=app.state.jobs.is_paused)

        def trigger_update() -> None:
            app.state.updater.update_engines(include_ffmpeg=False)

        def trigger_exit() -> None:
            logger.info("Exit requested from the tray menu")
            paused_count = app.state.jobs.begin_graceful_shutdown()
            try:
                app.state.db.wal_checkpoint()
            except Exception:
                pass
            if paused_count > 0:
                app.state.notifier.info_message(
                    "SaveKit kapanıyor",
                    f"{paused_count} indirme duraklatıldı, açılışta devam edecek.",
                )
            server.should_exit = True

        tray = SaveKitTray(
            dashboard_url=f"http://127.0.0.1:{config.port}/?token={config.token}",
            get_downloads_dir=lambda: Path(app.state.db.get_settings().downloadDir),
            on_toggle_pause=toggle_pause,
            on_update=trigger_update,
            on_exit=trigger_exit,
            data_dir=config.data_dir,
            get_is_paused=lambda: app.state.jobs.is_paused,
            get_tooltip=tooltip_text,
            get_autostart=lambda: app.state.db.get_settings().autoStart,
            on_toggle_autostart=toggle_autostart,
            get_logs_dir=lambda: config.logs_dir,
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
