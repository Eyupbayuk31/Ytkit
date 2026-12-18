from __future__ import annotations

import logging
import subprocess
import threading
from pathlib import Path
from typing import Callable

from PIL import Image, ImageDraw
import pystray

from .panel_window import open_panel_window

logger = logging.getLogger("savekit.tray")


def _create_tray_icon() -> Image.Image:
    """Clean minimalist geometric SaveKit icon (deep ink teal mark on warm stone)."""
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([4, 4, 60, 60], radius=14, fill=(17, 94, 89, 255))
    # Minimal downward arrow + tray bar
    draw.line([(32, 16), (32, 39)], fill=(247, 245, 240, 255), width=5)
    draw.line([(21, 29), (32, 41), (43, 29)], fill=(247, 245, 240, 255), width=5)
    draw.line([(18, 48), (46, 48)], fill=(247, 245, 240, 255), width=5)
    return img


def format_tray_tooltip(active_count: int, speed_bps: float, *, paused: bool = False) -> str:
    if paused and active_count > 0:
        return f"SaveKit: duraklatıldı ({active_count} iş)"
    if paused:
        return "SaveKit: duraklatıldı"
    if active_count <= 0:
        return "SaveKit: boşta"
    if speed_bps >= 1024 * 1024:
        speed_txt = f"{speed_bps / (1024 * 1024):.1f}".replace(".", ",") + " MB/sn"
    elif speed_bps >= 1024:
        speed_txt = f"{round(speed_bps / 1024)} KB/sn"
    else:
        speed_txt = ""
    if speed_txt:
        return f"SaveKit: {active_count} iniyor · {speed_txt}"
    return f"SaveKit: {active_count} iniyor"


class SaveKitTray:
    """Windows system tray controller: Panel, Folders, Pause/Resume, Autostart, Update, Exit (F27.6)."""

    def __init__(
        self,
        *,
        dashboard_url: str,
        get_downloads_dir: Callable[[], Path],
        on_toggle_pause: Callable[[], bool],
        on_update: Callable[[], None],
        on_exit: Callable[[], None],
        data_dir: Path,
        get_is_paused: Callable[[], bool] | None = None,
        get_tooltip: Callable[[], str] | None = None,
        get_autostart: Callable[[], bool] | None = None,
        on_toggle_autostart: Callable[[], bool] | None = None,
        get_logs_dir: Callable[[], Path] | None = None,
    ) -> None:
        self.data_dir = data_dir
        self.dashboard_url = dashboard_url
        self.get_downloads_dir = get_downloads_dir
        self.on_toggle_pause = on_toggle_pause
        self.on_update = on_update
        self.on_exit = on_exit
        self._get_is_paused = get_is_paused
        self._get_tooltip = get_tooltip
        self._get_autostart = get_autostart
        self._on_toggle_autostart = on_toggle_autostart
        self._get_logs_dir = get_logs_dir or (lambda: data_dir / "logs")
        self._paused_fallback = False
        self._icon: pystray.Icon | None = None
        self._stop_ev = threading.Event()

    def _is_paused(self) -> bool:
        if self._get_is_paused is not None:
            try:
                return bool(self._get_is_paused())
            except Exception:
                pass
        return self._paused_fallback

    def _is_autostart(self) -> bool:
        if self._get_autostart is not None:
            try:
                return bool(self._get_autostart())
            except Exception:
                pass
        return False

    def _open_panel(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        open_panel_window(self.dashboard_url, self.data_dir)

    def _open_downloads(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        folder = self.get_downloads_dir()
        folder.mkdir(parents=True, exist_ok=True)
        subprocess.Popen(["explorer.exe", str(folder)])

    def _open_logs(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        folder = self._get_logs_dir()
        folder.mkdir(parents=True, exist_ok=True)
        subprocess.Popen(["explorer.exe", str(folder)])

    def _toggle_pause(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        self._paused_fallback = self.on_toggle_pause()
        icon.update_menu()

    def _toggle_autostart(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        if self._on_toggle_autostart is not None:
            self._on_toggle_autostart()
            icon.update_menu()

    def _trigger_update(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        threading.Thread(target=self.on_update, daemon=True).start()

    def _exit(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        self._stop_ev.set()
        icon.stop()
        self.on_exit()

    def _tooltip_loop(self) -> None:
        while not self._stop_ev.wait(5.0):
            icon = self._icon
            if icon is None:
                break
            try:
                if self._get_tooltip is not None:
                    icon.title = self._get_tooltip()[:120]
                icon.update_menu()
            except Exception:
                pass

    def run_detached(self) -> threading.Thread:
        items: list[pystray.MenuItem] = [
            pystray.MenuItem("Paneli Aç", self._open_panel, default=True),
            pystray.MenuItem("İndirmeler Klasörü", self._open_downloads),
            pystray.MenuItem("Günlük Klasörünü Aç", self._open_logs),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem(
                lambda _: "Devam Et" if self._is_paused() else "Duraklat",
                self._toggle_pause,
            ),
            pystray.MenuItem("Motorları Güncelle", self._trigger_update),
        ]
        if self._on_toggle_autostart is not None:
            items.append(
                pystray.MenuItem(
                    "Oturum açılışında başlat",
                    self._toggle_autostart,
                    checked=lambda _: self._is_autostart(),
                )
            )
        items.extend([pystray.Menu.SEPARATOR, pystray.MenuItem("Çıkış", self._exit)])

        menu = pystray.Menu(*items)
        initial_title = self._get_tooltip()[:120] if self._get_tooltip else "SaveKit: boşta"
        self._icon = pystray.Icon("SaveKit", _create_tray_icon(), initial_title, menu)
        thread = threading.Thread(target=self._icon.run, name="savekit-tray", daemon=True)
        thread.start()
        threading.Thread(target=self._tooltip_loop, name="savekit-tray-tooltip", daemon=True).start()
        return thread

    def stop(self) -> None:
        self._stop_ev.set()
        if self._icon:
            try:
                self._icon.stop()
            except Exception:
                pass
