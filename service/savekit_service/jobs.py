from __future__ import annotations

import errno
import logging
import os
import shutil
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable

from .autostart import notify_windows
from .config import ServiceConfig
from .db import Database, utc_now_iso
from .engines.ffmpeg_manager import FFmpegManager
from .engines.ytdlp_engine import (
    AuthRequiredError,
    DownloadCancelledError,
    ExtractorOutdatedError,
    YtDlpEngine,
    detect_platform,
)
from .models import DownloadOptions, DownloadRequest
from .ws import ConnectionManager

logger = logging.getLogger("savekit.jobs")


class JobManager:
    """Manages queued, active, paused, and completed download jobs."""

    def __init__(
        self,
        *,
        config: ServiceConfig,
        db: Database,
        ws: ConnectionManager,
        ffmpeg: FFmpegManager,
        engine_runner: Callable[..., dict[str, Any]] | None = None,
        cookie_resolver: Callable[[str | None], Any] | None = None,
        auto_updater: Callable[[], bool] | None = None,
    ) -> None:
        self.config = config
        self.db = db
        self.ws = ws
        self.ffmpeg = ffmpeg
        self.engine_runner = engine_runner
        self.cookie_resolver = cookie_resolver
        self.auto_updater = auto_updater

        settings = db.get_settings()
        self._executor = ThreadPoolExecutor(max_workers=max(1, settings.maxConcurrent), thread_name_prefix="savekit-job")
        self._lock = threading.RLock()
        self._cancel_events: dict[str, threading.Event] = {}
        self._pause_events: dict[str, threading.Event] = {}
        self._global_paused = False

    def shutdown(self) -> None:
        with self._lock:
            for ev in self._cancel_events.values():
                ev.set()
        self._executor.shutdown(wait=False, cancel_futures=True)

    def _merge_preset(self, platform: str, request: DownloadRequest) -> DownloadOptions:
        settings = self.db.get_settings()
        opts = request.options.model_dump()
        preset_key = request.preset or None
        if preset_key and preset_key in settings.presets:
            preset_vals = settings.presets[preset_key]
            merged = {**opts, **{k: v for k, v in preset_vals.items() if k in opts}}
            return DownloadOptions.model_validate(merged)
        return request.options

    def enqueue(self, request: DownloadRequest) -> dict[str, Any]:
        platform = detect_platform(request.url)
        options = self._merge_preset(platform, request)
        job_id = f"job_{uuid.uuid4().hex[:12]}"
        job = self.db.create_job(
            job_id=job_id,
            url=request.url,
            platform=platform,
            title=request.title or request.url,
            options=options.model_dump(),
        )
        cancel_ev = threading.Event()
        pause_ev = threading.Event()
        if self._global_paused:
            pause_ev.set()
        with self._lock:
            self._cancel_events[job_id] = cancel_ev
            self._pause_events[job_id] = pause_ev

        self.ws.broadcast_threadsafe({"type": "job.created", "job": job})
        self._executor.submit(
            self._run_job,
            job_id,
            request.url,
            options,
            request.items,
            request.cookiesRef,
            cancel_ev,
            pause_ev,
        )
        return job

    def _run_job(
        self,
        job_id: str,
        url: str,
        options: DownloadOptions,
        items: list[int] | None,
        cookies_ref: str | None,
        cancel_ev: threading.Event,
        pause_ev: threading.Event,
    ) -> None:
        last_emit = 0.0

        def progress_cb(data: dict[str, Any]) -> None:
            nonlocal last_emit
            now = time.monotonic()
            stage = data.get("stage", "downloading")
            progress = float(data.get("progress", 0.0))
            if stage == "downloading" and (now - last_emit) < 0.25 and progress < 99.0:
                return
            last_emit = now

            status_val = "paused" if pause_ev.is_set() else (
                "processing" if stage == "processing" else "downloading"
            )
            update_fields: dict[str, Any] = {
                "status": status_val,
                "stage": stage,
                "progress": progress,
            }
            for k in ("downloadedBytes", "totalBytes", "speedBps", "etaSeconds", "title", "uploader", "engine"):
                if data.get(k) is not None:
                    update_fields[k] = data[k]

            updated = self.db.update_job(job_id, **update_fields)
            if updated:
                self.ws.broadcast_threadsafe(
                    {
                        "type": "job.progress",
                        "jobId": job_id,
                        "status": updated["status"],
                        "stage": updated["stage"],
                        "engine": updated["engine"],
                        "progress": updated["progress"],
                        "downloadedBytes": updated["downloadedBytes"],
                        "totalBytes": updated["totalBytes"],
                        "speedBps": updated["speedBps"],
                        "etaSeconds": updated["etaSeconds"],
                        "title": updated["title"],
                    }
                )

        settings = self.db.get_settings()
        download_root = Path(settings.downloadDir).expanduser().resolve()
        download_root.mkdir(parents=True, exist_ok=True)

        # Disk-full preflight guard (default minimum: 100 MB)
        min_free = int(os.environ.get("SAVEKIT_MIN_FREE_BYTES", str(100 * 1024 * 1024)))
        try:
            free_bytes = shutil.disk_usage(download_root).free
            if free_bytes < min_free:
                raise OSError(errno.ENOSPC, "Disk alanı yetersiz (indirme başlatılamadı).")
        except OSError as exc:
            if exc.errno == errno.ENOSPC:
                msg = "Disk dolu: yeterli boş alan yok. Yer açtıktan sonra Tekrar İndir kullanabilirsin."
                updated = self.db.update_job(job_id, status="failed", stage="disk_full", error=msg)
                self.ws.broadcast_threadsafe({"type": "job.failed", "jobId": job_id, "error": msg, "job": updated})
                return

        self.db.update_job(job_id, status="downloading", stage="starting", progress=0.0)

        cookie_ctx = self.cookie_resolver(cookies_ref) if self.cookie_resolver else None

        def _execute(cookiefile: Path | None) -> dict[str, Any]:
            if self.engine_runner is not None:
                return self.engine_runner(
                    url=url,
                    options=options,
                    download_root=download_root,
                    filename_template=settings.filenameTemplate,
                    progress_cb=progress_cb,
                    cancel_event=cancel_ev,
                    pause_event=pause_ev,
                    cookiefile=cookiefile,
                    archive_path=self.config.archive_path if settings.useArchive else None,
                    items=items,
                    rate_limit_bps=settings.rateLimitBps,
                    profile_delay_sec=settings.profileRateLimitDelaySec,
                )
            ytdlp = YtDlpEngine(ffmpeg_location=self.ffmpeg.location_for_ytdlp())
            return ytdlp.download(
                url,
                options=options,
                download_root=download_root,
                filename_template=settings.filenameTemplate,
                progress_cb=progress_cb,
                cancel_event=cancel_ev,
                pause_event=pause_ev,
                cookiefile=cookiefile,
                archive_path=self.config.archive_path if settings.useArchive else None,
                items=items,
                rate_limit_bps=settings.rateLimitBps,
                profile_delay_sec=settings.profileRateLimitDelaySec,
            )

        try:
            if cookie_ctx is not None:
                with cookie_ctx as cookiefile:
                    result = self._execute_with_retry(_execute, cookiefile, job_id)
            else:
                result = self._execute_with_retry(_execute, None, job_id)

            updated = self.db.update_job(
                job_id,
                status="completed",
                stage="completed",
                progress=100.0,
                engine=result.get("engine"),
                engineAttempts=result.get("engineAttempts", []),
                title=result.get("title"),
                uploader=result.get("uploader"),
                outputPath=result.get("outputPath"),
                outputFiles=result.get("files", []),
                watermarkWarning=result.get("watermarkWarning"),
                completedAt=utc_now_iso(),
                error=None,
            )
            self.ws.broadcast_threadsafe({"type": "job.completed", "jobId": job_id, "job": updated})
            if updated and result.get("outputPath"):
                notify_windows(
                    "SaveKit · İndirme tamamlandı",
                    str(updated.get("title") or Path(result["outputPath"]).name),
                    file_path=Path(result["outputPath"]),
                )
            logger.info("Job %s completed via %s -> %s", job_id, result.get("engine"), result.get("outputPath"))
        except DownloadCancelledError as exc:
            updated = self.db.update_job(job_id, status="cancelled", stage="cancelled", error=str(exc))
            self.ws.broadcast_threadsafe({"type": "job.cancelled", "jobId": job_id, "job": updated})
        except AuthRequiredError as exc:
            updated = self.db.update_job(
                job_id,
                status="failed",
                stage="auth_required",
                error=f"AUTH_REQUIRED:{exc.domain}:{exc.reason}:{exc}",
            )
            self.ws.broadcast_threadsafe(
                {
                    "type": "job.failed",
                    "jobId": job_id,
                    "requiresAuth": True,
                    "domain": exc.domain,
                    "authReason": exc.reason,
                    "error": str(exc),
                    "job": updated,
                }
            )
        except (ConnectionError, TimeoutError) as exc:
            msg = f"Ağ bağlantısı kesildi veya zaman aşımına uğradı ({exc}). Bağlantı dönünce Tekrar İndir ile devam edebilirsin."
            logger.warning("Job %s network error: %s", job_id, exc)
            updated = self.db.update_job(job_id, status="failed", stage="network_error", error=msg)
            self.ws.broadcast_threadsafe(
                {"type": "job.failed", "jobId": job_id, "error": msg, "job": updated}
            )
        except OSError as exc:
            if exc.errno == errno.ENOSPC:
                msg = "Disk dolu: indirme yazma sırasında durduruldu."
                stage = "disk_full"
            else:
                msg = str(exc)
                stage = "failed"
            logger.error("Job %s OS error: %s", job_id, msg)
            updated = self.db.update_job(job_id, status="failed", stage=stage, error=msg)
            self.ws.broadcast_threadsafe(
                {"type": "job.failed", "jobId": job_id, "error": msg, "job": updated}
            )
        except Exception as exc:
            logger.error("Job %s failed: %s", job_id, exc)
            updated = self.db.update_job(job_id, status="failed", stage="failed", error=str(exc))
            self.ws.broadcast_threadsafe(
                {"type": "job.failed", "jobId": job_id, "error": str(exc), "job": updated}
            )
        finally:
            with self._lock:
                self._cancel_events.pop(job_id, None)
                self._pause_events.pop(job_id, None)

    def _execute_with_retry(
        self,
        fn: Callable[[Path | None], dict[str, Any]],
        cookiefile: Path | None,
        job_id: str,
    ) -> dict[str, Any]:
        try:
            return fn(cookiefile)
        except ExtractorOutdatedError as exc:
            if self.auto_updater:
                logger.warning("Job %s hit extractor error (%s); triggering engine update + 1 retry", job_id, exc)
                self.db.update_job(job_id, stage="updating_engine")
                self.ws.broadcast_threadsafe(
                    {"type": "job.progress", "jobId": job_id, "status": "downloading", "stage": "updating_engine", "progress": 0}
                )
                updated_ok = self.auto_updater()
                if updated_ok:
                    return fn(cookiefile)
            raise

    def pause(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            ev = self._pause_events.get(job_id)
            if ev:
                ev.set()
        updated = self.db.update_job(job_id, status="paused", stage="paused")
        if updated:
            self.ws.broadcast_threadsafe({"type": "job.paused", "jobId": job_id, "job": updated})
        return updated

    def resume(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            ev = self._pause_events.get(job_id)
            if ev:
                ev.clear()
        updated = self.db.update_job(job_id, status="downloading", stage="downloading")
        if updated:
            self.ws.broadcast_threadsafe({"type": "job.resumed", "jobId": job_id, "job": updated})
        return updated

    def pause_all(self) -> None:
        with self._lock:
            self._global_paused = True
            for job_id, ev in self._pause_events.items():
                ev.set()
                self.db.update_job(job_id, status="paused", stage="paused")
        self.ws.broadcast_threadsafe({"type": "queue.state", "paused": True})

    def resume_all(self) -> None:
        with self._lock:
            self._global_paused = False
            for job_id, ev in self._pause_events.items():
                ev.clear()
                self.db.update_job(job_id, status="downloading", stage="downloading")
        self.ws.broadcast_threadsafe({"type": "queue.state", "paused": False})

    def cancel(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            ev = self._cancel_events.get(job_id)
            if ev:
                ev.set()
            pev = self._pause_events.get(job_id)
            if pev:
                pev.clear()
        updated = self.db.update_job(job_id, status="cancelled", stage="cancelled")
        if updated:
            self.ws.broadcast_threadsafe({"type": "job.cancelled", "jobId": job_id, "job": updated})
        return updated

    def retry(self, job_id: str) -> dict[str, Any] | None:
        existing = self.db.get_job(job_id)
        if not existing:
            return None
        opts = DownloadOptions.model_validate(existing.get("options") or {})
        req = DownloadRequest(url=existing["url"], options=opts, title=existing.get("title"))
        return self.enqueue(req)

    def open_folder(self, job_id: str) -> Path:
        job = self.db.get_job(job_id)
        if not job:
            raise FileNotFoundError("İş bulunamadı.")
        target_str = job.get("outputPath")
        if not target_str:
            raise FileNotFoundError("Bu iş için çıktı yolu kayıtlı değil.")
        target = Path(target_str).resolve()
        settings = self.db.get_settings()
        root = Path(settings.downloadDir).expanduser().resolve()
        try:
            target.relative_to(root)
        except ValueError as exc:
            raise PermissionError("İndirme klasörü dışındaki dizin açılamaz.") from exc

        if target.is_file():
            subprocess.Popen(["explorer.exe", f"/select,{target}"])
        elif target.is_dir():
            subprocess.Popen(["explorer.exe", str(target)])
        elif target.parent.exists():
            subprocess.Popen(["explorer.exe", str(target.parent)])
        else:
            raise FileNotFoundError("İndirilen dosya artık mevcut değil.")
        return target
