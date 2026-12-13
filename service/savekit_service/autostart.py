from __future__ import annotations

import logging
import subprocess
import sys
from pathlib import Path

logger = logging.getLogger("savekit.autostart")

TASK_NAME = "SaveKitLocalService"


def _service_command() -> str:
    if getattr(sys, "frozen", False):
        return f'"{sys.executable}" --tray'
    return f'"{sys.executable}" -m savekit_service.main --tray'


def is_autostart_enabled() -> bool:
    if sys.platform != "win32":
        return False
    proc = subprocess.run(
        ["schtasks.exe", "/Query", "/TN", TASK_NAME],
        capture_output=True,
        text=True,
        check=False,
    )
    return proc.returncode == 0


def set_autostart(enabled: bool, *, delay_seconds: int = 30) -> tuple[bool, str]:
    if sys.platform != "win32":
        return False, "Görev Zamanlayıcı yalnızca Windows'ta desteklenir."

    if not enabled:
        proc = subprocess.run(
            ["schtasks.exe", "/Delete", "/TN", TASK_NAME, "/F"],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0 or "cannot find" in (proc.stderr or "").lower():
            return True, "Otomatik başlatma devre dışı bırakıldı."
        return False, (proc.stderr or proc.stdout).strip()

    delay_mm = delay_seconds // 60
    delay_ss = delay_seconds % 60
    delay_str = f"{delay_mm:04d}:{delay_ss:02d}"
    cmd = [
        "schtasks.exe",
        "/Create",
        "/TN", TASK_NAME,
        "/SC", "ONLOGON",
        "/DELAY", delay_str,
        "/TR", _service_command(),
        "/RL", "LIMITED",
        "/F",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode == 0:
        logger.info("Scheduled task %s created (ONLOGON, delay=%s)", TASK_NAME, delay_str)
        return True, "Oturum açılışında gecikmeli başlatma etkinleştirildi."
    logger.warning("Failed to configure autostart task: %s", proc.stderr or proc.stdout)
    return False, (proc.stderr or proc.stdout).strip()


def notify_windows(title: str, message: str, *, file_path: Path | None = None) -> None:
    """Non-blocking Windows notification on download completion."""
    if sys.platform != "win32":
        return
    try:
        safe_title = title.replace("'", "''")[:80]
        safe_msg = message.replace("'", "''")[:180]
        ps = (
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; "
            "$template = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent("
            "[Windows.UI.Notifications.ToastTemplateType]::ToastText02); "
            "$nodes = $template.GetElementsByTagName('text'); "
            f"$nodes.Item(0).AppendChild($template.CreateTextNode('{safe_title}')) | Out-Null; "
            f"$nodes.Item(1).AppendChild($template.CreateTextNode('{safe_msg}')) | Out-Null; "
            "$toast = [Windows.UI.Notifications.ToastNotification]::new($template); "
            "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('SaveKit').Show($toast)"
        )
        subprocess.Popen(
            ["powershell.exe", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except Exception as exc:
        logger.debug("Windows toast notification skipped: %s", exc)
