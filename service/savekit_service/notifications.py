"""Windows desktop notifications for finished downloads.

- Registers its own app identity (HKCU AppUserModelId) so toasts show "SaveKit" with the SaveKit
  icon instead of a bare PowerShell-ish header.
- Rich ToastGeneric content: media title, "platform · size · uploader" line, an image preview for
  image downloads, and buttons that open the file or reveal its folder (protocol activation, so no
  background process has to stay alive to handle the click).
- Completions that land within a short window are grouped into one toast ("3 indirme tamamlandı")
  so a playlist or carousel doesn't fire a burst of popups.
- User setting `notifications`: "all" (also failures) | "completed" (default) | "off".
- Tests and headless runs set SAVEKIT_NO_NOTIFY=1, which turns sending into a no-op.
"""

from __future__ import annotations

import base64
import logging
import os
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Callable
from xml.sax.saxutils import escape, quoteattr

logger = logging.getLogger("savekit.notify")

APP_ID = "SaveKit.Downloader"
GROUP_WINDOW_SEC = 2.5
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}

PLATFORM_NAMES = {
    "youtube": "YouTube",
    "tiktok": "TikTok",
    "instagram": "Instagram",
    "x": "X",
    "twitter": "X",
    "soundcloud": "SoundCloud",
    "vimeo": "Vimeo",
    "reddit": "Reddit",
    "twitch": "Twitch",
    "facebook": "Facebook",
}


def _fmt_size(n: int | None) -> str | None:
    if not n:
        return None
    size = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f} {unit}" if unit in ("B", "KB") else f"{size:.1f} {unit}".replace(".", ",")
        size /= 1024
    return None


def _file_uri(path: Path) -> str:
    return path.resolve().as_uri()


def platform_name(platform: str | None) -> str:
    if not platform:
        return "Web"
    return PLATFORM_NAMES.get(platform.lower(), platform.capitalize())


def register_app_identity(icon_path: Path) -> None:
    """HKCU\\Software\\Classes\\AppUserModelId\\<APP_ID>: display name + icon for toasts (Win10 1903+)."""
    if sys.platform != "win32":
        return
    try:
        import winreg

        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"Software\Classes\AppUserModelId\{APP_ID}") as key:
            winreg.SetValueEx(key, "DisplayName", 0, winreg.REG_SZ, "SaveKit")
            winreg.SetValueEx(key, "IconUri", 0, winreg.REG_SZ, str(icon_path))
            winreg.SetValueEx(key, "IconBackgroundColor", 0, winreg.REG_SZ, "FFF3F5F4")
    except OSError as exc:
        logger.debug("Toast app identity not registered: %s", exc)


def ensure_icon(data_dir: Path) -> Path:
    icon = data_dir / "notify-icon.png"
    if not icon.exists():
        try:
            from .tray import _create_tray_icon

            _create_tray_icon().resize((256, 256)).save(icon)
        except Exception as exc:  # icon is cosmetic
            logger.debug("Notification icon not created: %s", exc)
    return icon


def build_completed_xml(jobs: list[dict[str, Any]], download_root: Path) -> str:
    """ToastGeneric XML for one or several completed jobs."""
    if len(jobs) == 1:
        job = jobs[0]
        files = [Path(f) for f in (job.get("outputFiles") or []) if f]
        main = Path(job["outputPath"]) if job.get("outputPath") else (files[0] if files else None)
        title = str(job.get("title") or (main.name if main else "İndirme"))
        size = sum(f.stat().st_size for f in files if f.exists()) if files else (
            main.stat().st_size if main and main.exists() else None
        )
        meta = " · ".join(
            p
            for p in (
                platform_name(job.get("platform")),
                _fmt_size(size),
                f"{len(files)} dosya" if len(files) > 1 else None,
                job.get("uploader"),
            )
            if p
        )
        folder = main.parent if main and main.exists() else download_root
        launch = _file_uri(folder)
        hero = ""
        if main and main.suffix.lower() in IMAGE_EXTS and main.exists():
            hero = f"<image placement=\"hero\" src={quoteattr(_file_uri(main))}/>"
        actions = []
        if main and main.exists():
            actions.append(
                f"<action content=\"Dosyayı aç\" activationType=\"protocol\" arguments={quoteattr(_file_uri(main))}/>"
            )
        actions.append(f"<action content=\"Klasörü göster\" activationType=\"protocol\" arguments={quoteattr(launch)}/>")
        heading = "İndirme tamamlandı"
        body = f"<text hint-maxLines=\"2\">{escape(title)}</text><text>{escape(meta)}</text>"
    else:
        names = [str(j.get("title") or Path(str(j.get("outputPath") or "")).name or "İndirme") for j in jobs]
        shown = ", ".join(names[:2])
        more = f" ve {len(names) - 2} tane daha" if len(names) > 2 else ""
        platforms = sorted({platform_name(j.get("platform")) for j in jobs})
        heading = f"{len(jobs)} indirme tamamlandı"
        body = f"<text hint-maxLines=\"2\">{escape(shown + more)}</text><text>{escape(' · '.join(platforms))}</text>"
        launch = _file_uri(download_root)
        hero = ""
        actions = [f"<action content=\"İndirmeler klasörü\" activationType=\"protocol\" arguments={quoteattr(launch)}/>"]

    return (
        f"<toast activationType=\"protocol\" launch={quoteattr(launch)}>"
        "<visual><binding template=\"ToastGeneric\">"
        f"<text>{escape(heading)}</text>{body}{hero}"
        "<text placement=\"attribution\">SaveKit</text>"
        "</binding></visual>"
        f"<actions>{''.join(actions)}</actions>"
        "</toast>"
    )


def build_failed_xml(job: dict[str, Any]) -> str:
    title = str(job.get("title") or job.get("url") or "İndirme")
    err = str(job.get("error") or "Bilinmeyen hata")
    if err.startswith("AUTH_REQUIRED:"):
        err = "Bu içerik oturum istiyor. Eklentiden bir kez izin vermen gerekiyor."
    err = err.splitlines()[0][:160]
    job_id = str(job.get("id") or "").strip()
    actions = ""
    if job_id:
        retry_uri = f"savekit://retry/{job_id}"
        actions = (
            "<actions>"
            f"<action content=\"Tekrar dene\" activationType=\"protocol\" arguments={quoteattr(retry_uri)}/>"
            "</actions>"
        )
    return (
        "<toast>"
        "<visual><binding template=\"ToastGeneric\">"
        "<text>İndirme başarısız</text>"
        f"<text hint-maxLines=\"2\">{escape(title)}</text>"
        f"<text>{escape(platform_name(job.get('platform')))} · {escape(err)}</text>"
        "<text placement=\"attribution\">SaveKit · panelden tekrar deneyebilirsin</text>"
        "</binding></visual>"
        f"{actions}"
        "</toast>"
    )


def build_clipboard_xml(url: str, platform: str) -> str:
    short_url = url if len(url) <= 120 else url[:117] + "…"
    return (
        "<toast>"
        "<visual><binding template=\"ToastGeneric\">"
        "<text>Desteklenen bağlantı kopyalandı</text>"
        f"<text hint-maxLines=\"2\">{escape(short_url)}</text>"
        f"<text>{escape(platform_name(platform))} · SaveKit panelinden indirebilirsin</text>"
        "<text placement=\"attribution\">SaveKit</text>"
        "</binding></visual>"
        "</toast>"
    )


def send_toast(xml: str) -> None:
    """Show a toast through WinRT from a hidden PowerShell (no extra Python dependency)."""
    if sys.platform != "win32" or os.environ.get("SAVEKIT_NO_NOTIFY") == "1":
        return
    xml_ps = xml.replace("'", "''")
    script = (
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null;"
        "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null;"
        "$x = [Windows.Data.Xml.Dom.XmlDocument]::new();"
        f"$x.LoadXml('{xml_ps}');"
        "$t = [Windows.UI.Notifications.ToastNotification]::new($x);"
        f"[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{APP_ID}').Show($t)"
    )
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    try:
        subprocess.Popen(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except OSError as exc:
        logger.debug("Toast not shown: %s", exc)


class DownloadNotifier:
    def __init__(
        self,
        *,
        get_mode: Callable[[], str],
        get_download_root: Callable[[], Path],
        sender: Callable[[str], None] = send_toast,
        window_sec: float = GROUP_WINDOW_SEC,
        is_panel_focused: Callable[[], bool] = lambda: False,
    ) -> None:
        self._panel_focused = is_panel_focused
        self._get_mode = get_mode
        self._get_root = get_download_root
        self._send = sender
        self._window = window_sec
        self._lock = threading.Lock()
        self._pending: list[dict[str, Any]] = []
        self._timer: threading.Timer | None = None

    def _mode(self) -> str:
        try:
            return self._get_mode()
        except Exception:
            return "completed"

    def completed(self, job: dict[str, Any]) -> None:
        if self._mode() == "off":
            return
        with self._lock:
            self._pending.append(job)
            if self._timer is None:
                self._timer = threading.Timer(self._window, self._flush)
                self._timer.daemon = True
                self._timer.start()

    def _flush(self) -> None:
        with self._lock:
            batch, self._pending, self._timer = self._pending, [], None
        if not batch or self._panel_focused():
            return
        try:
            self._send(build_completed_xml(batch, self._get_root()))
        except Exception as exc:
            logger.debug("Completed toast skipped: %s", exc)

    def failed(self, job: dict[str, Any]) -> None:
        if self._mode() != "all":
            return
        try:
            self._send(build_failed_xml(job))
        except Exception as exc:
            logger.debug("Failed toast skipped: %s", exc)

    def clipboard_detected(self, url: str, platform: str) -> None:
        if self._mode() == "off":
            return
        try:
            self._send(build_clipboard_xml(url, platform))
        except Exception as exc:
            logger.debug("Clipboard toast skipped: %s", exc)

    def info_message(self, heading: str, body: str) -> None:
        """Show a plain informational Windows toast (used for port conflicts and graceful exit)."""
        xml = (
            "<toast>"
            "<visual><binding template=\"ToastGeneric\">"
            f"<text>{escape(heading)}</text>"
            f"<text hint-maxLines=\"2\">{escape(body)}</text>"
            "<text placement=\"attribution\">SaveKit</text>"
            "</binding></visual>"
            "</toast>"
        )
        try:
            self._send(xml)
        except Exception as exc:
            logger.debug("Info toast skipped: %s", exc)

    def test(self) -> None:
        """Settings page "Test bildirimi": always shown regardless of mode."""
        root = self._get_root()
        self._send(
            "<toast activationType=\"protocol\" launch=" + quoteattr(_file_uri(root)) + ">"
            "<visual><binding template=\"ToastGeneric\">"
            "<text>Bildirimler çalışıyor</text>"
            "<text>İndirmeler bitince burada adı, boyutu ve kısayollarıyla görünecek.</text>"
            "<text placement=\"attribution\">SaveKit</text>"
            "</binding></visual>"
            "<actions><action content=\"İndirmeler klasörü\" activationType=\"protocol\" arguments="
            + quoteattr(_file_uri(root))
            + "/></actions></toast>"
        )

    def flush_now(self) -> None:
        """For tests: send what is pending without waiting for the window."""
        with self._lock:
            if self._timer:
                self._timer.cancel()
        self._flush()
