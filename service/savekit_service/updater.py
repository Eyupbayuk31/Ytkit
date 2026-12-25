from __future__ import annotations

import importlib.metadata
import json
import logging
import shutil
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

from .config import ServiceConfig
from .engines.ffmpeg_manager import FFmpegManager
from .engines.runtime_manager import BASE_ENGINE_PACKAGES, EngineRuntimeManager
from .engines.worker_client import WorkerClient
from .winproc import run_tree
from .ws import ConnectionManager

logger = logging.getLogger("savekit.updater")

TRACKED_DIST_NAMES = ["yt-dlp", "yt-dlp-ejs", "curl-cffi", "deno", "gallery-dl"]

# Nothing waits for the download, so a slow line gets time to finish it.
RESOLVE_TIMEOUT_SEC = 240.0
DOWNLOAD_TIMEOUT_SEC = 1800.0
INSTALL_TIMEOUT_SEC = 240.0
# An automatic update waits this long for running downloads to finish, then tries again next hour.
IDLE_WAIT_SEC = 900.0
IDLE_POLL_SEC = 5.0
RETRY_AFTER_HOURS = (1, 3, 12)


def _utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class EngineUpdater:
    """Self-updater for isolated engines (via EngineRuntimeManager) with backup, worker smoke test, and rollback (F28.3).

    New packages are looked up and downloaded while downloads keep running; the queue is only held
    (`is_updating`) for the short install step.
    """

    def __init__(
        self,
        *,
        config: ServiceConfig,
        ffmpeg: FFmpegManager,
        ws: ConnectionManager,
        runtime: EngineRuntimeManager | None = None,
        get_channel: Callable[[], str] = lambda: "stable",
        on_update_finished: Callable[[], None] | None = None,
        running_jobs: Callable[[], int] = lambda: 0,
    ) -> None:
        self.config = config
        self.ffmpeg = ffmpeg
        self.ws = ws
        self.runtime = runtime or EngineRuntimeManager(config.engines_dir)
        self._get_channel = get_channel
        self._on_update_finished = on_update_finished
        self._running_jobs = running_jobs
        self._installing = False
        self._urgent = threading.Event()  # a failing download is waiting for this update
        self._stop = threading.Event()  # the service is closing
        self.state_file = config.data_dir / "updater_state.json"
        self._lock = threading.Lock()
        self._running = False
        self._idle_event = threading.Event()
        self._idle_event.set()
        self._last_result: dict[str, Any] = self._load_state()

    @property
    def is_updating(self) -> bool:
        """True while engine files are being replaced: no download may start."""
        return self._installing

    def wait_if_updating(self, timeout: float = 240.0) -> bool:
        """Block up to timeout seconds while an engine update is running. Returns True when idle."""
        return self._idle_event.wait(timeout=timeout)

    def _load_state(self) -> dict[str, Any]:
        if self.state_file.exists():
            try:
                return json.loads(self.state_file.read_text(encoding="utf-8"))
            except Exception:
                pass
        return {
            "lastPythonUpdateAt": None,
            "lastFfmpegUpdateAt": None,
            "lastStatus": "idle",
            "lastError": None,
            "rolledBack": False,
        }

    def _save_state(self) -> None:
        self.state_file.write_text(json.dumps(self._last_result, indent=2), encoding="utf-8")

    def get_status(self) -> dict[str, Any]:
        return {
            **self._last_result,
            "running": self._running,
            "runtimePython": str(self.runtime.resolve_python()) if self.runtime.resolve_python() else None,
            "versions": self.snapshot_versions(),
        }

    def snapshot_versions(self) -> dict[str, str | None]:
        versions: dict[str, str | None] = {}
        worker = WorkerClient(self.runtime, ffmpeg_location=self.ffmpeg.location_for_ytdlp())
        ok, info = worker.selftest(timeout=15.0)
        if ok and isinstance(info.get("versions"), dict):
            for name in TRACKED_DIST_NAMES:
                versions[name] = info["versions"].get(name)
        else:
            for name in TRACKED_DIST_NAMES:
                try:
                    versions[name] = importlib.metadata.version(name)
                except importlib.metadata.PackageNotFoundError:
                    versions[name] = None
        versions["ffmpeg"] = self.ffmpeg.get_version()
        return versions

    def create_backup(self) -> Path:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        backup_dir = self.config.backups_dir / f"backup_{stamp}"
        backup_dir.mkdir(parents=True, exist_ok=True)

        versions = self.snapshot_versions()
        # deno reports "2.9.9 (stable, release, …)"; pip refuses the whole file unless only the number is kept.
        pinned_lines = [
            f"{name}=={ver.split()[0]}"
            for name, ver in versions.items()
            if name != "ffmpeg" and ver
        ]
        (backup_dir / "pinned_engines.txt").write_text("\n".join(pinned_lines) + "\n", encoding="utf-8")

        if self.ffmpeg.bin_dir.exists():
            ff_bak = backup_dir / "ffmpeg_bin"
            shutil.copytree(self.ffmpeg.bin_dir, ff_bak, dirs_exist_ok=True)

        existing = sorted(self.config.backups_dir.glob("backup_*"))
        for old in existing[:-5]:
            shutil.rmtree(old, ignore_errors=True)

        return backup_dir

    def run_smoke_test(self) -> tuple[bool, str | None]:
        worker = WorkerClient(self.runtime, ffmpeg_location=self.ffmpeg.location_for_ytdlp())
        ok, info = worker.selftest(timeout=25.0)
        if not ok:
            return False, str(info.get("error") or "Motor işçisi smoke testi başarısız.")[-300:]

        ff = self.ffmpeg.ffmpeg_path()
        if ff and ff.exists():
            ff_proc = subprocess.run([str(ff), "-version"], capture_output=True, encoding="utf-8", errors="replace", timeout=15, check=False)
            if ff_proc.returncode != 0:
                return False, "FFmpeg smoke testi başarısız."

        return True, None

    def rollback(self, backup_dir: Path) -> bool:
        logger.warning("Rolling back engines from backup %s", backup_dir)
        ok = True
        py = self.runtime.resolve_python()
        pinned = backup_dir / "pinned_engines.txt"
        if py is not None and pinned.exists() and pinned.read_text(encoding="utf-8").strip():
            try:
                args = ["install", "--quiet", "--no-warn-script-location", "-r", str(pinned)]
                self._pip(py, args, timeout=INSTALL_TIMEOUT_SEC, what="Eski sürüme dönüş")
            except (OSError, RuntimeError) as exc:
                logger.error("Python rollback failed: %s", exc)
                ok = False

        ff_bak = backup_dir / "ffmpeg_bin"
        if ff_bak.exists():
            self.ffmpeg.bin_dir.mkdir(parents=True, exist_ok=True)
            for item in ff_bak.iterdir():
                if item.is_file():
                    shutil.copy2(item, self.ffmpeg.bin_dir / item.name)
        return ok

    # ── Update steps ───────────────────────────────────────────────────────

    def _pip(self, py: Path, args: list[str], *, timeout: float, what: str, stoppable: bool = False) -> str:
        try:
            proc = run_tree([str(py), "-m", "pip", *args], timeout, self._stop if stoppable else None)
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError(f"{what} {round(timeout / 60)} dakikada bitmedi.") from exc
        if proc.returncode != 0:
            raise RuntimeError((proc.stderr or proc.stdout or f"{what} başarısız")[-300:])
        return proc.stdout or ""

    def _find_new(self, py: Path, channel: str) -> dict[str, str]:
        """Packages an upgrade would change, as {name: version}. Installs nothing."""
        # yt-dlp pins its own yt-dlp-ejs, so both are always resolved together.
        ytdlp = ["yt-dlp-ejs", "yt-dlp[default,curl-cffi]"]
        others = [p for p in BASE_ENGINE_PACKAGES if p != "yt-dlp-ejs"]
        # --pre only for yt-dlp on the nightly channel, never for deno/gallery-dl.
        calls = [[*others], ["--pre", *ytdlp]] if channel == "nightly" else [[*others, *ytdlp]]
        found: dict[str, str] = {}
        for packages in calls:
            out = self._pip(
                py,
                ["install", "--dry-run", "--quiet", "--report", "-", "--upgrade", "--prefer-binary", *packages],
                timeout=RESOLVE_TIMEOUT_SEC,
                what="Yeni sürüm denetimi",
                stoppable=True,
            )
            for entry in json.loads(out)["install"]:
                found[str(entry["metadata"]["name"])] = str(entry["metadata"]["version"])
        return found

    def _fetch(self, py: Path, packages: dict[str, str], folder: Path) -> list[Path]:
        pins = [f"{name}=={version}" for name, version in packages.items()]
        self._pip(
            py,
            ["download", "--quiet", "--no-deps", "--prefer-binary", "--dest", str(folder), *pins],
            timeout=DOWNLOAD_TIMEOUT_SEC,
            what="Motor paketlerinin indirilmesi",
            stoppable=True,
        )
        return sorted(folder.iterdir())

    def _hold_queue(self, on: bool) -> None:
        self._installing = on
        if not on and self._on_update_finished is not None:
            try:
                self._on_update_finished()
            except Exception as exc:
                logger.warning("Queue could not be resumed after the engine update: %s", exc)

    def _hold_when_idle(self) -> bool:
        """Hold the queue at a moment when nothing is downloading. False when that moment did not come."""
        deadline = time.monotonic() + IDLE_WAIT_SEC
        while True:
            if self._urgent.is_set() or self._running_jobs() == 0:
                self._installing = True
                # A job may have started between the check and the hold.
                if self._urgent.is_set() or self._running_jobs() == 0:
                    return True
                self._hold_queue(False)
            if self._stop.is_set() or time.monotonic() >= deadline:
                return False
            self._urgent.wait(IDLE_POLL_SEC)

    def update_engines(
        self, *, include_ffmpeg: bool = False, channel: str | None = None, background: bool = False
    ) -> dict[str, Any]:
        """Update the engines. `background` waits for a quiet moment and spaces out failed attempts."""
        if not self._lock.acquire(blocking=False):
            return {"ok": False, "skipped": True, "message": "Güncelleme zaten çalışıyor."}

        self._running = True
        self._idle_event.clear()
        self.ws.broadcast_threadsafe({"type": "update.status", "status": "running", "includeFfmpeg": include_ffmpeg})
        backup_dir: Path | None = None
        try:
            effective_channel = (channel or self._get_channel() or "stable").lower()
            py = self.runtime.resolve_python()
            if py is None:
                py = self.runtime.ensure_installed(channel=effective_channel)

            with tempfile.TemporaryDirectory(prefix="savekit_engines_", ignore_cleanup_errors=True) as tmp:
                wheels = Path(tmp) / "wheels"
                wheels.mkdir()
                packages = self._find_new(py, effective_channel)
                files = self._fetch(py, packages, wheels) if packages else []
                ffmpeg_bins = self.ffmpeg.fetch(Path(tmp)) if include_ffmpeg else None

                if files or ffmpeg_bins:
                    if background:
                        if not self._hold_when_idle():
                            logger.info("Engine update postponed: downloads are still running")
                            return {"ok": False, "deferred": True, "message": "İndirmeler bitince güncellenecek."}
                    else:
                        self._installing = True
                    backup_dir = self.create_backup()
                    if files:
                        self._pip(
                            py,
                            ["install", "--quiet", "--no-deps", "--no-warn-script-location", *map(str, files)],
                            timeout=INSTALL_TIMEOUT_SEC,
                            what="Motor paketlerinin kurulumu",
                        )
                    if ffmpeg_bins:
                        self.ffmpeg.install_from(ffmpeg_bins)
                        self._last_result["lastFfmpegUpdateAt"] = _utc_iso()

                    smoke_ok, smoke_err = self.run_smoke_test()
                    if not smoke_ok:
                        self.rollback(backup_dir)
                        return self._failed("rolled_back", smoke_err or "", background=background, rolled_back=True)

            self._last_result.update(
                {
                    "lastPythonUpdateAt": _utc_iso(),
                    "lastStatus": "ok",
                    "lastError": None,
                    "rolledBack": False,
                    "failures": 0,
                    "nextAttemptAt": None,
                }
            )
            self._save_state()
            versions = self.snapshot_versions()
            self.ws.broadcast_threadsafe({"type": "update.status", "status": "ok", "versions": versions})
            logger.info("Engine update succeeded (%s): %s", packages or "nothing new", versions)
            return {"ok": True, "rolledBack": False, "versions": versions}
        except InterruptedError:
            return {"ok": False, "skipped": True, "message": "Servis kapanıyor."}
        except Exception as exc:
            logger.error("Engine update failed: %s", exc)
            if backup_dir is not None:  # nothing was replaced before the backup
                self.rollback(backup_dir)
            return self._failed("failed", str(exc), background=background, rolled_back=backup_dir is not None)
        finally:
            self._running = False
            self._urgent.clear()
            self._idle_event.set()
            self._lock.release()
            if self._installing:
                self._hold_queue(False)
            # Jobs held for the update are back in line: let the panel reload them.
            self.ws.broadcast_threadsafe({"type": "update.status", "status": "idle"})

    def start_background_update(self, *, include_ffmpeg: bool = False) -> threading.Thread:
        """Automatic update on its own thread: a slow download holds up neither the hourly checks nor closing."""
        thread = threading.Thread(
            target=self.update_engines,
            kwargs={"include_ffmpeg": include_ffmpeg, "background": True},
            name="savekit-engine-update",
            daemon=True,
        )
        thread.start()
        return thread

    def stop(self) -> None:
        """End a lookup, download or wait that is under way. An install step is left to finish."""
        self._stop.set()

    def _failed(self, status: str, error: str, *, background: bool, rolled_back: bool) -> dict[str, Any]:
        self._last_result.update({"lastStatus": status, "lastError": error, "rolledBack": rolled_back})
        if background:
            failures = int(self._last_result.get("failures") or 0) + 1
            hours = RETRY_AFTER_HOURS[min(failures, len(RETRY_AFTER_HOURS)) - 1]
            self._last_result["failures"] = failures
            self._last_result["nextAttemptAt"] = (datetime.now(timezone.utc) + timedelta(hours=hours)).isoformat()
        self._save_state()
        self.ws.broadcast_threadsafe({"type": "update.status", "status": status, "error": error})
        return {"ok": False, "rolledBack": rolled_back, "error": error}

    def quick_auto_update_for_retry(self) -> bool:
        """Called by JobManager on extractor/signature errors to update and allow 1 retry."""
        if self._running:
            # An automatic update is already fetching packages: have it install now instead of when idle.
            self._urgent.set()
            return self.wait_if_updating() and self._last_result.get("lastStatus") == "ok"
        res = self.update_engines(include_ffmpeg=False)
        return bool(res.get("ok"))

    def may_retry_now(self) -> bool:
        """False while automatic updates are spaced out after failures."""
        ts = self._last_result.get("nextAttemptAt")
        try:
            return not ts or datetime.now(timezone.utc) >= datetime.fromisoformat(str(ts))
        except ValueError:
            return True

    def is_ffmpeg_due(self, days: int = 7) -> bool:
        ts = self._last_result.get("lastFfmpegUpdateAt")
        if not ts:
            return not bool(self.ffmpeg.ffmpeg_path())
        try:
            last = datetime.fromisoformat(ts)
            return (datetime.now(timezone.utc) - last).total_seconds() >= days * 86400
        except Exception:
            return True

    def is_python_due(self, hours: int = 12) -> bool:
        ts = self._last_result.get("lastPythonUpdateAt")
        if not ts:
            return True
        try:
            last = datetime.fromisoformat(ts)
            return (datetime.now(timezone.utc) - last).total_seconds() >= hours * 3600
        except Exception:
            return True
