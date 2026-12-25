from __future__ import annotations

import importlib.metadata
import json
import logging
import shutil
import subprocess
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from .config import ServiceConfig
from .engines.ffmpeg_manager import FFmpegManager
from .engines.runtime_manager import BASE_ENGINE_PACKAGES, EngineRuntimeManager
from .engines.worker_client import WorkerClient
from .ws import ConnectionManager

logger = logging.getLogger("savekit.updater")

TRACKED_DIST_NAMES = ["yt-dlp", "yt-dlp-ejs", "curl-cffi", "deno", "gallery-dl"]


def _utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class EngineUpdater:
    """Self-updater for isolated engines (via EngineRuntimeManager) with backup, worker smoke test, and rollback (F28.3)."""

    def __init__(
        self,
        *,
        config: ServiceConfig,
        ffmpeg: FFmpegManager,
        ws: ConnectionManager,
        runtime: EngineRuntimeManager | None = None,
        get_channel: Callable[[], str] = lambda: "stable",
        on_update_finished: Callable[[], None] | None = None,
    ) -> None:
        self.config = config
        self.ffmpeg = ffmpeg
        self.ws = ws
        self.runtime = runtime or EngineRuntimeManager(config.engines_dir)
        self._get_channel = get_channel
        self._on_update_finished = on_update_finished
        self.state_file = config.data_dir / "updater_state.json"
        self._lock = threading.Lock()
        self._running = False
        self._idle_event = threading.Event()
        self._idle_event.set()
        self._last_result: dict[str, Any] = self._load_state()

    @property
    def is_updating(self) -> bool:
        return self._running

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
            proc = subprocess.run(
                [str(py), "-m", "pip", "install", "--quiet", "--no-warn-script-location", "-r", str(pinned)],
                capture_output=True,
                encoding="utf-8", errors="replace",
                timeout=180,
                check=False,
            )
            if proc.returncode != 0:
                logger.error("Python rollback failed: %s", proc.stderr[-300:])
                ok = False

        ff_bak = backup_dir / "ffmpeg_bin"
        if ff_bak.exists():
            self.ffmpeg.bin_dir.mkdir(parents=True, exist_ok=True)
            for item in ff_bak.iterdir():
                if item.is_file():
                    shutil.copy2(item, self.ffmpeg.bin_dir / item.name)
        return ok

    def update_engines(self, *, include_ffmpeg: bool = False, channel: str | None = None) -> dict[str, Any]:
        if not self._lock.acquire(blocking=False):
            return {"ok": False, "skipped": True, "message": "Güncelleme zaten çalışıyor."}

        self._running = True
        self._idle_event.clear()
        self.ws.broadcast_threadsafe({"type": "update.status", "status": "running", "includeFfmpeg": include_ffmpeg})
        backup_dir = self.create_backup()

        try:
            py = self.runtime.resolve_python()
            if py is None:
                py = self.runtime.ensure_installed(channel=channel or self._get_channel())

            effective_channel = (channel or self._get_channel() or "stable").lower()

            # 1) Update non-yt-dlp engines strictly on stable (never pass --pre to deno/gallery-dl)
            cmd_base = [
                str(py),
                "-m",
                "pip",
                "install",
                "--upgrade",
                "--quiet",
                "--no-warn-script-location",
                *BASE_ENGINE_PACKAGES,
            ]
            proc_base = subprocess.run(cmd_base, capture_output=True, encoding="utf-8", errors="replace", timeout=240, check=False)
            if proc_base.returncode != 0:
                raise RuntimeError((proc_base.stderr or proc_base.stdout or "Motor paket güncellemesi başarısız")[-300:])

            # 2) Update yt-dlp (use --pre ONLY when channel == 'nightly')
            cmd_yt = [
                str(py),
                "-m",
                "pip",
                "install",
                "--upgrade",
                "--quiet",
                "--no-warn-script-location",
            ]
            if effective_channel == "nightly":
                cmd_yt.append("--pre")
            cmd_yt.append("yt-dlp[default,curl-cffi]")
            proc_yt = subprocess.run(cmd_yt, capture_output=True, encoding="utf-8", errors="replace", timeout=240, check=False)
            if proc_yt.returncode != 0:
                raise RuntimeError((proc_yt.stderr or proc_yt.stdout or "yt-dlp güncellemesi başarısız")[-300:])

            if include_ffmpeg:
                self.ffmpeg.ensure_installed(force=True)
                self._last_result["lastFfmpegUpdateAt"] = _utc_iso()

            smoke_ok, smoke_err = self.run_smoke_test()
            if not smoke_ok:
                self.rollback(backup_dir)
                self._last_result.update(
                    {
                        "lastStatus": "rolled_back",
                        "lastError": smoke_err,
                        "rolledBack": True,
                    }
                )
                self._save_state()
                self.ws.broadcast_threadsafe(
                    {"type": "update.status", "status": "rolled_back", "error": smoke_err}
                )
                return {"ok": False, "rolledBack": True, "error": smoke_err}

            self._last_result.update(
                {
                    "lastPythonUpdateAt": _utc_iso(),
                    "lastStatus": "ok",
                    "lastError": None,
                    "rolledBack": False,
                }
            )
            self._save_state()
            versions = self.snapshot_versions()
            self.ws.broadcast_threadsafe({"type": "update.status", "status": "ok", "versions": versions})
            logger.info("Engine update succeeded: %s", versions)
            return {"ok": True, "rolledBack": False, "versions": versions}
        except Exception as exc:
            logger.error("Engine update failed (%s); rolling back", exc)
            self.rollback(backup_dir)
            self._last_result.update(
                {
                    "lastStatus": "failed",
                    "lastError": str(exc),
                    "rolledBack": True,
                }
            )
            self._save_state()
            self.ws.broadcast_threadsafe({"type": "update.status", "status": "failed", "error": str(exc)})
            return {"ok": False, "rolledBack": True, "error": str(exc)}
        finally:
            self._running = False
            self._idle_event.set()
            self._lock.release()
            if self._on_update_finished is not None:
                try:
                    self._on_update_finished()
                except Exception:
                    pass

    def quick_auto_update_for_retry(self) -> bool:
        """Called by JobManager on extractor/signature errors to update and allow 1 retry."""
        res = self.update_engines(include_ffmpeg=False)
        return bool(res.get("ok"))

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
