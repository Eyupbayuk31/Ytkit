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


class SaveKitTray:
    """Windows system tray controller: Panel, Downloads folder, Pause/Resume, Update, Exit."""

    def __init__(
        self,
        *,
        dashboard_url: str,
        get_downloads_dir: Callable[[], Path],
        on_toggle_pause: Callable[[], bool],
        on_update: Callable[[], None],
        on_exit: Callable[[], None],
        data_dir: Path,
    ) -> None:
        self.data_dir = data_dir
        self.dashboard_url = dashboard_url
        self.get_downloads_dir = get_downloads_dir
        self.on_toggle_pause = on_toggle_pause
        self.on_update = on_update
        self.on_exit = on_exit
        self._paused = False
        self._icon: pystray.Icon | None = None

    def _open_panel(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        open_panel_window(self.dashboard_url, self.data_dir)

    def _open_downloads(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        folder = self.get_downloads_dir()
        folder.mkdir(parents=True, exist_ok=True)
        subprocess.Popen(["explorer.exe", str(folder)])

    def _toggle_pause(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        self._paused = self.on_toggle_pause()
        icon.update_menu()

    def _trigger_update(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        threading.Thread(target=self.on_update, daemon=True).start()

    def _exit(self, icon: pystray.Icon, item: pystray.MenuItem) -> None:
        icon.stop()
        self.on_exit()

    def run_detached(self) -> threading.Thread:
        menu = pystray.Menu(
            pystray.MenuItem("Paneli Aç", self._open_panel, default=True),
            pystray.MenuItem("İndirmeler Klasörü", self._open_downloads),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem(
                lambda _: "Devam Et" if self._paused else "Duraklat",
                self._toggle_pause,
            ),
            pystray.MenuItem("Motorları Güncelle", self._trigger_update),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("Çıkış", self._exit),
        )
        self._icon = pystray.Icon("SaveKit", _create_tray_icon(), "SaveKit Yerel Servis", menu)
        thread = threading.Thread(target=self._icon.run, name="savekit-tray", daemon=True)
        thread.start()
        return thread

    def stop(self) -> None:
        if self._icon:
            try:
                self._icon.stop()
            except Exception:
                pass
