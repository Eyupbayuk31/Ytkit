"""Windows autostart management (F27.1, F27.2).

Primary mechanism: HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run\\SaveKit
- Requires no administrator privileges (compatible with PrivilegesRequired=lowest).
- No AC-power restriction, no battery-stop kill, no 72-hour execution timeout.
- Uses `--tray --background --startup-delay 20` so login stays fast and no window pops up.

Also includes:
- Safe XML generator for Task Scheduler (battery/timeout/restart hardened) when task mode is requested.
- Legacy `SaveKitLocalService` scheduled task cleanup during migration.
- `reconcile_autostart(settings)` called at service startup to keep OS state in sync with user settings.
"""

from __future__ import annotations

from functools import cache
import logging
import os
import shlex
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

logger = logging.getLogger("savekit.autostart")

TASK_NAME = "SaveKitLocalService"
RUN_KEY_PATH = r"Software\Microsoft\Windows\CurrentVersion\Run"
RUN_VALUE_NAME = "SaveKit"
DEFAULT_STARTUP_DELAY_SEC = 20

_last_error: str | None = None


def _resolve_pythonw(executable: str) -> str:
    exe = Path(executable)
    if exe.name.lower() == "python.exe":
        candidate = exe.with_name("pythonw.exe")
        if candidate.exists():
            return str(candidate)
    return str(exe)


def _find_dev_launcher() -> Path | None:
    candidate = Path(__file__).resolve().parents[1] / "savekit_launcher.pyw"
    return candidate if candidate.exists() else None


def build_service_command(*, delay_seconds: int = DEFAULT_STARTUP_DELAY_SEC) -> str:
    delay = max(0, int(delay_seconds))
    flags = f"--tray --background --startup-delay {delay}"
    if getattr(sys, "frozen", False):
        return f'"{sys.executable}" {flags}'
    pyw = _resolve_pythonw(sys.executable)
    launcher = _find_dev_launcher()
    if launcher is not None:
        return f'"{pyw}" "{launcher}" {flags}'
    return f'"{pyw}" -m savekit_service.main {flags}'


def _extract_command_executable(command: str | None) -> Path | None:
    if not command:
        return None
    try:
        parts = shlex.split(command, posix=False)
    except ValueError:
        return None
    if not parts:
        return None
    first = parts[0].strip('"').strip("'")
    return Path(first) if first else None


def _command_path_ok(command: str | None, expected_command: str | None = None) -> bool:
    if not command:
        return False
    exe = _extract_command_executable(command)
    if exe is None or not exe.exists():
        return False
    if expected_command:
        expected_exe = _extract_command_executable(expected_command)
        if expected_exe and exe.resolve() != expected_exe.resolve():
            return False
    return True


def _get_winreg() -> Any | None:
    if sys.platform != "win32":
        return None
    import winreg

    return winreg


def read_run_key() -> str | None:
    winreg = _get_winreg()
    if winreg is None:
        return None
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY_PATH, 0, winreg.KEY_READ) as key:
            val, _ = winreg.QueryValueEx(key, RUN_VALUE_NAME)
            return str(val) if val else None
    except FileNotFoundError:
        return None
    except OSError as exc:
        logger.debug("Could not read HKCU Run key: %s", exc)
        return None


def write_run_key(command: str) -> tuple[bool, str]:
    winreg = _get_winreg()
    if winreg is None:
        return False, "Kayıt defteri yalnızca Windows'ta desteklenir."
    try:
        with winreg.CreateKey(winreg.HKEY_CURRENT_USER, RUN_KEY_PATH) as key:
            winreg.SetValueEx(key, RUN_VALUE_NAME, 0, winreg.REG_SZ, command)
        return True, "Oturum açılışında başlatma etkinleştirildi."
    except OSError as exc:
        return False, f"Kayıt defteri yazılamadı: {exc}"


def delete_run_key() -> tuple[bool, str]:
    winreg = _get_winreg()
    if winreg is None:
        return False, "Kayıt defteri yalnızca Windows'ta desteklenir."
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, RUN_KEY_PATH, 0, winreg.KEY_SET_VALUE) as key:
            winreg.DeleteValue(key, RUN_VALUE_NAME)
        return True, "Otomatik başlatma devre dışı bırakıldı."
    except FileNotFoundError:
        return True, "Otomatik başlatma zaten kapalı."
    except OSError as exc:
        return False, f"Kayıt defteri silinemedi: {exc}"


def build_task_xml(command: str, *, delay_seconds: int = DEFAULT_STARTUP_DELAY_SEC, user_id: str | None = None) -> str:
    """Generate a hardened Windows Task Scheduler XML (no battery kill, no 72h limit, restart on failure)."""
    parts = shlex.split(command, posix=False)
    exe = parts[0].strip('"') if parts else sys.executable
    args = " ".join(parts[1:]) if len(parts) > 1 else "--tray --background"
    delay_iso = f"PT{max(0, int(delay_seconds))}S"
    user_block = f"<UserId>{escape(user_id)}</UserId>" if user_id else ""
    return (
        '<?xml version="1.0" encoding="UTF-16"?>\n'
        '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">\n'
        "  <Triggers>\n"
        "    <LogonTrigger>\n"
        "      <Enabled>true</Enabled>\n"
        f"      <Delay>{delay_iso}</Delay>\n"
        f"      {user_block}\n"
        "    </LogonTrigger>\n"
        "  </Triggers>\n"
        "  <Principals>\n"
        '    <Principal id="Author">\n'
        "      <LogonType>InteractiveToken</LogonType>\n"
        "      <RunLevel>LeastPrivilege</RunLevel>\n"
        "    </Principal>\n"
        "  </Principals>\n"
        "  <Settings>\n"
        "    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\n"
        "    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\n"
        "    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\n"
        "    <AllowHardTerminate>true</AllowHardTerminate>\n"
        "    <StartWhenAvailable>true</StartWhenAvailable>\n"
        "    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>\n"
        "    <AllowStartOnDemand>true</AllowStartOnDemand>\n"
        "    <Enabled>true</Enabled>\n"
        "    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>\n"
        "    <RestartOnFailure>\n"
        "      <Interval>PT1M</Interval>\n"
        "      <Count>3</Count>\n"
        "    </RestartOnFailure>\n"
        "  </Settings>\n"
        "  <Actions Context=\"Author\">\n"
        "    <Exec>\n"
        f"      <Command>{escape(exe)}</Command>\n"
        f"      <Arguments>{escape(args)}</Arguments>\n"
        "    </Exec>\n"
        "  </Actions>\n"
        "</Task>\n"
    )


@cache
def _query_legacy_task() -> bool:
    if sys.platform != "win32":
        return False
    proc = subprocess.run(
        ["schtasks.exe", "/Query", "/TN", TASK_NAME],
        capture_output=True,
        encoding=("oem" if os.name == "nt" else "utf-8"), errors="replace",
        check=False,
    )
    return proc.returncode == 0


def _delete_legacy_task() -> None:
    if sys.platform != "win32":
        return
    try:
        subprocess.run(
            ["schtasks.exe", "/Delete", "/TN", TASK_NAME, "/F"],
            capture_output=True,
            encoding=("oem" if os.name == "nt" else "utf-8"), errors="replace",
            check=False,
        )
    except OSError:
        pass
    finally:
        _query_legacy_task.cache_clear()


def create_hardened_task(command: str, *, delay_seconds: int = DEFAULT_STARTUP_DELAY_SEC) -> tuple[bool, str]:
    if sys.platform != "win32":
        return False, "Görev Zamanlayıcı yalnızca Windows'ta desteklenir."
    xml_body = build_task_xml(command, delay_seconds=delay_seconds, user_id=os.environ.get("USERNAME"))
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile("w", encoding="utf-16", suffix=".xml", delete=False) as fh:
            fh.write(xml_body)
            tmp_path = Path(fh.name)
        proc = subprocess.run(
            ["schtasks.exe", "/Create", "/TN", TASK_NAME, "/XML", str(tmp_path), "/F"],
            capture_output=True,
            encoding=("oem" if os.name == "nt" else "utf-8"), errors="replace",
            check=False,
        )
        if proc.returncode == 0:
            return True, "Görev Zamanlayıcı kaydı oluşturuldu."
        return False, (proc.stderr or proc.stdout).strip()
    except OSError as exc:
        return False, str(exc)
    finally:
        _query_legacy_task.cache_clear()
        if tmp_path is not None:
            tmp_path.unlink(missing_ok=True)


def is_autostart_enabled() -> bool:
    if sys.platform != "win32":
        return False
    if read_run_key():
        return True
    return _query_legacy_task()


def set_autostart(
    enabled: bool,
    *,
    delay_seconds: int = DEFAULT_STARTUP_DELAY_SEC,
    prefer_task: bool = False,
) -> tuple[bool, str]:
    global _last_error
    if sys.platform != "win32":
        return False, "Otomatik başlatma yalnızca Windows'ta desteklenir."

    if not enabled:
        ok, msg = delete_run_key()
        _delete_legacy_task()
        _last_error = None if ok else msg
        return ok, msg

    command = build_service_command(delay_seconds=delay_seconds)
    if prefer_task:
        ok, msg = create_hardened_task(command, delay_seconds=delay_seconds)
        if ok:
            delete_run_key()
            _last_error = None
            logger.info("Autostart configured via hardened scheduled task %s", TASK_NAME)
            return True, msg
        logger.warning("Task Scheduler creation failed (%s); falling back to HKCU Run key", msg)

    ok, msg = write_run_key(command)
    if ok:
        # Remove legacy SaveKitLocalService task so the app does not start twice
        _delete_legacy_task()
        _last_error = None
        logger.info("Autostart configured via HKCU Run key (%s)", command)
    else:
        _last_error = msg
        logger.warning("Failed to write HKCU Run key: %s", msg)
    return ok, msg


def get_autostart_status(setting: bool) -> dict[str, Any]:
    expected = build_service_command()
    if sys.platform != "win32":
        return {
            "setting": setting,
            "registered": False,
            "mechanism": None,
            "command": None,
            "pathOk": False,
            "lastError": _last_error,
        }
    run_cmd = read_run_key()
    if run_cmd:
        return {
            "setting": setting,
            "registered": True,
            "mechanism": "run_key",
            "command": run_cmd,
            "pathOk": _command_path_ok(run_cmd, expected),
            "lastError": _last_error,
        }
    if _query_legacy_task():
        return {
            "setting": setting,
            "registered": True,
            "mechanism": "task",
            "command": None,
            "pathOk": False,  # legacy task should be migrated to Run key
            "lastError": _last_error,
        }
    return {
        "setting": setting,
        "registered": False,
        "mechanism": None,
        "command": None,
        "pathOk": False,
        "lastError": _last_error,
    }


def reconcile_autostart(settings: Any) -> dict[str, Any]:
    """Ensure OS autostart registration matches `settings.autoStart` and points to the current executable."""
    want = bool(getattr(settings, "autoStart", False))
    if os.environ.get("SAVEKIT_SKIP_OS_TASKS") == "1" or sys.platform != "win32":
        return {
            "setting": want,
            "registered": False,
            "mechanism": None,
            "command": None,
            "pathOk": False,
            "lastError": None,
        }

    status = get_autostart_status(want)
    expected = build_service_command()
    if want:
        needs_write = (
            not status["registered"]
            or status["mechanism"] != "run_key"
            or not status["pathOk"]
            or (status["command"] or "").strip() != expected.strip()
        )
        if needs_write:
            ok, msg = set_autostart(True)
            logger.info("Autostart reconciled (enable, ok=%s): %s", ok, msg)
    else:
        if status["registered"]:
            ok, msg = set_autostart(False)
            logger.info("Autostart reconciled (disable, ok=%s): %s", ok, msg)

    return get_autostart_status(want)
