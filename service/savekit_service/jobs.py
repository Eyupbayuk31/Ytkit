from __future__ import annotations

import errno
import logging
import os
import shutil
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from . import shell_open
from .config import ServiceConfig
from .db import Database, utc_now_iso
from .engines.errors import DomainCircuitBreaker, classify_error, compute_backoff_seconds
from .engines.ffmpeg_manager import FFmpegManager
from .engines.ytdlp_engine import (
    AuthRequiredError,
    DownloadCancelledError,
    YtDlpEngine,
    detect_platform,
    extract_domain,
)
from .models import DownloadOptions, DownloadRequest, web_image_url
from .naming import render_template_path, resolve_conflict
from .notifications import DownloadNotifier
from .rules import RuleEvaluationContext, evaluate_rules
from .scheduler import SchedulePolicy, parse_iso_datetime
from .security import validate_public_url
from .trash import send_to_trash
from .url_utils import extract_media_key, normalize_url
from .ws import ConnectionManager

logger = logging.getLogger("savekit.jobs")


ACTIVE_STATUSES = frozenset({"queued", "downloading", "recording", "processing", "paused", "waiting_retry", "scheduled", "needs_auth"})


def _final_size_fields(result: dict[str, Any]) -> dict[str, Any]:
    paths = [Path(p) for p in (result.get("files") or [])] or (
        [Path(result["outputPath"])] if result.get("outputPath") else []
    )
    total = 0
    for p in paths:
        try:
            if p.is_file():
                total += p.stat().st_size
        except OSError:
            continue
    return {"totalBytes": total, "downloadedBytes": total} if total else {}


class JobStateError(Exception):
    """The action does not fit the job's current status (HTTP 409)."""


@dataclass
class _QueueEntry:
    job_id: str
    url: str
    domain: str
    options: DownloadOptions
    items: list[int] | None
    cookies_ref: str | None
    priority: int
    queue_order: int
    cancel_ev: threading.Event = field(default_factory=threading.Event)
    pause_ev: threading.Event = field(default_factory=threading.Event)
    restart_ev: threading.Event = field(default_factory=threading.Event)
    stop_recording_ev: threading.Event = field(default_factory=threading.Event)
    attempts: int = 0
    retry_at_epoch: float | None = None
    scheduled_at_epoch: float | None = None
    requires_cookies: bool = False


class JobManager:
    """Priority-aware, per-domain concurrent download queue with smart retries and scheduling (F14)."""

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
        notifier: DownloadNotifier | None = None,
        clock: Callable[[], float] = time.time,
        is_updating: Callable[[], bool] | None = None,
        on_job_completed: Callable[[dict[str, Any]], Any] | None = None,
        on_job_failed: Callable[[dict[str, Any]], Any] | None = None,
    ) -> None:
        self.notifier = notifier
        self.config = config
        self.db = db
        self.ws = ws
        self.ffmpeg = ffmpeg
        self.engine_runner = engine_runner
        self.cookie_resolver = cookie_resolver
        self.auto_updater = auto_updater
        self._clock = clock
        self._is_updating = is_updating or (lambda: False)
        self._held_for_update: set[str] = set()
        self._on_job_completed = on_job_completed
        self._on_job_failed = on_job_failed

        settings = db.get_settings()
        self._max_concurrent = max(1, min(8, int(settings.maxConcurrent)))
        self._executor = ThreadPoolExecutor(
            max_workers=8,
            thread_name_prefix="savekit-job",
        )
        self._lock = threading.RLock()
        self._pending: dict[str, _QueueEntry] = {}
        self._running: dict[str, _QueueEntry] = {}
        self._cancel_events: dict[str, threading.Event] = {}
        self._pause_events: dict[str, threading.Event] = {}
        self._started: set[str] = set()
        self._timers: list[threading.Timer] = []
        self._shutdown = False
        self._accepting_jobs = True

        self._global_paused = False
        self._schedule_paused = False
        self._schedule_limit_bps: int | None = settings.rateLimitBps
        self.circuit_breaker = DomainCircuitBreaker(
            threshold=settings.retry.rateLimitThreshold,
            cooldown_sec=float(settings.retry.rateLimitCooldownSec),
            clock=clock,
        )

        self._recover_interrupted_jobs(settings.resumeInterruptedOnStart)

    def _recover_interrupted_jobs(self, resume_enabled: bool) -> None:
        if not resume_enabled:
            interrupted = self.db.fail_interrupted_jobs(
                "SaveKit kapandığında yarım kaldı. Tekrar indir ile yeniden başlatabilirsin."
            )
            if interrupted:
                logger.info("Marked %d interrupted job(s) from a previous run as failed", interrupted)
            return

        rows = self.db.list_interrupted_jobs()
        if not rows:
            return
        resumed_count = 0
        needs_auth_count = 0
        now_epoch = self._clock()
        with self._lock:
            for job in rows:
                job_id = job["id"]
                if job.get("requiresCookies"):
                    msg = "Geçici çerezlerin süresi doldu. Eklenti bağlandığında yeniden oturum izni verilebilir."
                    updated = self.db.update_job(
                        job_id,
                        status="needs_auth",
                        stage="needs_auth",
                        error=msg,
                        speedBps=None,
                        etaSeconds=None,
                    )
                    if updated:
                        self.ws.broadcast_threadsafe(
                            {"type": "job.needs_auth", "jobId": job_id, "domain": extract_domain(job["url"]), "job": updated}
                        )
                    needs_auth_count += 1
                    continue

                opts = DownloadOptions.model_validate(job.get("options") or {})
                sched_epoch: float | None = None
                if job["status"] == "scheduled" and job.get("scheduledAt"):
                    try:
                        sched_epoch = parse_iso_datetime(job["scheduledAt"]).timestamp()
                    except ValueError:
                        sched_epoch = None
                entry = _QueueEntry(
                    job_id=job_id,
                    url=job["url"],
                    domain=extract_domain(job["url"]),
                    options=opts,
                    items=None,
                    cookies_ref=None,
                    priority=int(job.get("priority") or 0),
                    queue_order=int(job.get("queueOrder") or 0),
                    attempts=int(job.get("attempts") or 0),
                    scheduled_at_epoch=sched_epoch if (sched_epoch and sched_epoch > now_epoch) else None,
                    requires_cookies=False,
                )
                if job["status"] == "paused":
                    entry.pause_ev.set()
                elif entry.scheduled_at_epoch is None:
                    self.db.update_job(
                        job_id,
                        status="queued",
                        stage="queued",
                        speedBps=None,
                        etaSeconds=None,
                        retryAt=None,
                    )
                self._pending[job_id] = entry
                self._cancel_events[job_id] = entry.cancel_ev
                self._pause_events[job_id] = entry.pause_ev
                resumed_count += 1

        if resumed_count or needs_auth_count:
            logger.info(
                "Startup recovery: queued=%d, needs_auth=%d",
                resumed_count,
                needs_auth_count,
            )
            self._dispatch()

    @property
    def is_paused(self) -> bool:
        with self._lock:
            return self._global_paused

    @property
    def running_count(self) -> int:
        """Jobs that hold a worker right now (any kind)."""
        with self._lock:
            return len(self._running)

    def active_summary(self) -> tuple[int, float]:
        """Return (active_downloading_count, total_speed_bps) for tray tooltip."""
        active = self.db.list_jobs(status="active", limit=100)
        downloading = [j for j in active if j.get("status") in ("downloading", "processing")]
        speed = sum(float(j.get("speedBps") or 0.0) for j in downloading)
        return len(downloading), speed

    def begin_graceful_shutdown(self) -> int:
        """Stop accepting new jobs, mark running/queued jobs paused (preserving .part files), and cancel workers."""
        paused_count = 0
        with self._lock:
            self._accepting_jobs = False
            self._shutdown = True
            for t in self._timers:
                t.cancel()
            self._timers.clear()
            for job_id, entry in list(self._running.items()):
                self.db.update_job(
                    job_id,
                    status="paused",
                    stage="shutdown_paused",
                    speedBps=None,
                    etaSeconds=None,
                )
                entry.pause_ev.set()
                entry.cancel_ev.set()
                paused_count += 1
            for job_id, entry in list(self._pending.items()):
                entry.pause_ev.set()
                job = self.db.get_job(job_id)
                if job and job.get("status") in ("queued", "waiting_retry"):
                    self.db.update_job(job_id, status="paused", stage="shutdown_paused")
                    paused_count += 1
        return paused_count

    def shutdown(self) -> None:
        with self._lock:
            self._shutdown = True
            for t in self._timers:
                t.cancel()
            self._timers.clear()
            for ev in self._cancel_events.values():
                ev.set()
        self._executor.shutdown(wait=False, cancel_futures=True)

    def _effective_max_workers(self) -> int:
        # Counter-based concurrency (F30.4); still respects direct test override of _executor._max_workers
        exec_limit = int(getattr(self._executor, "_max_workers", 8))
        return max(1, min(self._max_concurrent, exec_limit))

    def _domain_limit(self, domain: str) -> int:
        settings = self.db.get_settings()
        mapping = settings.perDomainConcurrency or {}
        d = (domain or "").lower()
        if d in mapping:
            return max(1, int(mapping[d]))
        for key, val in mapping.items():
            if key != "default" and (d == key or d.endswith(f".{key}")):
                return max(1, int(val))
        return max(1, int(mapping.get("default", 2)))

    def _running_count_for_domain(self, domain: str) -> int:
        d = (domain or "").lower()
        return sum(1 for e in self._running.values() if e.domain == d)

    def _schedule_wake(self, delay_sec: float) -> None:
        if self._shutdown:
            return
        wait = max(0.05, float(delay_sec))
        timer = threading.Timer(wait, self._dispatch)
        timer.daemon = True
        with self._lock:
            self._timers = [t for t in self._timers if t.is_alive()]
            self._timers.append(timer)
        timer.start()

    def set_max_concurrent(self, max_concurrent: int) -> None:
        val = max(1, min(8, int(max_concurrent)))
        with self._lock:
            self._max_concurrent = val
        self._dispatch()

    def apply_settings_update(self, prev_rate_limit: int | None, new_settings: Any) -> None:
        self.set_max_concurrent(new_settings.maxConcurrent)
        self.circuit_breaker.configure(
            threshold=new_settings.retry.rateLimitThreshold,
            cooldown_sec=float(new_settings.retry.rateLimitCooldownSec),
        )
        if prev_rate_limit != new_settings.rateLimitBps:
            self._schedule_limit_bps = new_settings.rateLimitBps
            self._restart_running_for_rate_limit(only_without_override=True)

    def apply_schedule_policy(self, policy: SchedulePolicy) -> None:
        rate_changed = False
        with self._lock:
            prev_paused = self._schedule_paused
            self._schedule_paused = policy.paused
            if policy.effective_limit_bps != self._schedule_limit_bps:
                self._schedule_limit_bps = policy.effective_limit_bps
                rate_changed = True
            if policy.paused and not prev_paused:
                for job_id, entry in self._running.items():
                    entry.pause_ev.set()
                    self.db.update_job(job_id, status="paused", stage="quiet_hours")
            elif not policy.paused and prev_paused and not self._global_paused:
                for job_id, entry in self._running.items():
                    entry.pause_ev.clear()
                    self.db.update_job(job_id, status="downloading", stage="downloading")
        if rate_changed and not policy.paused:
            self._restart_running_for_rate_limit(only_without_override=False)
        if not policy.paused:
            self._dispatch()

    def _restart_running_for_rate_limit(self, *, only_without_override: bool) -> None:
        with self._lock:
            for entry in list(self._running.values()):
                if only_without_override and entry.options.rateLimitBps is not None:
                    continue
                entry.restart_ev.set()
                entry.cancel_ev.set()

    def _effective_rate_limit(self, options: DownloadOptions) -> int | None:
        limits: list[int] = []
        if options.rateLimitBps and options.rateLimitBps > 0:
            limits.append(options.rateLimitBps)
        settings = self.db.get_settings()
        if settings.rateLimitBps and settings.rateLimitBps > 0:
            limits.append(settings.rateLimitBps)
        if self._schedule_limit_bps and self._schedule_limit_bps > 0:
            limits.append(self._schedule_limit_bps)
        return min(limits) if limits else None

    def _ordered_pending(self) -> list[_QueueEntry]:
        return sorted(
            self._pending.values(),
            key=lambda e: (-e.priority, e.queue_order, e.job_id),
        )

    def _dispatch(self) -> None:
        to_start: list[_QueueEntry] = []
        next_wake: float | None = None
        now = self._clock()
        with self._lock:
            if self._shutdown or self._global_paused or self._schedule_paused:
                return
            if self._is_updating():
                for entry in self._pending.values():
                    if not entry.pause_ev.is_set() and entry.scheduled_at_epoch is None and entry.job_id not in self._held_for_update:
                        self._held_for_update.add(entry.job_id)
                        self.db.update_job(entry.job_id, stage="waiting_update")
                next_wake = 2.0
                self._schedule_wake(next_wake)
                return
            for job_id in self._held_for_update:
                held = self._pending.get(job_id)
                if held and not held.pause_ev.is_set():
                    self.db.update_job(job_id, stage="queued")
            self._held_for_update.clear()
            max_workers = self._effective_max_workers()
            if len(self._running) >= max_workers:
                return

            for entry in self._ordered_pending():
                if len(self._running) + len(to_start) >= max_workers:
                    break
                if entry.cancel_ev.is_set():
                    self._pending.pop(entry.job_id, None)
                    self._cancel_events.pop(entry.job_id, None)
                    self._pause_events.pop(entry.job_id, None)
                    continue
                if entry.pause_ev.is_set():
                    continue
                if entry.scheduled_at_epoch is not None and entry.scheduled_at_epoch > now:
                    rem = entry.scheduled_at_epoch - now
                    next_wake = rem if next_wake is None else min(next_wake, rem)
                    continue
                if entry.retry_at_epoch is not None and entry.retry_at_epoch > now:
                    rem = entry.retry_at_epoch - now
                    next_wake = rem if next_wake is None else min(next_wake, rem)
                    continue
                cooldown_rem = self.circuit_breaker.remaining_seconds(entry.domain)
                if cooldown_rem > 0:
                    next_wake = cooldown_rem if next_wake is None else min(next_wake, cooldown_rem)
                    continue

                dom_active = self._running_count_for_domain(entry.domain) + sum(
                    1 for e in to_start if e.domain == entry.domain
                )
                if dom_active >= self._domain_limit(entry.domain):
                    continue

                # Claim slot
                self._pending.pop(entry.job_id, None)
                entry.scheduled_at_epoch = None
                entry.retry_at_epoch = None
                self._running[entry.job_id] = entry
                self._started.add(entry.job_id)
                to_start.append(entry)

        for entry in to_start:
            self._executor.submit(self._run_job, entry)

        if next_wake is not None and not self._shutdown:
            self._schedule_wake(min(next_wake, 60.0))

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
        with self._lock:
            if not self._accepting_jobs:
                raise JobStateError("SaveKit kapanıyor; yeni indirme kabul edilmiyor.")
        platform = detect_platform(request.url)
        settings = self.db.get_settings()

        # Evaluate rule engine (F19.3) before merging preset/options
        inferred_media_type = request.mediaType or (
            "audio" if request.options.mode == "audio" else (
                "image" if request.options.mode == "image" else "video"
            )
        )
        rule_ctx = RuleEvaluationContext(
            platform=platform,
            media_type=inferred_media_type,
            uploader=request.uploader,
            duration=request.duration,
            title=request.title,
            source=request.source,
        )
        matched_rule = evaluate_rules(settings.rules, rule_ctx)

        effective_request = request
        applied_rule_name: str | None = None
        merged_tags = list(request.tags)
        if matched_rule is not None:
            applied_rule_name = matched_rule.rule_name
            req_data = request.model_dump()
            if matched_rule.preset and not request.preset:
                req_data["preset"] = matched_rule.preset
            opts_data = dict(req_data["options"])
            if matched_rule.folder and not opts_data.get("targetFolder"):
                opts_data["targetFolder"] = matched_rule.folder
            if matched_rule.template and not opts_data.get("filenameTemplate"):
                opts_data["filenameTemplate"] = matched_rule.template
            if matched_rule.post_process:
                existing_pp = list(opts_data.get("postProcess") or [])
                for rec in matched_rule.post_process:
                    if rec not in existing_pp:
                        existing_pp.append(rec)
                opts_data["postProcess"] = existing_pp
            req_data["options"] = opts_data
            for tag in matched_rule.tags:
                if tag not in merged_tags:
                    merged_tags.append(tag)
            req_data["tags"] = merged_tags
            effective_request = DownloadRequest.model_validate(req_data)

        options = self._merge_preset(platform, effective_request)
        job_id = f"job_{uuid.uuid4().hex[:12]}"

        now_epoch = self._clock()
        sched_epoch: float | None = None
        sched_iso: str | None = None
        initial_status = "queued"
        initial_stage = "queued"
        if effective_request.scheduledAt:
            dt = parse_iso_datetime(effective_request.scheduledAt)
            sched_iso = dt.isoformat()
            if dt.timestamp() > now_epoch:
                sched_epoch = dt.timestamp()
                initial_status = "scheduled"
                initial_stage = "scheduled"

        job = self.db.create_job(
            job_id=job_id,
            url=effective_request.url,
            platform=platform,
            title=effective_request.title or effective_request.url,
            options=options.model_dump(),
            priority=effective_request.priority,
            scheduled_at=sched_iso,
            source=effective_request.source,
            subscription_id=effective_request.subscriptionId,
            parent_id=effective_request.parentId,
            duration=effective_request.duration,
            thumbnail_url=effective_request.thumbnailUrl,
            uploader=effective_request.uploader,
            tags=merged_tags,
            status=initial_status,
            stage=initial_stage,
            requires_cookies=bool(effective_request.cookiesRef),
            applied_rule=applied_rule_name,
        )
        entry = _QueueEntry(
            job_id=job_id,
            url=effective_request.url,
            domain=extract_domain(effective_request.url),
            options=options,
            items=effective_request.items,
            cookies_ref=effective_request.cookiesRef,
            priority=int(job.get("priority") or 0),
            queue_order=int(job.get("queueOrder") or 0),
            scheduled_at_epoch=sched_epoch,
            requires_cookies=bool(effective_request.cookiesRef),
        )
        if self._global_paused and initial_status == "queued":
            entry.pause_ev.set()
            job = self.db.update_job(job_id, status="paused", stage="paused") or job

        with self._lock:
            self._pending[job_id] = entry
            self._cancel_events[job_id] = entry.cancel_ev
            self._pause_events[job_id] = entry.pause_ev

        self.ws.broadcast_threadsafe({"type": "job.created", "job": job})
        self._dispatch()
        return job

    def _run_job(self, entry: _QueueEntry) -> None:
        job_id = entry.job_id
        cancel_ev = entry.cancel_ev
        pause_ev = entry.pause_ev
        last_emit = 0.0
        last_speed_sample = 0.0

        def progress_cb(data: dict[str, Any]) -> None:
            nonlocal last_emit, last_speed_sample
            now = time.monotonic()
            stage = data.get("stage", "downloading")
            progress = float(data.get("progress", 0.0))
            if stage == "downloading" and (now - last_emit) < 0.25 and progress < 99.0:
                return
            last_emit = now

            status_val = "paused" if pause_ev.is_set() else (
                "recording" if entry.options.mode == "live" else (
                    "processing" if stage == "processing" else "downloading"
                )
            )
            update_fields: dict[str, Any] = {
                "status": status_val,
                "stage": stage,
                "progress": progress,
            }
            for k in ("downloadedBytes", "totalBytes", "speedBps", "etaSeconds", "title", "uploader", "engine"):
                if data.get(k) is not None:
                    update_fields[k] = data[k]
            cover = web_image_url(data.get("thumbnail"))
            if cover:
                update_fields["thumbnailUrl"] = cover

            if data.get("speedBps") and (now - last_speed_sample) >= 5.0:
                last_speed_sample = now
                try:
                    self.db.record_speed_sample(job_id, float(data["speedBps"]))
                except Exception:
                    pass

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
                        # "video" | "audio" while the two halves of one file download separately.
                        "stream": data.get("stream"),
                        "thumbnailUrl": updated["thumbnailUrl"],
                        "uploader": updated["uploader"],
                    }
                )

        settings = self.db.get_settings()
        download_root = Path(settings.downloadDir).expanduser().resolve()
        download_root.mkdir(parents=True, exist_ok=True)

        requeued = False
        try:
            # Disk-full preflight guard (default minimum: 100 MB)
            min_free = int(os.environ.get("SAVEKIT_MIN_FREE_BYTES", str(100 * 1024 * 1024)))
            free_bytes = shutil.disk_usage(download_root).free
            if free_bytes < min_free:
                raise OSError(errno.ENOSPC, "Disk alanı yetersiz (indirme başlatılamadı).")

            self.db.update_job(
                job_id,
                status="paused" if pause_ev.is_set() else ("recording" if entry.options.mode == "live" else "downloading"),
                stage="paused" if pause_ev.is_set() else ("recording" if entry.options.mode == "live" else "starting"),
                retryAt=None,
                errorCategory=None,
                # A retry countdown is kept in etaSeconds; left there it would read as download time left.
                etaSeconds=None,
                speedBps=None,
            )

            cookie_ctx = self.cookie_resolver(entry.cookies_ref) if (self.cookie_resolver and entry.cookies_ref) else None
            effective_rate = self._effective_rate_limit(entry.options)

            def _execute(cookiefile: Path | None) -> dict[str, Any]:
                if self.engine_runner is not None:
                    return self.engine_runner(
                        url=entry.url,
                        options=entry.options,
                        download_root=download_root,
                        filename_template=settings.filenameTemplate,
                        progress_cb=progress_cb,
                        cancel_event=cancel_ev,
                        pause_event=pause_ev,
                        cookiefile=cookiefile,
                        archive_path=self.config.archive_path if settings.useArchive else None,
                        items=entry.items,
                        rate_limit_bps=effective_rate,
                        profile_delay_sec=settings.profileRateLimitDelaySec,
                    )
                ytdlp = YtDlpEngine(ffmpeg_location=self.ffmpeg.location_for_ytdlp())
                return ytdlp.download(
                    entry.url,
                    options=entry.options,
                    download_root=download_root,
                    filename_template=settings.filenameTemplate,
                    progress_cb=progress_cb,
                    cancel_event=cancel_ev,
                    pause_event=pause_ev,
                    cookiefile=cookiefile,
                    archive_path=self.config.archive_path if settings.useArchive else None,
                    items=entry.items,
                    rate_limit_bps=effective_rate,
                    profile_delay_sec=settings.profileRateLimitDelaySec,
                )

            if cookie_ctx is not None:
                with cookie_ctx as cookiefile:
                    result = self._execute_with_extractor_update(_execute, cookiefile, job_id)
            else:
                result = self._execute_with_extractor_update(_execute, None, job_id)

            # Live rate-limit restart can fire just as runner finishes if runner ignored cancel_ev
            if entry.restart_ev.is_set() and not self._shutdown:
                requeued = self._requeue_for_restart(entry)
                return

            if self.circuit_breaker.record_success(entry.domain):
                self.ws.broadcast_threadsafe({"type": "domain.cooldown", "domain": entry.domain, "active": False})

            updated = self.db.update_job(
                job_id,
                status="completed",
                stage="completed",
                progress=100.0,
                engine=result.get("engine"),
                engineAttempts=result.get("engineAttempts", []),
                title=result.get("title"),
                uploader=result.get("uploader"),
                mediaId=result.get("id"),
                outputPath=result.get("outputPath"),
                outputFiles=result.get("files", []),
                watermarkWarning=result.get("watermarkWarning"),
                completedAt=utc_now_iso(),
                error=None,
                errorCategory=None,
                retryAt=None,
                # Engines that report neither keep what the job was created with.
                **({"duration": result["duration"]} if result.get("duration") else {}),
                **({"thumbnailUrl": cover} if (cover := web_image_url(result.get("thumbnail"))) else {}),
                **_final_size_fields(result),
            )
            # Record in download_archive for cross-engine duplicate detection (F15.4)
            media_id = result.get("id")
            if not media_id:
                key = extract_media_key(entry.url)
                if key:
                    media_id = key[1]
            if media_id and updated:
                self.db.record_archive(
                    updated["platform"], str(media_id), entry.url, str(result.get("outputPath") or "")
                )
            self.ws.broadcast_threadsafe({"type": "job.completed", "jobId": job_id, "job": updated})
            if updated and updated.get("parentId"):
                self._sync_parent_job(updated["parentId"])
            if updated and result.get("outputPath") and self.notifier:
                self.notifier.completed(updated)
            if updated and self._on_job_completed:
                try:
                    self._on_job_completed(updated)
                except Exception as cb_exc:
                    logger.debug("on_job_completed hook failed: %s", cb_exc)
            logger.info("Job %s completed via %s -> %s", job_id, result.get("engine"), result.get("outputPath"))

        except DownloadCancelledError as exc:
            if entry.restart_ev.is_set() and not self._shutdown:
                requeued = self._requeue_for_restart(entry)
                return
            if entry.stop_recording_ev.is_set() and entry.options.mode == "live":
                # F20: Graceful live recording stop — finalize any recorded file on disk
                candidates = sorted(
                    [p for p in download_root.rglob("*") if p.is_file() and p.suffix.lower() in (".mp4", ".mkv", ".ts", ".webm")],
                    key=lambda p: p.stat().st_mtime,
                    reverse=True,
                )
                out_files = [str(candidates[0])] if candidates else []
                updated = self.db.update_job(
                    job_id,
                    status="completed",
                    stage="completed",
                    progress=100.0,
                    outputPath=out_files[0] if out_files else str(download_root),
                    outputFiles=out_files,
                    completedAt=utc_now_iso(),
                    error=None,
                )
                self.ws.broadcast_threadsafe({"type": "job.completed", "jobId": job_id, "job": updated})
                if updated and self._on_job_completed:
                    try:
                        self._on_job_completed(updated)
                    except Exception:
                        pass
                return
            if self._shutdown:
                # Graceful shutdown already marked this job as paused so it resumes on next start.
                return
            updated = self.db.update_job(
                job_id, status="cancelled", stage="cancelled", error=str(exc), errorCategory="cancelled"
            )
            self.ws.broadcast_threadsafe({"type": "job.cancelled", "jobId": job_id, "job": updated})

        except Exception as exc:
            if entry.restart_ev.is_set() and not self._shutdown:
                requeued = self._requeue_for_restart(entry)
                return

            category, clean_msg = classify_error(exc, entry.url)
            if category == "rate_limited":
                cd_ev = self.circuit_breaker.record_rate_limit(entry.domain)
                if cd_ev:
                    self.ws.broadcast_threadsafe({"type": "domain.cooldown", **cd_ev})

            retry_cfg = self.db.get_settings().retry
            allow_retry = bool(retry_cfg.categories.get(category, False))
            if allow_retry and entry.attempts < retry_cfg.maxAttempts and not self._shutdown:
                entry.attempts += 1
                delay = compute_backoff_seconds(
                    entry.attempts,
                    base_sec=retry_cfg.backoffBaseSec,
                    max_sec=retry_cfg.backoffMaxSec,
                )
                if category == "rate_limited":
                    cd_rem = self.circuit_breaker.remaining_seconds(entry.domain)
                    if cd_rem > delay:
                        delay = cd_rem
                retry_at_epoch = self._clock() + delay
                retry_at_iso = datetime.fromtimestamp(retry_at_epoch, tz=timezone.utc).isoformat()
                entry.retry_at_epoch = retry_at_epoch
                entry.cancel_ev.clear()

                updated = self.db.update_job(
                    job_id,
                    status="waiting_retry",
                    stage="retry_in",
                    attempts=entry.attempts,
                    retryAt=retry_at_iso,
                    errorCategory=category,
                    error=clean_msg,
                    speedBps=None,
                    etaSeconds=int(round(delay)),
                )
                with self._lock:
                    self._running.pop(job_id, None)
                    self._started.discard(job_id)
                    self._pending[job_id] = entry
                    requeued = True
                self.ws.broadcast_threadsafe(
                    {
                        "type": "job.progress",
                        "jobId": job_id,
                        "status": "waiting_retry",
                        "stage": "retry_in",
                        "attempts": entry.attempts,
                        "retryAt": retry_at_iso,
                        "errorCategory": category,
                        "etaSeconds": int(round(delay)),
                        "job": updated,
                    }
                )
                logger.warning(
                    "Job %s scheduled retry %d/%d in %.1fs (%s: %s)",
                    job_id,
                    entry.attempts,
                    retry_cfg.maxAttempts,
                    delay,
                    category,
                    clean_msg,
                )
                self._schedule_wake(delay)
                return

            # Terminal failure handling
            if isinstance(exc, AuthRequiredError):
                updated = self.db.update_job(
                    job_id,
                    status="failed",
                    stage="auth_required",
                    errorCategory="auth",
                    error=f"AUTH_REQUIRED:{exc.domain}:{exc.reason}:{exc}",
                )
                self.ws.broadcast_threadsafe(
                    {
                        "type": "job.failed",
                        "jobId": job_id,
                        "requiresAuth": True,
                        "domain": exc.domain,
                        "authReason": exc.reason,
                        "errorCategory": "auth",
                        "error": str(exc),
                        "job": updated,
                    }
                )
            elif category == "disk_full":
                msg = "Disk dolu: yeterli boş alan yok. Yer açtıktan sonra Tekrar İndir kullanabilirsin."
                updated = self.db.update_job(
                    job_id, status="failed", stage="disk_full", errorCategory="disk_full", error=msg
                )
                self.ws.broadcast_threadsafe(
                    {"type": "job.failed", "jobId": job_id, "error": msg, "errorCategory": "disk_full", "job": updated}
                )
            elif category == "network":
                msg = f"Ağ bağlantısı kesildi veya zaman aşımına uğradı ({exc}). Bağlantı dönünce Tekrar İndir ile devam edebilirsin."
                updated = self.db.update_job(
                    job_id, status="failed", stage="network_error", errorCategory="network", error=msg
                )
                self.ws.broadcast_threadsafe(
                    {"type": "job.failed", "jobId": job_id, "error": msg, "errorCategory": "network", "job": updated}
                )
            else:
                logger.error("Job %s failed (%s): %s", job_id, category, exc)
                updated = self.db.update_job(
                    job_id, status="failed", stage=category if category != "unknown" else "failed",
                    errorCategory=category, error=clean_msg
                )
                self.ws.broadcast_threadsafe(
                    {"type": "job.failed", "jobId": job_id, "error": clean_msg, "errorCategory": category, "job": updated}
                )
        finally:
            if not requeued:
                with self._lock:
                    self._running.pop(job_id, None)
                    self._pending.pop(job_id, None)
                    self._cancel_events.pop(job_id, None)
                    self._pause_events.pop(job_id, None)
                    self._started.discard(job_id)
                final_check = self.db.get_job(job_id)
                if final_check and final_check.get("status") == "failed":
                    if self.notifier:
                        self.notifier.failed(final_check)
                    if self._on_job_failed:
                        try:
                            self._on_job_failed(final_check)
                        except Exception as cb_exc:
                            logger.debug("on_job_failed hook failed: %s", cb_exc)
                if final_check and final_check.get("parentId") and final_check.get("status") in ("failed", "cancelled"):
                    self._sync_parent_job(final_check["parentId"])
            self._dispatch()

    def _requeue_for_restart(self, entry: _QueueEntry) -> bool:
        with self._lock:
            entry.restart_ev.clear()
            entry.cancel_ev.clear()
            self._running.pop(entry.job_id, None)
            self._started.discard(entry.job_id)
            self._pending[entry.job_id] = entry
        self.db.update_job(entry.job_id, status="queued", stage="rate_limit_restarting")
        return True

    def _execute_with_extractor_update(
        self,
        fn: Callable[[Path | None], dict[str, Any]],
        cookiefile: Path | None,
        job_id: str,
    ) -> dict[str, Any]:
        try:
            return fn(cookiefile)
        except Exception as exc:
            category, _ = classify_error(exc)
            if category == "extractor_outdated" and self.auto_updater:
                logger.warning("Job %s hit extractor error (%s); triggering engine update + 1 retry", job_id, exc)
                self.db.update_job(job_id, stage="updating_engine")
                self.ws.broadcast_threadsafe(
                    {"type": "job.progress", "jobId": job_id, "status": "downloading", "stage": "updating_engine", "progress": 0}
                )
                if self.auto_updater():
                    return fn(cookiefile)
            raise

    def _live_status(self, job_id: str) -> str:
        return "downloading" if job_id in self._started else "queued"

    # ── Queue ordering & priority (F14.1) ──────────────────────────────────

    def set_priority(self, job_id: str, priority: int) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        if not job:
            return None
        clamped = max(-10, min(10, int(priority)))
        with self._lock:
            entry = self._pending.get(job_id) or self._running.get(job_id)
            if entry:
                entry.priority = clamped
        updated = self.db.update_job(job_id, priority=clamped)
        self._broadcast_order()
        self._dispatch()
        return updated

    def move(self, job_id: str, position: str | int) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        if not job:
            return None
        with self._lock:
            entry = self._pending.get(job_id)
            if not entry:
                raise JobStateError("Yalnızca kuyrukta bekleyen işler sıralanabilir.")
            ordered = [e for e in self._ordered_pending() if e.job_id != job_id]
            if position == "top":
                top_prio = max((e.priority for e in ordered), default=entry.priority)
                min_order = min((e.queue_order for e in ordered), default=0)
                entry.priority = max(entry.priority, top_prio)
                entry.queue_order = min_order - 1
            elif position == "bottom":
                bot_prio = min((e.priority for e in ordered), default=entry.priority)
                max_order = max((e.queue_order for e in ordered), default=0)
                entry.priority = min(entry.priority, bot_prio)
                entry.queue_order = max_order + 1
            elif isinstance(position, int):
                idx = max(0, min(len(ordered), position))
                ordered.insert(idx, entry)
                self._apply_sequence_locked(ordered)
                updated = self.db.get_job(job_id)
                self._broadcast_order()
                return updated
            else:
                raise ValueError("Geçersiz konum.")
            self.db.update_job(job_id, priority=entry.priority, queueOrder=entry.queue_order)
        self._broadcast_order()
        self._dispatch()
        return self.db.get_job(job_id)

    def reorder(self, ids: list[str]) -> list[str]:
        with self._lock:
            by_id = dict(self._pending)
            ordered: list[_QueueEntry] = []
            seen: set[str] = set()
            for jid in ids:
                if jid in by_id and jid not in seen:
                    ordered.append(by_id[jid])
                    seen.add(jid)
            for e in self._ordered_pending():
                if e.job_id not in seen:
                    ordered.append(e)
            self._apply_sequence_locked(ordered)
            result_ids = [e.job_id for e in ordered]
        self.ws.broadcast_threadsafe({"type": "queue.reordered", "ids": result_ids})
        self._dispatch()
        return result_ids

    def _apply_sequence_locked(self, ordered: list[_QueueEntry]) -> None:
        # Equalize priority on explicit manual reorder so sequence strictly follows queue_order
        for idx, entry in enumerate(ordered, start=1):
            entry.priority = 0
            entry.queue_order = idx
            self.db.update_job(entry.job_id, priority=0, queueOrder=idx)

    def _broadcast_order(self) -> None:
        with self._lock:
            ids = [e.job_id for e in self._ordered_pending()]
        self.ws.broadcast_threadsafe({"type": "queue.reordered", "ids": ids})

    # ── Scheduling & live rate limit (F14.4, F14.5) ────────────────────────

    def schedule_job(self, job_id: str, at_iso: str) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        if not job:
            return None
        if job["status"] not in ("queued", "paused", "scheduled", "waiting_retry"):
            raise JobStateError("Yalnızca bekleyen veya zamanlanmış işler yeniden zamanlanabilir.")
        dt = parse_iso_datetime(at_iso)
        with self._lock:
            entry = self._pending.get(job_id)
            if not entry:
                raise JobStateError("Bu iş kuyrukta beklemiyor.")
            entry.scheduled_at_epoch = dt.timestamp()
            entry.pause_ev.clear()
        updated = self.db.update_job(job_id, status="scheduled", stage="scheduled", scheduledAt=dt.isoformat())
        if updated:
            self.ws.broadcast_threadsafe({"type": "job.progress", "jobId": job_id, "status": "scheduled", "stage": "scheduled", "job": updated})
        self._dispatch()
        return updated

    def start_now(self, job_id: str) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        if not job:
            return None
        if job["status"] not in ("scheduled", "waiting_retry", "paused", "queued"):
            raise JobStateError("Bu iş hemen başlatılacak durumda değil.")
        with self._lock:
            entry = self._pending.get(job_id)
            if not entry:
                raise JobStateError("Bu iş kuyrukta beklemiyor.")
            entry.scheduled_at_epoch = None
            entry.retry_at_epoch = None
            entry.pause_ev.clear()
            top_prio = max((e.priority for e in self._pending.values()), default=0)
            min_order = min((e.queue_order for e in self._pending.values()), default=0)
            entry.priority = max(entry.priority, top_prio)
            entry.queue_order = min_order - 1
        updated = self.db.update_job(
            job_id,
            status="queued",
            stage="queued",
            scheduledAt=None,
            retryAt=None,
            priority=entry.priority,
            queueOrder=entry.queue_order,
        )
        self._dispatch()
        return updated

    def release_due_scheduled_jobs(self, now: datetime) -> int:
        now_epoch = now.timestamp()
        released = 0
        with self._lock:
            for entry in list(self._pending.values()):
                if entry.scheduled_at_epoch is not None and entry.scheduled_at_epoch <= now_epoch:
                    entry.scheduled_at_epoch = None
                    self.db.update_job(entry.job_id, status="queued", stage="queued", scheduledAt=None)
                    released += 1
        if released:
            self._dispatch()
        return released

    def release_due_retry_jobs(self, now: datetime) -> int:
        now_epoch = now.timestamp()
        released = 0
        with self._lock:
            for entry in list(self._pending.values()):
                if entry.retry_at_epoch is not None and entry.retry_at_epoch <= now_epoch:
                    entry.retry_at_epoch = None
                    self.db.update_job(entry.job_id, status="queued", stage="queued", retryAt=None)
                    released += 1
        if released:
            self._dispatch()
        return released

    def set_job_rate_limit(self, job_id: str, bps: int | None) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        if not job:
            return None
        clean_bps = int(bps) if (bps is not None and int(bps) > 0) else None
        opts_dict = dict(job.get("options") or {})
        opts_dict["rateLimitBps"] = clean_bps
        updated = self.db.update_job(job_id, options=opts_dict)
        with self._lock:
            entry = self._pending.get(job_id) or self._running.get(job_id)
            if entry:
                entry.options = DownloadOptions.model_validate(opts_dict)
                if job_id in self._running:
                    entry.restart_ev.set()
                    entry.cancel_ev.set()
        return updated

    def stop_recording(self, job_id: str) -> dict[str, Any] | None:
        """Gracefully finalize an active live stream recording (F20)."""
        job = self.db.get_job(job_id)
        if not job:
            return None
        if job["status"] != "recording":
            raise JobStateError("Yalnızca aktif canlı kayıt durdurulup sonlandırılabilir.")
        with self._lock:
            entry = self._running.get(job_id)
            if entry:
                entry.stop_recording_ev.set()
                entry.cancel_ev.set()
        updated = self.db.update_job(job_id, stage="finalizing_recording")
        self.ws.broadcast_threadsafe(
            {"type": "job.progress", "jobId": job_id, "status": "recording", "stage": "finalizing_recording", "job": updated}
        )
        return updated

    # ── Core job controls (pause/resume/cancel/retry/delete/bulk) ──────────

    def pause(self, job_id: str) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        if not job:
            return None
        if job["status"] not in ACTIVE_STATUSES or job["status"] == "paused":
            raise JobStateError("Yalnızca bekleyen veya indirilen bir iş duraklatılabilir.")
        with self._lock:
            ev = self._pause_events.get(job_id)
            if not ev:
                raise JobStateError("Bu iş artık çalışmıyor.")
            ev.set()
        updated = self.db.update_job(job_id, status="paused", stage="paused")
        if updated:
            self.ws.broadcast_threadsafe({"type": "job.paused", "jobId": job_id, "job": updated})
        return updated

    def resume(self, job_id: str) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        if not job:
            return None
        if job["status"] != "paused":
            raise JobStateError("Yalnızca duraklatılmış bir iş devam ettirilebilir.")
        with self._lock:
            ev = self._pause_events.get(job_id)
            if not ev:
                raise JobStateError("Bu iş artık çalışmıyor; Tekrar indir'i kullan.")
            ev.clear()
            status_ = self._live_status(job_id)
        updated = self.db.update_job(job_id, status=status_, stage=status_)
        if updated:
            self.ws.broadcast_threadsafe({"type": "job.resumed", "jobId": job_id, "job": updated})
        self._dispatch()
        return updated

    def pause_all(self) -> None:
        with self._lock:
            self._global_paused = True
            for job_id, ev in self._pause_events.items():
                ev.set()
                self.db.update_job(job_id, status="paused", stage="paused")
        self.ws.broadcast_threadsafe({"type": "queue.state", "paused": True})
        self.ws.broadcast_threadsafe({"type": "queue.paused", "paused": True})

    def resume_all(self) -> None:
        with self._lock:
            self._global_paused = False
            for job_id, ev in self._pause_events.items():
                ev.clear()
                status_ = self._live_status(job_id)
                self.db.update_job(job_id, status=status_, stage=status_)
        self.ws.broadcast_threadsafe({"type": "queue.state", "paused": False})
        self.ws.broadcast_threadsafe({"type": "queue.paused", "paused": False})
        self._dispatch()

    def cancel(self, job_id: str) -> dict[str, Any] | None:
        job = self.db.get_job(job_id)
        if not job:
            return None
        if job["status"] not in ACTIVE_STATUSES:
            raise JobStateError("Bu iş zaten bitmiş; iptal edilecek bir şey yok.")
        with self._lock:
            ev = self._cancel_events.get(job_id)
            if ev:
                ev.set()
            pev = self._pause_events.get(job_id)
            if pev:
                pev.clear()
            # If still waiting in pending queue, drop immediately
            if job_id in self._pending:
                self._pending.pop(job_id, None)
                self._cancel_events.pop(job_id, None)
                self._pause_events.pop(job_id, None)
        updated = self.db.update_job(job_id, status="cancelled", stage="cancelled", errorCategory="cancelled")
        if updated:
            self.ws.broadcast_threadsafe({"type": "job.cancelled", "jobId": job_id, "job": updated})
        self._dispatch()
        return updated

    def delete(self, job_id: str, *, delete_files: bool = False) -> bool:
        """Delete the record; active jobs are cancelled first. If delete_files=True, move files to Recycle Bin."""
        job = self.db.get_job(job_id)
        if not job:
            return False
        if job["status"] in ACTIVE_STATUSES:
            self.cancel(job_id)
        if delete_files:
            root = Path(self.db.get_settings().downloadDir).expanduser().resolve()
            candidates: list[Path] = []
            if job.get("outputPath"):
                candidates.append(Path(job["outputPath"]))
            for f in job.get("outputFiles") or []:
                p = Path(f)
                if p not in candidates:
                    candidates.append(p)
            for p in candidates:
                send_to_trash(p, root)
        return self.db.delete_job(job_id)

    def retry(self, job_id: str) -> dict[str, Any] | None:
        existing = self.db.get_job(job_id)
        if not existing:
            return None
        opts = DownloadOptions.model_validate(existing.get("options") or {})
        req = DownloadRequest(
            url=existing["url"],
            options=opts,
            title=existing.get("title"),
            uploader=existing.get("uploader"),
            duration=existing.get("duration"),
            thumbnailUrl=existing.get("thumbnailUrl"),
            priority=int(existing.get("priority") or 0),
            source=existing.get("source") or "api",
            tags=list(existing.get("tags") or []),
        )
        return self.enqueue(req)

    def bulk_action(self, ids: list[str], action: str, value: Any = None) -> dict[str, Any]:
        results: list[dict[str, Any]] = []
        succeeded = 0
        failed = 0
        for job_id in ids:
            try:
                out_job: dict[str, Any] | None = None
                if action == "pause":
                    out_job = self.pause(job_id)
                elif action == "resume":
                    out_job = self.resume(job_id)
                elif action == "cancel":
                    out_job = self.cancel(job_id)
                elif action == "retry":
                    out_job = self.retry(job_id)
                elif action == "priority":
                    if value is None:
                        raise ValueError("Öncelik değeri gerekli.")
                    out_job = self.set_priority(job_id, int(value))
                elif action == "delete":
                    ok = self.delete(job_id, delete_files=False)
                    if not ok:
                        raise KeyError("İş bulunamadı.")
                elif action == "delete_with_files":
                    ok = self.delete(job_id, delete_files=True)
                    if not ok:
                        raise KeyError("İş bulunamadı.")
                else:
                    raise ValueError(f"Desteklenmeyen toplu işlem: {action}")

                if action not in ("delete", "delete_with_files") and out_job is None:
                    raise KeyError("İş bulunamadı.")
                results.append({"id": job_id, "ok": True, "error": None, "job": out_job})
                succeeded += 1
            except Exception as exc:
                results.append({"id": job_id, "ok": False, "error": str(exc), "job": None})
                failed += 1
        return {"results": results, "succeeded": succeeded, "failed": failed}

    def clear_jobs(self, status_val: str) -> int:
        if status_val not in ("completed", "failed", "cancelled"):
            raise ValueError("Yalnızca completed, failed veya cancelled işler temizlenebilir.")
        return self.db.clear_jobs_by_status(status_val)

    def _job_paths(self, job_id: str) -> tuple[Path | None, list[Path]]:
        """The job's output path and files, all checked to be inside the download folder."""
        job = self.db.get_job(job_id)
        if not job:
            raise FileNotFoundError("İş bulunamadı.")
        root = Path(self.db.get_settings().downloadDir).expanduser().resolve()

        def inside(p: str) -> Path:
            path = Path(p).resolve()
            try:
                path.relative_to(root)
            except ValueError as exc:
                raise PermissionError("İndirme klasörü dışındaki dizin açılamaz.") from exc
            return path

        output = inside(job["outputPath"]) if job.get("outputPath") else None
        files = [inside(f) for f in job.get("outputFiles") or []]
        if output is None and not files:
            raise FileNotFoundError("Bu iş için çıktı yolu kayıtlı değil.")
        return output, files

    def open_folder(self, job_id: str) -> Path:
        output, files = self._job_paths(job_id)
        existing = [p for p in ([output] if output else []) + files if p.exists()]
        if existing:
            target = existing[0]
        else:
            parent = (output or files[0]).parent
            if not parent.exists():
                raise FileNotFoundError("İndirilen dosya artık mevcut değil.")
            target = parent
        shell_open.reveal(target)
        return target

    def open_file(self, job_id: str) -> Path:
        """Play/view the downloaded media with the default app (media files only)."""
        output, files = self._job_paths(job_id)
        candidates = ([output] if output and output.is_file() else []) + files
        if output and output.is_dir():
            candidates += sorted(p for p in output.iterdir() if p.is_file())
        media = [p for p in candidates if p.is_file() and shell_open.is_media(p)]
        if not media:
            if any(p.exists() for p in candidates):
                raise PermissionError("Yalnızca video, ses ve görsel dosyaları açılabilir.")
            raise FileNotFoundError("İndirilen dosya artık mevcut değil.")
        shell_open.open_default(media[0])
        return media[0]

    # ── F19.4: Bulk reorganize & undo ──────────────────────────────────────

    def reorganize_files(
        self,
        *,
        template: str,
        ids: list[str] | None = None,
        platform: str | None = None,
        dry_run: bool = True,
    ) -> dict[str, Any]:
        settings = self.db.get_settings()
        root = Path(settings.downloadDir).expanduser().resolve()
        if ids:
            candidates = [j for j in (self.db.get_job(jid) for jid in ids) if j is not None]
        else:
            candidates = self.db.list_jobs(status="completed", platform=platform, limit=500)

        plan: list[dict[str, Any]] = []
        applied_entries: list[dict[str, Any]] = []

        for job in candidates:
            if job.get("status") != "completed" or not job.get("outputPath"):
                continue
            old_path = Path(job["outputPath"]).resolve()
            try:
                old_path.relative_to(root)
            except ValueError:
                continue
            if not old_path.is_file():
                continue

            meta = {
                "platform": job.get("platform"),
                "uploader": job.get("uploader"),
                "title": job.get("title") or old_path.stem,
                "id": job.get("mediaId") or job.get("id"),
                "uploadDate": (job.get("completedAt") or job.get("createdAt") or "")[:10],
                "duration": job.get("duration"),
                "ext": old_path.suffix.lstrip(".") or "mp4",
            }
            target_path, warnings = render_template_path(
                template, meta, root, strip_emoji=settings.stripEmoji
            )
            if target_path == old_path:
                continue

            resolved_target, skipped = resolve_conflict(target_path, settings.onConflict)
            item = {
                "jobId": job["id"],
                "oldPath": str(old_path),
                "newPath": str(resolved_target) if resolved_target else None,
                "skipped": skipped,
                "warnings": warnings,
            }
            plan.append(item)

            if not dry_run and not skipped and resolved_target is not None:
                resolved_target.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(old_path), str(resolved_target))
                old_files = list(job.get("outputFiles") or [])
                new_files = [
                    str(resolved_target) if Path(f).resolve() == old_path else f for f in old_files
                ] or [str(resolved_target)]
                self.db.update_job(job["id"], outputPath=str(resolved_target), outputFiles=new_files)
                applied_entries.append(
                    {"jobId": job["id"], "oldPath": str(old_path), "newPath": str(resolved_target)}
                )

        op_id: str | None = None
        if not dry_run and applied_entries:
            op_id = f"reorg_{uuid.uuid4().hex[:10]}"
            self.db.save_reorganize_op(op_id, applied_entries)

        return {
            "dryRun": dry_run,
            "opId": op_id,
            "count": len(plan) if dry_run else len(applied_entries),
            "items": plan,
        }

    def undo_reorganize(self, op_id: str) -> dict[str, Any]:
        op = self.db.get_reorganize_op(op_id)
        if not op:
            raise FileNotFoundError("Yeniden düzenleme işlemi bulunamadı.")
        if op.get("undoneAt"):
            raise JobStateError("Bu yeniden düzenleme işlemi zaten geri alındı.")

        root = Path(self.db.get_settings().downloadDir).expanduser().resolve()
        restored = 0
        for entry in reversed(op["entries"]):
            cur = Path(entry["newPath"]).resolve()
            orig = Path(entry["oldPath"]).resolve()
            try:
                cur.relative_to(root)
                orig.relative_to(root)
            except ValueError:
                continue
            if cur.exists() and not orig.exists():
                orig.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(cur), str(orig))
                job = self.db.get_job(entry["jobId"])
                if job:
                    files = [
                        str(orig) if Path(f).resolve() == cur else f
                        for f in (job.get("outputFiles") or [])
                    ] or [str(orig)]
                    self.db.update_job(entry["jobId"], outputPath=str(orig), outputFiles=files)
                restored += 1

        self.db.mark_reorganize_undone(op_id)
        return {"ok": True, "opId": op_id, "restored": restored}

    # ── F15: Duplicate detection, batch enqueue & parent/child playlists ───

    def check_duplicate(self, url: str) -> dict[str, Any] | None:
        """Check active queue (by normalized URL) and download archive (by platform+media_id)."""
        norm = normalize_url(url)
        if not norm:
            return None
        for active in self.db.list_jobs(status="active", limit=500):
            if normalize_url(active["url"]) == norm:
                return {"reason": "duplicate_active", "job": active, "filePath": active.get("outputPath")}

        key = extract_media_key(url)
        if key:
            plat, media_id = key
            arch = self.db.find_archive_entry(plat, media_id)
            if arch:
                comp = self.db.find_completed_job_by_media(plat, media_id)
                return {
                    "reason": "in_archive",
                    "job": comp,
                    "filePath": arch.get("filePath") or (comp.get("outputPath") if comp else None),
                    "mediaId": media_id,
                    "platform": plat,
                }
            comp = self.db.find_completed_job_by_media(plat, media_id)
            if comp:
                return {
                    "reason": "in_archive",
                    "job": comp,
                    "filePath": comp.get("outputPath"),
                    "mediaId": media_id,
                    "platform": plat,
                }
        return None

    def enqueue_batch(
        self,
        entries: list[dict[str, Any]],
        *,
        base_options: DownloadOptions | None = None,
        preset: str | None = None,
        dedupe: bool = True,
        force: bool = False,
        source: str = "api",
    ) -> dict[str, Any]:
        settings = self.db.get_settings()
        created: list[dict[str, Any]] = []
        skipped: list[dict[str, Any]] = []
        seen_in_batch: set[str] = set()

        for item in entries:
            raw_url = str(item.get("url") or "").strip()
            if not raw_url:
                continue
            try:
                clean_url = validate_public_url(raw_url)
            except ValueError as exc:
                msg = str(exc)
                reason = "blocked_ssrf" if ("SSRF" in msg or "yerel" in msg.lower() or "özel" in msg.lower()) else "invalid"
                skipped.append({"url": raw_url, "reason": reason, "detail": msg})
                continue

            norm = normalize_url(clean_url)
            if dedupe and not force:
                if norm in seen_in_batch:
                    skipped.append({"url": clean_url, "reason": "duplicate_active", "detail": "Toplu listede yinelenen bağlantı."})
                    continue
                dup = self.check_duplicate(clean_url)
                if dup:
                    skipped.append(
                        {
                            "url": clean_url,
                            "reason": dup["reason"],
                            "detail": "Aktif kuyrukta zaten var." if dup["reason"] == "duplicate_active" else "Daha önce indirildi (arşivde).",
                            "existingJobId": dup["job"]["id"] if dup.get("job") else None,
                            "filePath": dup.get("filePath"),
                        }
                    )
                    continue

            seen_in_batch.add(norm)
            platform = detect_platform(clean_url)
            effective_preset = preset or (platform if platform in settings.presets else None)
            opts_dict = (base_options.model_dump() if base_options else DownloadOptions().model_dump())
            if item.get("mode"):
                opts_dict["mode"] = item["mode"]
            if item.get("quality"):
                opts_dict["quality"] = item["quality"]
            if item.get("folder"):
                opts_dict["targetFolder"] = item["folder"]
            req = DownloadRequest(
                url=clean_url,
                preset=effective_preset if not (item.get("mode") or item.get("quality")) else None,
                options=DownloadOptions.model_validate(opts_dict),
                title=item.get("title"),
                source=source if source in ("panel", "extension", "clipboard", "subscription", "cli", "import", "api") else "api",  # type: ignore[arg-type]
            )
            created.append(self.enqueue(req))

        return {
            "created": created,
            "skipped": skipped,
            "summary": {"total": len(entries), "created": len(created), "skipped": len(skipped)},
        }

    def enqueue_parent_with_children(self, request: DownloadRequest) -> dict[str, Any]:
        """Create a parent container job plus individual child jobs for playlist items (F15.3)."""
        platform = detect_platform(request.url)
        options = self._merge_preset(platform, request)
        parent_id = f"job_{uuid.uuid4().hex[:12]}"
        parent = self.db.create_job(
            job_id=parent_id,
            url=request.url,
            platform=platform,
            title=request.title or request.url,
            options=options.model_dump(),
            priority=request.priority,
            source=request.source,
            subscription_id=request.subscriptionId,
            thumbnail_url=request.thumbnailUrl,
            tags=request.tags,
            status="downloading",
            stage="playlist_children",
        )
        self.ws.broadcast_threadsafe({"type": "job.created", "job": parent})

        children: list[dict[str, Any]] = []
        for idx, item in enumerate(request.childItems or [], start=1):
            c_url = str(item.get("url") or "").strip()
            if not c_url:
                continue
            try:
                clean_c_url = validate_public_url(c_url)
            except ValueError:
                continue
            child_req = DownloadRequest(
                url=clean_c_url,
                options=options,
                cookiesRef=request.cookiesRef,
                title=item.get("title") or f"{parent['title']} #{idx}",
                thumbnailUrl=web_image_url(item.get("thumbnail")),
                source=request.source,
                priority=request.priority,
                parentId=parent_id,
                tags=request.tags,
            )
            children.append(self.enqueue(child_req))

        self._sync_parent_job(parent_id)
        return {"job": self.db.get_job(parent_id) or parent, "children": children}

    def _sync_parent_job(self, parent_id: str) -> None:
        children = self.db.list_child_jobs(parent_id)
        if not children:
            return
        total = len(children)
        done = sum(1 for c in children if c["status"] == "completed")
        failed = sum(1 for c in children if c["status"] in ("failed", "cancelled"))
        progress = round(((done + failed) / total) * 100.0, 1)

        if done + failed >= total:
            status_val = "completed" if done > 0 else "failed"
            stage_val = "completed" if status_val == "completed" else "failed"
            self.db.update_job(
                parent_id,
                status=status_val,
                stage=stage_val,
                progress=100.0 if status_val == "completed" else progress,
                completedAt=utc_now_iso() if status_val == "completed" else None,
            )
        else:
            self.db.update_job(parent_id, status="downloading", stage="playlist_children", progress=progress)

        self.ws.broadcast_threadsafe(
            {"type": "job.children", "parentId": parent_id, "total": total, "done": done, "failed": failed}
        )
