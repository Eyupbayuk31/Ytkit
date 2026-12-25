from __future__ import annotations

import asyncio
import importlib.metadata
import io
import json
import logging
import os
import secrets
import shutil
import sys
import time
import uuid
import zipfile
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

from fastapi import Body, Depends, FastAPI, File, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ValidationError

from . import shell_open
from . import __version__
from .app_updater import AppUpdater, is_metered_connection
from .autostart import get_autostart_status, is_autostart_enabled, reconcile_autostart, set_autostart
from .clipboard_watch import ClipboardEvent, ClipboardWatcher
from .config import (
    ServiceConfig,
    UserSettings,
    advanced_settings_changed,
    format_settings_validation_errors,
    merge_settings_patch,
    reset_advanced_settings,
)
from .converter import (
    BUILTIN_RECIPES,
    batch_process_images,
    detect_hwaccel_encoders,
    merge_bilingual_srt,
    run_convert_recipe,
    shift_srt_timestamps,
    srt_to_vtt,
    transcribe_local_to_srt,
)
from .cookies import EphemeralCookieVault
from .db import Database
from .engines.fake_engine import FakeEngineRouter
from .engines.ffmpeg_manager import FFmpegManager
from .engines.router import EngineRouter
from .engines.runtime_manager import EngineRuntimeManager
from .engines.ytdlp_engine import AuthRequiredError
from .extension_routes import extension_router
from .hooks import validate_hook_program, dispatch_job_hooks, validate_loopback_webhook_url
from .jobs import JobManager, JobStateError
from .library import LibraryManager, read_audio_tags, write_audio_tags
from .logging_setup import redact_sensitive_text, setup_logging
from .maintenance import build_backup_zip, restore_backup_zip, run_maintenance
from . import onboarding as onboarding_mod
from .onboarding import OnboardingState
from .notifications import DownloadNotifier, ensure_icon, register_app_identity
from .models import (
    BatchDownloadRequest,
    CookieUploadRequest,
    DownloadRequest,
    InfoItemsRequest,
    InfoRequest,
    OpenFolderRequest,
)
from .naming import SAMPLE_METADATA, render_template_path
from .platform_health import PlatformHealthMonitor
from .scheduler import QueueScheduler
from .security import (
    ALLOWED_ORIGIN_RE,
    PairRateLimitError,
    PairingManager,
    PairRequests,
    hash_api_token,
    require_scoped_token,
    require_token,
    validate_public_url,
)
from .subscriptions import SubscriptionManager, export_subscriptions_opml, parse_subscriptions_opml
from .trash import ensure_inside_root, send_to_trash
from .updater import EngineUpdater
from .uri_scheme import register_uri_scheme
from .url_utils import (
    extract_urls_from_text,
    filter_media_items,
    format_queue_export,
    normalize_url,
    parse_import_content,
)
from .ws import ConnectionManager

logger = logging.getLogger("savekit.app")


def _pkg_status(pkg_name: str) -> dict[str, Any]:
    try:
        ver = importlib.metadata.version(pkg_name)
        return {"installed": True, "version": ver}
    except importlib.metadata.PackageNotFoundError:
        return {"installed": False, "version": None}


def detect_engines(
    config: ServiceConfig,
    ffmpeg: FFmpegManager | None = None,
    runtime: EngineRuntimeManager | None = None,
) -> dict[str, Any]:
    fm = ffmpeg or FFmpegManager(config.engines_dir)
    rt = runtime or EngineRuntimeManager(config.engines_dir)
    ffmpeg_path = fm.ffmpeg_path()
    js_runtime = rt.probe_js_runtime()
    deno_pkg = _pkg_status("deno")
    py_path = rt.resolve_python()

    return {
        "yt_dlp": _pkg_status("yt-dlp"),
        "yt_dlp_ejs": _pkg_status("yt-dlp-ejs"),
        "curl_cffi": _pkg_status("curl-cffi"),
        "gallery_dl": _pkg_status("gallery-dl"),
        "runtimePython": {
            "installed": py_path is not None,
            "path": str(py_path) if py_path else None,
        },
        "jsRuntime": js_runtime,
        "deno": {
            "installed": bool(js_runtime["usable"]) or deno_pkg["installed"] or bool(js_runtime["path"]),
            "version": js_runtime["version"] or deno_pkg["version"],
            "path": js_runtime["path"],
            "usable": bool(js_runtime["usable"]),
        },
        "ffmpeg": {
            "installed": bool(ffmpeg_path),
            "version": fm.get_version() if ffmpeg_path else None,
            "path": str(ffmpeg_path) if ffmpeg_path else None,
        },
    }


class PairExchangeRequest(BaseModel):
    code: str


class PairRequestBody(BaseModel):
    browser: str | None = None


class PairPollBody(BaseModel):
    requestId: str
    secret: str


class OpenExtensionsRequest(BaseModel):
    browser: str


class OpenPanelRequest(BaseModel):
    inspectUrl: str | None = None


class AdapterReportRequest(BaseModel):
    platform: str
    status: str = "degraded"
    url: str | None = None
    reason: str | None = None


class PermissionUpdateRequest(BaseModel):
    policy: str  # "always" | "deny"


class UpdateRunRequest(BaseModel):
    includeFfmpeg: bool = False


class HealthRunRequest(BaseModel):
    platforms: list[str] | None = None


class JobPriorityRequest(BaseModel):
    priority: int


class JobMoveRequest(BaseModel):
    position: str | int


class JobReorderRequest(BaseModel):
    ids: list[str]


class JobScheduleRequest(BaseModel):
    at: str


class JobRateLimitRequest(BaseModel):
    bps: int | None = None


class JobBulkRequest(BaseModel):
    ids: list[str]
    action: str
    value: Any = None


class JobClearRequest(BaseModel):
    status: str


class NamingPreviewRequest(BaseModel):
    template: str
    sample: str | None = None
    stripEmoji: bool | None = None
    folder: str | None = None


class ReorganizeRequest(BaseModel):
    template: str
    ids: list[str] | None = None
    platform: str | None = None
    dryRun: bool = True


class SubscriptionCreateRequest(BaseModel):
    url: str
    title: str | None = None
    intervalMin: int = 360
    filters: dict[str, Any] = {}
    preset: str | None = None
    enabled: bool = True
    seedExisting: bool = False


class SubscriptionUpdateRequest(BaseModel):
    title: str | None = None
    intervalMin: int | None = None
    filters: dict[str, Any] | None = None
    preset: str | None = None
    enabled: bool | None = None


class StorageCleanupRequest(BaseModel):
    olderThanDays: int = 30
    dryRun: bool = True


class ApiTokenCreateRequest(BaseModel):
    name: str
    scopes: list[str] = ["download"]


class LibraryUpdateRequest(BaseModel):
    title: str | None = None
    tags: list[str] | None = None
    favorite: bool | None = None
    rating: int | None = None


class LibraryOpenRequest(BaseModel):
    reveal: bool = False


class DuplicatesResolveRequest(BaseModel):
    keep: str
    remove: list[str]


class AudioTagsUpdateRequest(BaseModel):
    title: str | None = None
    artist: str | None = None
    album: str | None = None
    year: str | None = None
    genre: str | None = None


class LibraryRedownloadRequest(BaseModel):
    quality: str = "best"
    mode: str = "video"


class ConvertRequest(BaseModel):
    inputs: list[str]
    recipe: str
    params: dict[str, Any] = {}
    outputDir: str | None = None


class SubtitleToolRequest(BaseModel):
    action: str  # "shift" | "to_vtt" | "merge_bilingual"
    srtText: str
    secondarySrtText: str | None = None
    offsetMs: int = 0


class ImageBatchToolRequest(BaseModel):
    inputs: list[str]
    targetFormat: str = "jpg"
    stripExif: bool = True
    maxWidth: int | None = None
    quality: int = 88


class TranscribeToolRequest(BaseModel):
    inputId: str
    modelSize: str = "base"
    language: str | None = None


class SponsorBlockStatRequest(BaseModel):
    count: int = 1
    seconds: float = 0.0


def create_app(config: ServiceConfig | None = None) -> FastAPI:
    svc_config = config or ServiceConfig()
    log_file = setup_logging(svc_config.logs_dir)
    db = Database(svc_config.db_path)
    ws_manager = ConnectionManager()
    pairing = PairingManager()
    pair_requests = PairRequests()
    pair_changed = asyncio.Event()
    onboarding = OnboardingState(db)
    ffmpeg = FFmpegManager(svc_config.engines_dir)
    runtime = EngineRuntimeManager(svc_config.engines_dir)
    router: Any = FakeEngineRouter() if os.environ.get("SAVEKIT_FAKE_ENGINE") == "1" else EngineRouter(ffmpeg=ffmpeg, runtime=runtime)
    cookies = EphemeralCookieVault(temp_dir=svc_config.temp_dir)
    updater = EngineUpdater(
        config=svc_config,
        ffmpeg=ffmpeg,
        ws=ws_manager,
        runtime=runtime,
        get_channel=lambda: db.get_settings().engineChannel,
    )
    app_updater = AppUpdater(config=svc_config)
    health_monitor = PlatformHealthMonitor(router=router, db=db, ws=ws_manager)
    # Panel sockets that report their window as focused: completed toasts are skipped while the
    # user is looking at the panel (it shows its own in-app toast), failures/all-mode still show.
    focused_panels: set[int] = set()
    notifier = DownloadNotifier(
        get_mode=lambda: db.get_settings().notifications,
        get_download_root=lambda: Path(db.get_settings().downloadDir),
        is_panel_focused=lambda: bool(focused_panels),
    )
    library = LibraryManager(db=db, ffmpeg=ffmpeg, ws=ws_manager, thumbs_dir=svc_config.data_dir / "thumbs")

    def _on_job_completed(job_rec: dict[str, Any]) -> None:
        library.index_job(job_rec)
        # "job.completed" goes out before the file is indexed, too early to refresh the library on.
        ws_manager.broadcast_threadsafe({"type": "library.changed", "jobId": job_rec["id"]})
        dispatch_job_hooks("job.completed", job_rec, db.get_settings().hooks)

    def _on_job_failed(job_rec: dict[str, Any]) -> None:
        dispatch_job_hooks("job.failed", job_rec, db.get_settings().hooks)

    jobs = JobManager(
        config=svc_config,
        db=db,
        ws=ws_manager,
        ffmpeg=ffmpeg,
        engine_runner=router.download,
        cookie_resolver=lambda ref: cookies.checkout_file(ref, consume=True),
        auto_updater=updater.quick_auto_update_for_retry,
        notifier=notifier,
        is_updating=lambda: updater.is_updating,
        on_job_completed=_on_job_completed,
        on_job_failed=_on_job_failed,
    )
    updater._on_update_finished = jobs._dispatch
    updater._running_jobs = lambda: jobs.running_count

    def _on_clipboard_detected(ev: ClipboardEvent) -> None:
        ws_manager.broadcast_threadsafe({"type": "clipboard.detected", **ev.to_dict()})
        if ev.action == "queue":
            cur_settings = db.get_settings()
            preset = ev.platform if ev.platform in cur_settings.presets else None
            try:
                clean_url = validate_public_url(ev.url)
                jobs.enqueue(DownloadRequest(url=clean_url, preset=preset, source="clipboard"))
            except ValueError as exc:
                logger.warning("Clipboard URL rejected by SSRF check: %s", exc)
        elif ev.action == "notify":
            notifier.clipboard_detected(ev.url, ev.platform)

    clipboard_watcher = ClipboardWatcher(
        on_detected=_on_clipboard_detected,
        get_action=lambda: db.get_settings().clipboardAction,
    )
    queue_scheduler = QueueScheduler(get_settings=db.get_settings, jobs=jobs)
    subscriptions = SubscriptionManager(db=db, router=router, jobs=jobs, ws=ws_manager)
    started_at = time.monotonic()
    # F24: 10-minute in-memory normalized-URL cache for public /api/info lookups (max 128 entries)
    info_cache: dict[str, tuple[float, dict[str, Any]]] = {}
    info_cache_ttl = 600.0

    async def _queue_scheduler_loop() -> None:
        while True:
            try:
                await asyncio.to_thread(queue_scheduler.tick)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Queue scheduler tick error: %s", exc)
            await asyncio.sleep(60)

    async def _background_scheduler() -> None:
        # ffmpeg is required for merged video+audio and MP3 conversion: on a fresh install fetch it
        # right away instead of letting the first downloads fail during the startup delay.
        if not runtime.is_ready():
            await asyncio.sleep(1)
            try:
                await asyncio.to_thread(runtime.ensure_installed)
            except Exception as exc:
                logger.warning("Initial isolated engine runtime install failed: %s", exc)
            finally:
                await ws_manager.broadcast({"type": "onboarding.updated"})
        if not updater.ffmpeg.ffmpeg_path():
            await asyncio.sleep(2)
            onboarding.ffmpeg_installing = True
            try:
                await asyncio.to_thread(updater.ffmpeg.ensure_installed)
            except Exception as exc:
                logger.warning("Initial ffmpeg install failed: %s", exc)
            finally:
                onboarding.ffmpeg_installing = False
                await ws_manager.broadcast({"type": "onboarding.updated"})
        # Delayed initial check so startup stays snappy
        await asyncio.sleep(45)
        while True:
            try:
                cur_s = db.get_settings()
                metered = cur_s.skipAutoUpdateOnMetered and await asyncio.to_thread(is_metered_connection)
                if cur_s.engineUpdates == "auto" and not metered:
                    due = updater.is_python_due(hours=12) or updater.is_ffmpeg_due(days=7)
                    if due and updater.may_retry_now():
                        updater.start_background_update(include_ffmpeg=updater.is_ffmpeg_due(days=7))
                if cur_s.appUpdates != "off" and app_updater.is_check_due(hours=24) and not metered:
                    app_upd = await asyncio.to_thread(app_updater.check_for_updates)
                    if app_upd.get("updateAvailable"):
                        await ws_manager.broadcast({"type": "app_update.available", **app_upd})
                if not db.get_platform_health():
                    await asyncio.to_thread(health_monitor.run_all)
                await asyncio.to_thread(subscriptions.check_due)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Background scheduler tick error: %s", exc)
            await asyncio.sleep(3600)

    def _apply_install_prefs() -> None:
        prefs_path = svc_config.data_dir / "install_prefs.json"
        if not prefs_path.exists():
            return
        try:
            raw = json.loads(prefs_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict) and "autoStart" in raw:
                cur = db.get_settings()
                cur.autoStart = bool(raw["autoStart"])
                db.save_settings(cur)
                logger.info("Applied install_prefs.json (autoStart=%s)", cur.autoStart)
        except Exception as exc:
            logger.warning("Failed to apply install_prefs.json: %s", exc)
        finally:
            try:
                prefs_path.unlink(missing_ok=True)
            except OSError:
                pass

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        ws_manager.bind_loop(asyncio.get_running_loop())
        logger.info("SaveKit service starting on %s:%s", svc_config.host, svc_config.port)
        _apply_install_prefs()
        await asyncio.to_thread(reconcile_autostart, db.get_settings())
        if os.environ.get("SAVEKIT_SKIP_OS_TASKS") != "1":
            await asyncio.to_thread(register_uri_scheme)
        if os.environ.get("SAVEKIT_NO_NOTIFY") != "1":
            await asyncio.to_thread(lambda: register_app_identity(ensure_icon(svc_config.data_dir)))
        sched_task: asyncio.Task[None] | None = None
        queue_sched_task: asyncio.Task[None] | None = None
        if os.environ.get("SAVEKIT_DISABLE_SCHEDULER") != "1":
            sched_task = asyncio.create_task(_background_scheduler())
            queue_sched_task = asyncio.create_task(_queue_scheduler_loop())
        if db.get_settings().clipboardWatch:
            clipboard_watcher.start()
        yield
        clipboard_watcher.stop()
        for t in (sched_task, queue_sched_task):
            if t:
                t.cancel()
                try:
                    await t
                except asyncio.CancelledError:
                    pass
        updater.stop()
        jobs.shutdown()
        cookies.clear_all()
        logger.info("SaveKit service shutting down")

    app = FastAPI(
        title="SaveKit Local Service",
        version=__version__,
        lifespan=lifespan,
    )

    app.state.config = svc_config
    app.state.db = db
    app.state.ws = ws_manager
    app.state.pairing = pairing
    app.state.onboarding = onboarding
    app.state.ffmpeg = ffmpeg
    app.state.runtime = runtime
    app.state.router = router
    app.state.cookies = cookies
    app.state.updater = updater
    app.state.app_updater = app_updater
    app.state.health_monitor = health_monitor
    app.state.jobs = jobs
    app.state.notifier = notifier
    app.state.clipboard_watcher = clipboard_watcher
    app.state.queue_scheduler = queue_scheduler
    app.state.subscriptions = subscriptions
    app.state.library = library
    app.state.shutdown_callback = None
    app.state.log_file = log_file
    app.state.started_at = started_at

    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=ALLOWED_ORIGIN_RE.pattern,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "X-SaveKit-Token"],
        # Chrome asks extensions/pages before they reach 127.0.0.1 (Private Network Access preflight).
        # Starlette rejects that by default, so the extension saw "Failed to fetch". Origins are still
        # limited to ALLOWED_ORIGIN_RE.
        allow_private_network=True,
    )

    @app.get("/api/health")
    async def get_health() -> dict[str, Any]:
        return {
            "status": "ok",
            "service": "savekit",
            "version": __version__,
            "uptimeSeconds": round(time.monotonic() - started_at, 2),
            "engines": detect_engines(svc_config, ffmpeg),
            "platforms": db.get_platform_health(),
            "queue": db.get_queue_summary(),
        }

    @app.post("/api/info")
    async def post_info(
        body: InfoRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            clean_url = validate_public_url(body.url)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        def _extract() -> dict[str, Any]:
            cache_key = normalize_url(clean_url) if not body.cookiesRef else None
            now_mono = time.monotonic()
            if cache_key and cache_key in info_cache:
                ts, cached_payload = info_cache[cache_key]
                if now_mono - ts <= info_cache_ttl:
                    return {**cached_payload, "cached": True}
                info_cache.pop(cache_key, None)
            with cookies.checkout_file(body.cookiesRef, consume=False) as cookiefile:
                info = router.extract_info(clean_url, cookiefile=cookiefile, hint=body.hint)
                dumped = info.model_dump()
            if cache_key and not dumped.get("requiresAuth"):
                if len(info_cache) >= 128:
                    oldest_key = min(info_cache.items(), key=lambda kv: kv[1][0])[0]
                    info_cache.pop(oldest_key, None)
                info_cache[cache_key] = (now_mono, dumped)
            return dumped

        try:
            return await asyncio.to_thread(_extract)
        except KeyError as exc:
            raise HTTPException(status_code=status.HTTP_410_GONE, detail=str(exc)) from exc
        except AuthRequiredError as exc:
            return {
                "url": clean_url,
                "platform": exc.domain,
                "engine": "router",
                "engineAttempts": [{"engine": "router", "ok": False, "error": str(exc)}],
                "mediaType": "video",
                "title": "Oturum Gerekli",
                "requiresAuth": True,
                "authReason": exc.reason,
                "domain": exc.domain,
            }
        except Exception as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc

    @app.post("/api/info/items")
    async def post_info_items(
        body: InfoItemsRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            clean_url = validate_public_url(body.url)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        def _extract_page() -> dict[str, Any]:
            with cookies.checkout_file(body.cookiesRef, consume=False) as cookiefile:
                page = router.extract_items_page(
                    clean_url, offset=body.offset, limit=body.limit, cookiefile=cookiefile
                )
            if body.filters is not None:
                archived = db.list_archived_media_ids(page.get("platform")) if body.filters.onlyNotInArchive else None
                page["items"] = filter_media_items(
                    page.get("items") or [],
                    min_duration=body.filters.minDuration,
                    max_duration=body.filters.maxDuration,
                    date_after=body.filters.dateAfter,
                    date_before=body.filters.dateBefore,
                    title_includes=body.filters.titleIncludes,
                    title_excludes=body.filters.titleExcludes,
                    exclude_shorts=body.filters.excludeShorts,
                    exclude_live=body.filters.excludeLive,
                    archived_ids=archived,
                    only_not_in_archive=body.filters.onlyNotInArchive,
                )
            return page

        try:
            return await asyncio.to_thread(_extract_page)
        except KeyError as exc:
            raise HTTPException(status_code=status.HTTP_410_GONE, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc

    @app.post("/api/cookies")
    async def post_cookies(
        body: CookieUploadRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            ref, expires_at = cookies.store(body.domain, body.cookies)
            return {"cookiesRef": ref, "domain": body.domain.lower(), "expiresAt": expires_at}
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    @app.get("/api/permissions")
    async def get_permissions(_: str = Depends(require_token)) -> dict[str, Any]:
        return {"permissions": db.list_permissions()}

    @app.put("/api/permissions/{domain}")
    async def put_permission(
        domain: str,
        body: PermissionUpdateRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        if body.policy not in ("always", "deny"):
            raise HTTPException(status_code=400, detail="Politika yalnızca 'always' veya 'deny' olabilir.")
        db.set_permission(domain, body.policy)
        perms = db.list_permissions()
        await ws_manager.broadcast({"type": "permissions.updated", "permissions": perms})
        return {"ok": True, "permissions": perms}

    @app.delete("/api/permissions/{domain}")
    async def delete_permission(domain: str, _: str = Depends(require_token)) -> dict[str, Any]:
        db.delete_permission(domain)
        perms = db.list_permissions()
        await ws_manager.broadcast({"type": "permissions.updated", "permissions": perms})
        return {"ok": True, "permissions": perms}

    @app.delete("/api/permissions")
    async def clear_permissions(_: str = Depends(require_token)) -> dict[str, Any]:
        db.clear_permissions()
        cookies.clear_all()
        await ws_manager.broadcast({"type": "permissions.updated", "permissions": []})
        return {"ok": True, "permissions": []}

    @app.post("/api/download", status_code=status.HTTP_202_ACCEPTED)
    async def post_download(
        body: DownloadRequest,
        _: str = Depends(require_scoped_token("download")),
    ):
        try:
            body.url = validate_public_url(body.url)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        if body.checkDuplicate and not body.force:
            dup = jobs.check_duplicate(body.url)
            if dup:
                if dup["reason"] == "duplicate_active":
                    return JSONResponse(
                        status_code=status.HTTP_409_CONFLICT,
                        content={
                            "detail": "Bu bağlantı zaten aktif kuyrukta.",
                            "reason": "duplicate_active",
                            "job": dup["job"],
                        },
                    )
                return JSONResponse(
                    status_code=status.HTTP_200_OK,
                    content={
                        "alreadyDownloaded": True,
                        "reason": "in_archive",
                        "job": dup["job"],
                        "filePath": dup.get("filePath"),
                    },
                )

        if body.childItems and db.get_settings().playlistAsChildJobs:
            try:
                return jobs.enqueue_parent_with_children(body)
            except JobStateError as exc:
                raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc

        try:
            job = jobs.enqueue(body)
        except JobStateError as exc:
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
        return {"job": job}

    @app.post("/api/download/batch", status_code=status.HTTP_202_ACCEPTED)
    async def post_download_batch(
        body: BatchDownloadRequest,
        _: str = Depends(require_scoped_token("download")),
    ) -> dict[str, Any]:
        raw_urls = list(body.urls)
        if body.text:
            raw_urls.extend(extract_urls_from_text(body.text))
        entries = [{"url": u} for u in raw_urls]
        return jobs.enqueue_batch(
            entries,
            base_options=body.options,
            preset=body.preset,
            dedupe=body.dedupe,
            force=body.force,
            source=body.source,
        )

    @app.post("/api/import")
    async def post_import(
        file: UploadFile = File(...),
        dry_run: bool = Query(default=False, alias="dryRun"),
        dedupe: bool = Query(default=True),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        raw_bytes = await file.read()
        if len(raw_bytes) > 10 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="İçe aktarma dosyası en fazla 10 MB olabilir.")
        content = raw_bytes.decode("utf-8", errors="replace")
        entries = parse_import_content(file.filename or "import.txt", content)

        if dry_run:
            valid = 0
            duplicates = 0
            invalid = 0
            preview_items: list[dict[str, Any]] = []
            seen: set[str] = set()
            for item in entries:
                u = str(item.get("url") or "").strip()
                try:
                    clean = validate_public_url(u)
                except ValueError as exc:
                    invalid += 1
                    preview_items.append({**item, "status": "invalid", "detail": str(exc)})
                    continue
                norm = normalize_url(clean)
                if dedupe and (norm in seen or jobs.check_duplicate(clean) is not None):
                    duplicates += 1
                    preview_items.append({**item, "url": clean, "status": "duplicate"})
                    continue
                seen.add(norm)
                valid += 1
                preview_items.append({**item, "url": clean, "status": "valid"})
            return {
                "dryRun": True,
                "total": len(entries),
                "valid": valid,
                "duplicates": duplicates,
                "invalid": invalid,
                "items": preview_items[:500],
            }

        res = jobs.enqueue_batch(entries, dedupe=dedupe, source="import")
        return {"dryRun": False, **res}

    @app.get("/api/export/queue")
    async def get_export_queue(
        fmt: str = Query(default="txt", alias="format", pattern="^(txt|csv|json)$"),
        status_filter: str = Query(default="active", alias="status"),
        _: str = Depends(require_token),
    ):
        items = db.list_jobs(status=status_filter, limit=500)
        body_text, media_type = format_queue_export(items, fmt)
        return PlainTextResponse(content=body_text, media_type=media_type)

    @app.get("/api/jobs")
    async def get_jobs(
        status_filter: str | None = Query(default=None, alias="status"),
        platform: str | None = Query(default=None),
        q: str | None = Query(default=None),
        limit: int = Query(default=100, ge=1, le=500),
        _: str = Depends(require_scoped_token("download")),
    ) -> dict[str, Any]:
        items = db.list_jobs(status=status_filter, platform=platform, query=q, limit=limit)
        return {"jobs": items, "queue": db.get_queue_summary()}

    @app.post("/api/jobs/reorder")
    async def reorder_jobs(body: JobReorderRequest, _: str = Depends(require_token)) -> dict[str, Any]:
        ids = jobs.reorder(body.ids)
        return {"ids": ids}

    @app.post("/api/jobs/bulk")
    async def bulk_jobs(body: JobBulkRequest, _: str = Depends(require_token)) -> dict[str, Any]:
        return jobs.bulk_action(body.ids, body.action, body.value)

    @app.post("/api/jobs/clear")
    async def clear_jobs(body: JobClearRequest, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            deleted = jobs.clear_jobs(body.status)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"deleted": deleted}

    @app.post("/api/jobs/{job_id}/priority")
    async def priority_job(job_id: str, body: JobPriorityRequest, _: str = Depends(require_token)) -> dict[str, Any]:
        if not (-10 <= body.priority <= 10):
            raise HTTPException(status_code=422, detail="Öncelik -10 ile 10 arasında olmalıdır.")
        job = jobs.set_priority(job_id, body.priority)
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/move")
    async def move_job(job_id: str, body: JobMoveRequest, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            job = jobs.move(job_id, body.position)
        except JobStateError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/schedule")
    async def schedule_job(job_id: str, body: JobScheduleRequest, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            job = jobs.schedule_job(job_id, body.at)
        except JobStateError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Geçersiz zaman biçimi: {exc}") from exc
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/start-now")
    async def start_job_now(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            job = jobs.start_now(job_id)
        except JobStateError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/rate-limit")
    async def rate_limit_job(job_id: str, body: JobRateLimitRequest, _: str = Depends(require_token)) -> dict[str, Any]:
        if body.bps is not None and body.bps < 0:
            raise HTTPException(status_code=422, detail="Hız sınırı negatif olamaz.")
        job = jobs.set_job_rate_limit(job_id, body.bps)
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/pause")
    async def pause_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            job = jobs.pause(job_id)
        except JobStateError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/resume")
    async def resume_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            job = jobs.resume(job_id)
        except JobStateError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/cancel")
    async def cancel_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            job = jobs.cancel(job_id)
        except JobStateError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/stop-recording")
    async def stop_recording_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            job = jobs.stop_recording(job_id)
        except JobStateError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.get("/api/jobs/{job_id}/speeds")
    async def get_job_speeds(
        job_id: str,
        limit: int = Query(default=200, ge=1, le=500),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        if not db.get_job(job_id):
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"jobId": job_id, "samples": db.list_speed_samples(job_id, limit=limit)}

    @app.post("/api/jobs/{job_id}/retry", status_code=status.HTTP_202_ACCEPTED)
    async def retry_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        job = jobs.retry(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.delete("/api/jobs/{job_id}")
    async def delete_job(
        job_id: str,
        delete_files: bool = Query(default=False, alias="deleteFiles"),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            deleted = jobs.delete(job_id, delete_files=delete_files)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        if not deleted:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"ok": True, "deletedFiles": delete_files}

    @app.get("/api/archive")
    async def get_archive(_: str = Depends(require_token)) -> dict[str, Any]:
        lines: list[str] = []
        if svc_config.archive_path.exists():
            lines = [
                ln.strip()
                for ln in svc_config.archive_path.read_text(encoding="utf-8", errors="replace").splitlines()
                if ln.strip()
            ]
        return {"count": len(lines), "entries": lines[-200:]}

    @app.delete("/api/archive")
    async def clear_archive(_: str = Depends(require_token)) -> dict[str, Any]:
        svc_config.archive_path.unlink(missing_ok=True)
        gdl_archive = svc_config.archive_path.parent / "gallery_dl_archive.sqlite3"
        gdl_archive.unlink(missing_ok=True)
        return {"ok": True}

    @app.post("/api/open-folder")
    async def post_open_folder(
        body: OpenFolderRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            opened = jobs.open_folder(body.jobId)
            return {"ok": True, "path": str(opened)}
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

    @app.post("/api/open-file")
    async def post_open_file(body: OpenFolderRequest, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            opened = await asyncio.to_thread(jobs.open_file, body.jobId)
            return {"ok": True, "path": str(opened)}
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

    @app.post("/api/pair/code")
    async def create_pair_code(_: str = Depends(require_token)) -> dict[str, Any]:
        code, expires_at = pairing.create_code()
        return {"code": code, "expiresAt": expires_at}

    @app.post("/api/pair/exchange")
    async def exchange_pair_code(body: PairExchangeRequest, request: Request) -> dict[str, Any]:
        origin = _extension_origin(request)
        client_host = request.client.host if request.client else "unknown"
        caller_key = f"{origin}|{client_host}"
        try:
            ok = pairing.verify_and_consume(body.code, caller_key=caller_key)
        except PairRateLimitError as exc:
            raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc)) from exc
        if not ok:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Eşleştirme kodu geçersiz veya süresi dolmuş.",
            )
        await _paired()
        return {"token": svc_config.token}

    def _extension_origin(request: Request) -> str:
        origin = request.headers.get("origin", "")
        if not origin.startswith(("chrome-extension://", "moz-extension://")) or not ALLOWED_ORIGIN_RE.match(origin):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Yalnızca tarayıcı eklentisi.")
        return origin

    def _signal_pair_change() -> None:
        pair_changed.set()
        pair_changed.clear()

    async def _paired() -> None:
        onboarding.mark_paired()
        await ws_manager.broadcast({"type": "onboarding.updated", "paired": True})

    @app.post("/api/pair/request")
    async def pair_request(body: PairRequestBody, request: Request) -> dict[str, Any]:
        """No token (the extension has none yet). Grants nothing by itself: the user approves in the panel."""
        origin = _extension_origin(request)
        rid, secret = pair_requests.create(origin, body.browser)
        await ws_manager.broadcast({"type": "pair.requests", "requests": pair_requests.pending()})
        return {"requestId": rid, "secret": secret}

    @app.post("/api/pair/poll")
    async def pair_poll(body: PairPollBody, request: Request) -> dict[str, Any]:
        """Long-poll (up to ~20 s) so the extension hears the approval almost at once."""
        _extension_origin(request)
        deadline = time.monotonic() + 20
        while True:
            state = pair_requests.poll(body.requestId, body.secret)
            if state == "approved":
                return {"status": "approved", "token": svc_config.token}
            if state != "pending" or time.monotonic() >= deadline:
                return {"status": state}
            try:
                await asyncio.wait_for(pair_changed.wait(), timeout=max(0.1, deadline - time.monotonic()))
            except asyncio.TimeoutError:
                pass

    last_panel_open = [0.0]

    @app.post("/api/extension/open-panel")
    async def extension_open_panel(
        request: Request,
        body: OpenPanelRequest | None = None,
    ) -> dict[str, Any]:
        """Lets the (possibly unpaired) extension bring up the panel window to approve it or inspect a URL."""
        _extension_origin(request)
        now = time.monotonic()
        if now - last_panel_open[0] < 3:
            return {"ok": True, "mode": "throttled"}
        last_panel_open[0] = now
        from urllib.parse import quote
        from .panel_window import open_panel_window

        url = f"http://127.0.0.1:{svc_config.port}/?token={svc_config.token}"
        if body and body.inspectUrl:
            try:
                clean = validate_public_url(body.inspectUrl)
                url += f"&inspect={quote(clean, safe='')}"
            except ValueError:
                pass
        mode = await asyncio.to_thread(open_panel_window, url, svc_config.data_dir)
        return {"ok": True, "mode": mode}

    @app.get("/api/pair/requests")
    async def pair_requests_list(_: str = Depends(require_token)) -> dict[str, Any]:
        return {"requests": pair_requests.pending()}

    @app.post("/api/pair/requests/{request_id}/{decision}")
    async def pair_request_decide(request_id: str, decision: str, _: str = Depends(require_token)) -> dict[str, Any]:
        if decision not in ("approve", "deny"):
            raise HTTPException(status_code=404, detail="Bilinmeyen işlem.")
        if not pair_requests.decide(request_id, decision == "approve"):
            raise HTTPException(status_code=404, detail="Bu bağlantı isteği artık geçerli değil.")
        _signal_pair_change()
        await ws_manager.broadcast({"type": "pair.requests", "requests": pair_requests.pending()})
        if decision == "approve":
            await _paired()
        return {"ok": True}

    app.include_router(extension_router(svc_config, onboarding, ws_manager))

    @app.get("/api/onboarding/status")
    async def onboarding_status(_: str = Depends(require_token)) -> dict[str, Any]:
        ext_dir = onboarding_mod.find_extension_dir()
        state = onboarding.snapshot()
        return {
            "engines": detect_engines(svc_config, ffmpeg),
            "ffmpegInstalling": onboarding.ffmpeg_installing,
            "extensionDir": str(ext_dir) if ext_dir else None,
            "browsers": await asyncio.to_thread(onboarding_mod.detect_browsers),
            "extensionSeenAt": state.get("extensionSeenAt"),
            "extensionVersion": state.get("extensionVersion"),
            "pairedAt": state.get("pairedAt"),
            "completedAt": state.get("completedAt"),
            "completedDownloads": db.get_queue_summary().get("completed", 0),
        }

    @app.post("/api/onboarding/open-extensions")
    async def onboarding_open_extensions(body: OpenExtensionsRequest, _: str = Depends(require_token)) -> dict[str, Any]:
        try:
            url = await asyncio.to_thread(onboarding_mod.open_extensions_page, body.browser)
        except KeyError as exc:
            raise HTTPException(status_code=400, detail="Bilinmeyen tarayıcı.") from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"Tarayıcı açılamadı: {exc}") from exc
        return {"ok": True, "url": url}

    @app.post("/api/onboarding/reveal-extension")
    async def onboarding_reveal_extension(_: str = Depends(require_token)) -> dict[str, Any]:
        ext_dir = onboarding_mod.find_extension_dir()
        if ext_dir is None:
            raise HTTPException(status_code=404, detail="Derlenmiş eklenti klasörü bulunamadı.")
        try:
            await asyncio.to_thread(onboarding_mod.reveal_folder, ext_dir)
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"Klasör açılamadı: {exc}") from exc
        return {"ok": True, "path": str(ext_dir)}

    @app.post("/api/onboarding/install-ffmpeg")
    async def onboarding_install_ffmpeg(_: str = Depends(require_token)) -> dict[str, Any]:
        """Starts the portable ffmpeg download in the background; the wizard follows it via status."""
        if ffmpeg.ffmpeg_path():
            return {"ok": True, "installing": False}
        if not onboarding.ffmpeg_installing:
            onboarding.ffmpeg_installing = True

            async def _install() -> None:
                try:
                    await asyncio.to_thread(ffmpeg.ensure_installed)
                except Exception as exc:
                    logger.warning("ffmpeg install from setup wizard failed: %s", exc)
                finally:
                    onboarding.ffmpeg_installing = False
                    await ws_manager.broadcast({"type": "onboarding.updated"})

            app.state.ffmpeg_install_task = asyncio.create_task(_install())
        return {"ok": True, "installing": True}

    @app.post("/api/notifications/test")
    async def notifications_test(_: str = Depends(require_token)) -> dict[str, Any]:
        await asyncio.to_thread(notifier.test)
        return {"ok": True}

    @app.post("/api/onboarding/complete")
    async def onboarding_complete(_: str = Depends(require_token)) -> dict[str, Any]:
        onboarding.mark_completed()
        return {"ok": True}

    @app.get("/api/settings")
    async def get_settings(_: str = Depends(require_token)) -> dict[str, Any]:
        settings = db.get_settings()
        return {
            "settings": settings.model_dump(),
            "permissions": db.list_permissions(),
            "adapters": db.list_adapter_reports(),
        }

    def _check_hooks(prev: UserSettings, validated: UserSettings, request: Request | None) -> None:
        if validated.hooks == prev.hooks:
            return
        if validated.hooks.onCompleteProgram:
            validate_hook_program(validated.hooks.onCompleteProgram)
        if validated.hooks.onCompleteWebhookUrl:
            validate_loopback_webhook_url(validated.hooks.onCompleteWebhookUrl)
        if validated.hooks.onFailedWebhookUrl:
            validate_loopback_webhook_url(validated.hooks.onFailedWebhookUrl)
        if request is None or request.headers.get("origin") != f"http://127.0.0.1:{svc_config.port}":
            raise HTTPException(status_code=403, detail="Kancalar yalnızca SaveKit panelinden değiştirilebilir.")

    def _apply_settings_update(patch: dict[str, Any], request: Request | None = None) -> dict[str, Any] | JSONResponse:
        prev = db.get_settings()
        merged = merge_settings_patch(prev, patch)
        try:
            validated = UserSettings.model_validate(merged)
            _check_hooks(prev, validated, request)
        except ValidationError as exc:
            summary, fields = format_settings_validation_errors(exc)
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                content={"detail": summary, "fields": fields},
            )
        except ValueError as exc:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                content={"detail": str(exc), "fields": {"hooks": str(exc)}},
            )
        return _save_validated_settings(prev, validated)

    def _save_validated_settings(prev: UserSettings, validated: UserSettings) -> dict[str, Any]:
        saved = db.save_settings(validated)
        autostart_msg = None
        if prev.autoStart != saved.autoStart and os.environ.get("SAVEKIT_SKIP_OS_TASKS") != "1":
            _, autostart_msg = set_autostart(saved.autoStart)
        if prev.clipboardWatch != saved.clipboardWatch:
            clipboard_watcher.set_enabled(saved.clipboardWatch)
        jobs.apply_settings_update(prev.rateLimitBps, saved)
        dumped = saved.model_dump()
        ws_manager.broadcast_threadsafe({"type": "settings.updated", "settings": dumped})
        return {"settings": dumped, "autostartMessage": autostart_msg}

    app.state.apply_settings_update = _apply_settings_update

    @app.put("/api/settings")
    async def put_settings(
        request: Request,
        body: dict[str, Any] = Body(...),
        _: str = Depends(require_token),
    ):
        return _apply_settings_update(body, request)

    @app.patch("/api/settings")
    async def patch_settings(
        request: Request,
        body: dict[str, Any] = Body(...),
        _: str = Depends(require_token),
    ):
        return _apply_settings_update(body, request)

    @app.get("/api/settings/defaults")
    async def get_settings_defaults(_: str = Depends(require_token)) -> dict[str, Any]:
        """Factory values, plus which advanced settings differ from them (shown in simple mode)."""
        return {
            "settings": UserSettings().model_dump(),
            "advancedChanged": advanced_settings_changed(db.get_settings()),
        }

    @app.post("/api/settings/reset-advanced")
    async def post_settings_reset_advanced(_: str = Depends(require_token)) -> dict[str, Any]:
        """Set every advanced setting back to its default; simple settings and user content stay."""
        prev = db.get_settings()
        result = _save_validated_settings(prev, reset_advanced_settings(prev))
        result["reset"] = advanced_settings_changed(prev)
        return result

    @app.get("/api/settings/export")
    async def export_settings(_: str = Depends(require_token)) -> Response:
        dumped = db.get_settings().model_dump()
        payload = json.dumps(dumped, ensure_ascii=False, indent=2)
        return Response(
            content=payload,
            media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="savekit-settings.json"'},
        )

    @app.post("/api/settings/import")
    async def import_settings(
        request: Request,
        body: dict[str, Any] = Body(...),
        dry_run: bool = Query(default=False, alias="dryRun"),
        _: str = Depends(require_token),
    ):
        prev = db.get_settings()
        prev_dump = prev.model_dump()
        # Strip any accidental secret fields
        sanitized = {k: v for k, v in body.items() if k not in ("token", "cookies", "secret")}
        merged = merge_settings_patch(prev, sanitized)
        try:
            validated = UserSettings.model_validate(merged)
            _check_hooks(prev, validated, request)
        except ValidationError as exc:
            summary, fields = format_settings_validation_errors(exc)
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                content={"detail": summary, "fields": fields},
            )
        except ValueError as exc:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                content={"detail": str(exc), "fields": {"hooks": str(exc)}},
            )
        new_dump = validated.model_dump()
        diff: dict[str, dict[str, Any]] = {}
        for k, new_val in new_dump.items():
            old_val = prev_dump.get(k)
            if old_val != new_val:
                diff[k] = {"from": old_val, "to": new_val}
        if dry_run:
            return {"dryRun": True, "changedCount": len(diff), "diff": diff, "settings": new_dump}
        applied = _apply_settings_update(sanitized, request)
        if isinstance(applied, JSONResponse):
            return applied
        return {"dryRun": False, "changedCount": len(diff), "diff": diff, **applied}

    @app.get("/api/app-update/status")
    async def get_app_update_status(_: str = Depends(require_token)) -> dict[str, Any]:
        return app_updater.get_status()

    @app.post("/api/app-update/check")
    async def post_app_update_check(_: str = Depends(require_token)) -> dict[str, Any]:
        return await asyncio.to_thread(app_updater.check_for_updates)

    @app.post("/api/app-update/install")
    async def post_app_update_install(_: str = Depends(require_token)) -> dict[str, Any]:
        try:
            installer_path = await asyncio.to_thread(app_updater.download_and_verify_installer)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        paused_count = jobs.begin_graceful_shutdown()
        await asyncio.to_thread(db.wal_checkpoint)
        try:
            app_updater.launch_silent_installer(installer_path)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=str(exc)) from exc
        cb: Callable[[], None] | None = app.state.shutdown_callback
        if cb is not None:
            asyncio.get_running_loop().call_later(0.25, cb)
        return {"ok": True, "installerPath": str(installer_path), "pausedJobs": paused_count}

    @app.get("/api/diagnostics.zip")
    async def get_diagnostics_zip(_: str = Depends(require_token)) -> Response:
        buf = io.BytesIO()
        log_path: Path = app.state.log_file
        raw_lines: list[str] = []
        if log_path.exists():
            raw_lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()[-2000:]
        redacted_logs = "\n".join(redact_sensitive_text(ln) for ln in raw_lines)

        engines_info = detect_engines(svc_config, ffmpeg, runtime)
        dash = _find_dashboard_dist()
        ext_dir = onboarding_mod.find_extension_dir()
        onboard = _find_onboarding_html()
        py_path = runtime.resolve_python()
        self_test = {
            "ok": True,
            "version": __version__,
            "frozen": bool(getattr(sys, "frozen", False)),
            "exe": sys.executable,
            "dataDir": str(svc_config.data_dir),
            "runtimePython": str(py_path) if py_path else None,
            "engines": engines_info,
            "dashboardDist": str(dash) if dash else None,
            "extensionDir": str(ext_dir) if ext_dir else None,
            "onboardingHtml": str(onboard) if onboard else None,
        }

        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("logs.txt", redacted_logs)
            zf.writestr("self_test.json", json.dumps(self_test, ensure_ascii=False, indent=2))
            zf.writestr("settings.json", json.dumps(db.get_settings().model_dump(), ensure_ascii=False, indent=2))
            zf.writestr("platform_health.json", json.dumps(db.get_platform_health(), ensure_ascii=False, indent=2))
            zf.writestr("engines.json", json.dumps(engines_info, ensure_ascii=False, indent=2))

        return Response(
            content=buf.getvalue(),
            media_type="application/zip",
            headers={"Content-Disposition": 'attachment; filename="savekit-diagnostics.zip"'},
        )

    @app.get("/api/clipboard/recent")
    async def get_clipboard_recent(_: str = Depends(require_token)) -> dict[str, Any]:
        settings = db.get_settings()
        return {
            "items": clipboard_watcher.recent(),
            "watching": clipboard_watcher.enabled,
            "action": settings.clipboardAction,
        }

    @app.post("/api/naming/preview")
    async def post_naming_preview(
        body: NamingPreviewRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        settings = db.get_settings()
        root = Path(settings.downloadDir).expanduser().resolve()
        meta = dict(SAMPLE_METADATA)
        if body.sample:
            job = db.get_job(body.sample)
            if job:
                ext = Path(job["outputPath"]).suffix.lstrip(".") if job.get("outputPath") else "mp4"
                meta.update(
                    {
                        "platform": job.get("platform") or meta["platform"],
                        "uploader": job.get("uploader") or meta["uploader"],
                        "title": job.get("title") or meta["title"],
                        "id": job.get("mediaId") or job.get("id") or meta["id"],
                        "uploadDate": (job.get("completedAt") or job.get("createdAt") or "")[:10] or meta["uploadDate"],
                        "duration": job.get("duration") if job.get("duration") is not None else meta["duration"],
                        "ext": ext or "mp4",
                    }
                )
        strip_emoji = settings.stripEmoji if body.stripEmoji is None else body.stripEmoji
        rendered, warnings = render_template_path(
            body.template, meta, root, strip_emoji=strip_emoji, subdir=body.folder
        )
        try:
            rel = str(rendered.relative_to(root))
        except ValueError:
            rel = rendered.name
        return {"path": str(rendered), "relativePath": rel, "warnings": warnings}

    @app.post("/api/library/reorganize")
    async def post_library_reorganize(
        body: ReorganizeRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        return await asyncio.to_thread(
            jobs.reorganize_files,
            template=body.template,
            ids=body.ids,
            platform=body.platform,
            dry_run=body.dryRun,
        )

    @app.post("/api/library/reorganize/{op_id}/undo")
    async def post_library_reorganize_undo(
        op_id: str,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(jobs.undo_reorganize, op_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except JobStateError as exc:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    @app.get("/api/updates/status")
    async def get_updates_status(_: str = Depends(require_token)) -> dict[str, Any]:
        cur_settings = db.get_settings()
        autostart_info = get_autostart_status(cur_settings.autoStart)
        return {
            **updater.get_status(),
            "autostartRegistered": is_autostart_enabled(),
            "autostart": autostart_info,
        }

    @app.get("/api/service/status")
    async def get_service_status(_: str = Depends(require_token)) -> dict[str, Any]:
        cur_settings = db.get_settings()
        return {
            "service": "savekit",
            "version": __version__,
            "pid": os.getpid(),
            "exe": sys.executable,
            "frozen": bool(getattr(sys, "frozen", False)),
            "port": svc_config.port,
            "uptimeSeconds": round(time.monotonic() - started_at, 2),
            "paused": jobs.is_paused,
            "autostart": get_autostart_status(cur_settings.autoStart),
            "queue": db.get_queue_summary(),
        }

    @app.post("/api/service/shutdown")
    async def post_service_shutdown(_: str = Depends(require_token)) -> dict[str, Any]:
        paused_count = jobs.begin_graceful_shutdown()
        await asyncio.to_thread(db.wal_checkpoint)
        cb: Callable[[], None] | None = app.state.shutdown_callback
        if cb is not None:
            asyncio.get_running_loop().call_later(0.15, cb)
        return {"ok": True, "pausedJobs": paused_count}

    @app.post("/api/updates/run")
    async def post_updates_run(
        body: UpdateRunRequest | None = None,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        include_ff = body.includeFfmpeg if body else False
        return await asyncio.to_thread(updater.update_engines, include_ffmpeg=include_ff)

    @app.post("/api/health/platforms/run")
    async def post_platform_health_run(
        body: HealthRunRequest | None = None,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        plats = body.platforms if body else None
        return await asyncio.to_thread(health_monitor.run_all, plats)

    @app.post("/api/queue/pause")
    async def post_queue_pause(_: str = Depends(require_token)) -> dict[str, Any]:
        jobs.pause_all()
        return {"paused": True}

    @app.post("/api/queue/resume")
    async def post_queue_resume(_: str = Depends(require_token)) -> dict[str, Any]:
        jobs.resume_all()
        return {"paused": False}

    @app.get("/api/queue/cooldowns")
    async def get_queue_cooldowns(_: str = Depends(require_token)) -> dict[str, Any]:
        policy = queue_scheduler.current_policy()
        return {
            "cooldowns": jobs.circuit_breaker.active_cooldowns(),
            "schedulePolicy": {
                "paused": policy.paused,
                "effectiveLimitBps": policy.effective_limit_bps,
                "reason": policy.reason,
            },
        }

    @app.post("/api/adapters/report")
    async def report_adapter(
        body: AdapterReportRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        db.upsert_adapter_report(body.platform, body.status, body.url, body.reason)
        await ws_manager.broadcast(
            {
                "type": "adapter.warning",
                "platform": body.platform,
                "status": body.status,
                "reason": body.reason,
            }
        )
        return {"ok": True}

    @app.get("/api/logs")
    async def get_logs(
        limit: int = Query(default=200, ge=1, le=2000),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        path: Path = app.state.log_file
        if not path.exists():
            return {"lines": []}
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        return {"lines": lines[-limit:]}

    # ── F32.1: Subscriptions ───────────────────────────────────────────────

    @app.get("/api/subscriptions")
    async def get_subscriptions(_: str = Depends(require_token)) -> dict[str, Any]:
        return {"subscriptions": db.list_subscriptions()}

    @app.post("/api/subscriptions", status_code=status.HTTP_201_CREATED)
    async def create_subscription_route(
        body: SubscriptionCreateRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            sub = await asyncio.to_thread(
                subscriptions.create,
                url=body.url,
                title=body.title,
                interval_min=body.intervalMin,
                filters=body.filters,
                preset=body.preset,
                enabled=body.enabled,
                seed_existing=body.seedExisting,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"subscription": sub}

    @app.patch("/api/subscriptions/{sub_id}")
    async def update_subscription_route(
        sub_id: str,
        body: SubscriptionUpdateRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        patch = body.model_dump(exclude_none=True)
        if "intervalMin" in patch:
            patch["intervalMin"] = max(5, int(patch["intervalMin"]))
        sub = db.update_subscription(sub_id, **patch)
        if not sub:
            raise HTTPException(status_code=404, detail="Abonelik bulunamadı.")
        return {"subscription": sub}

    @app.delete("/api/subscriptions/{sub_id}")
    async def delete_subscription_route(
        sub_id: str,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        if not db.delete_subscription(sub_id):
            raise HTTPException(status_code=404, detail="Abonelik bulunamadı.")
        return {"deleted": True, "id": sub_id}

    @app.post("/api/subscriptions/{sub_id}/check-now")
    async def check_subscription_now(
        sub_id: str,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            result = await asyncio.to_thread(subscriptions.check_one, sub_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return result

    @app.post("/api/subscriptions/{sub_id}/mark-all-seen")
    async def mark_subscription_all_seen(
        sub_id: str,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            return await asyncio.to_thread(subscriptions.mark_all_seen, sub_id)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/api/subscriptions/{sub_id}/items")
    async def get_subscription_items(
        sub_id: str,
        limit: int = Query(default=100, ge=1, le=500),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        if not db.get_subscription(sub_id):
            raise HTTPException(status_code=404, detail="Abonelik bulunamadı.")
        return {"items": db.list_subscription_items(sub_id, limit=limit)}

    @app.get("/api/subscriptions/export.opml")
    async def export_subscriptions_opml_route(_: str = Depends(require_token)) -> Response:
        xml_body = export_subscriptions_opml(db.list_subscriptions())
        return Response(
            content=xml_body,
            media_type="application/xml; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="savekit-subscriptions.opml"'},
        )

    @app.post("/api/subscriptions/import")
    async def import_subscriptions_opml_route(
        file: UploadFile = File(...),
        seed_existing: bool = Query(default=True, alias="seedExisting"),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        raw = await file.read()
        if len(raw) > 5 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="OPML dosyası en fazla 5 MB olabilir.")
        try:
            entries = parse_subscriptions_opml(raw.decode("utf-8", errors="replace"))
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"OPML ayrıştırılamadı: {exc}") from exc
        existing_urls = {s["url"] for s in db.list_subscriptions()}
        created: list[dict[str, Any]] = []
        skipped = 0
        for ent in entries:
            if ent["url"] in existing_urls:
                skipped += 1
                continue
            try:
                sub = await asyncio.to_thread(
                    subscriptions.create,
                    url=ent["url"],
                    title=ent["title"],
                    seed_existing=seed_existing,
                )
                existing_urls.add(sub["url"])
                created.append(sub)
            except ValueError:
                skipped += 1
        return {"imported": len(created), "skipped": skipped, "subscriptions": created}

    # ── F17: Media Library (index, FTS5, facets, duplicates, tags, stats) ──

    @app.get("/api/library")
    async def list_library_route(
        q: str | None = Query(default=None),
        platform: str | None = Query(default=None),
        media_type: str | None = Query(default=None, alias="type"),
        uploader: str | None = Query(default=None),
        tag: str | None = Query(default=None),
        favorite: bool | None = Query(default=None),
        min_duration: float | None = Query(default=None, alias="minDuration"),
        sort: str = Query(default="added", pattern="^(added|title|size|duration)$"),
        order: str = Query(default="desc", pattern="^(asc|desc)$"),
        offset: int = Query(default=0, ge=0),
        limit: int = Query(default=100, ge=1, le=500),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        filters: dict[str, Any] = {
            "query": q,
            "platform": platform,
            "media_type": media_type,
            "uploader": uploader,
            "tag": tag,
            "favorite": favorite,
            "min_duration": min_duration,
        }

        def read() -> dict[str, Any]:
            items = db.list_library_items(**filters, sort=sort, order=order, offset=offset, limit=limit)
            covers = db.job_thumbnails([it["jobId"] for it in items if it["jobId"]])
            for it in items:
                it["thumbnailUrl"] = covers.get(it["jobId"] or "")
                it["fileExists"] = Path(it["path"]).is_file()
            total = db.count_library_items(**filters)
            return {"items": items, "count": len(items), "total": total, "offset": offset, "limit": limit}

        return await asyncio.to_thread(read)

    @app.get("/api/library/facets")
    async def get_library_facets(_: str = Depends(require_token)) -> dict[str, Any]:
        return db.library_facets()

    @app.post("/api/library/rescan")
    async def rescan_library_route(_: str = Depends(require_token)) -> dict[str, Any]:
        root = Path(db.get_settings().downloadDir)
        return await asyncio.to_thread(library.rescan, root)

    @app.get("/api/library/duplicates")
    async def get_library_duplicates(_: str = Depends(require_token)) -> dict[str, Any]:
        groups = await asyncio.to_thread(library.find_duplicates)
        return {"groups": groups, "count": len(groups)}

    @app.post("/api/library/duplicates/resolve")
    async def resolve_library_duplicates(
        body: DuplicatesResolveRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        root = Path(db.get_settings().downloadDir)
        return await asyncio.to_thread(library.resolve_duplicates, body.keep, body.remove, root)

    @app.patch("/api/library/{item_id}")
    async def update_library_item_route(
        item_id: str,
        body: LibraryUpdateRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        patch = body.model_dump(exclude_none=True)
        if "rating" in patch and not (1 <= int(patch["rating"]) <= 5):
            raise HTTPException(status_code=422, detail="Puan 1 ile 5 arasında olmalıdır.")
        item = db.update_library_item(item_id, **patch)
        if not item:
            raise HTTPException(status_code=404, detail="Kütüphane öğesi bulunamadı.")
        return {"item": item}

    @app.delete("/api/library/{item_id}")
    async def delete_library_item_route(
        item_id: str,
        delete_file: bool = Query(default=False, alias="deleteFile"),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        item = db.get_library_item(item_id)
        if not item:
            raise HTTPException(status_code=404, detail="Kütüphane öğesi bulunamadı.")
        trashed = False
        if delete_file:
            root = Path(db.get_settings().downloadDir)
            try:
                trashed = send_to_trash(Path(item["path"]), root)
            except PermissionError as exc:
                raise HTTPException(status_code=403, detail=str(exc)) from exc
        db.delete_library_item(item_id)
        library.forget_renders(item_id)
        return {"deleted": True, "id": item_id, "trashed": trashed}

    @app.post("/api/library/{item_id}/open")
    async def open_library_item(
        item_id: str,
        body: LibraryOpenRequest | None = None,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        """Play the file with its default app, or show it in its folder."""
        item = db.get_library_item(item_id)
        if not item:
            raise HTTPException(status_code=404, detail="Kütüphane öğesi bulunamadı.")
        try:
            target = ensure_inside_root(Path(item["path"]), Path(db.get_settings().downloadDir))
            if not target.is_file():
                raise HTTPException(status_code=404, detail="Dosya artık yerinde değil.")
            await asyncio.to_thread(shell_open.reveal if body and body.reveal else shell_open.open_default, target)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        return {"ok": True, "path": str(target)}

    @app.get("/api/library/{item_id}/preview")
    async def get_library_item_preview(item_id: str, _: str = Depends(require_token)):
        item = db.get_library_item(item_id)
        clip = await asyncio.to_thread(library.generate_preview, item) if item else None
        if not clip:
            raise HTTPException(status_code=404, detail="Önizleme yok.")
        return FileResponse(clip, media_type="video/mp4")

    @app.get("/api/library/{item_id}/thumb")
    async def get_library_item_thumb(
        item_id: str,
        _: str = Depends(require_token),
    ):
        item = db.get_library_item(item_id)
        if not item:
            raise HTTPException(status_code=404, detail="Kütüphane öğesi bulunamadı.")
        thumb = await asyncio.to_thread(library.generate_thumbnail, item)
        if not thumb or not thumb.exists():
            raise HTTPException(status_code=404, detail="Küçük resim üretilemedi.")
        return FileResponse(thumb, media_type="image/jpeg")

    @app.post("/api/library/{item_id}/redownload", status_code=status.HTTP_202_ACCEPTED)
    async def redownload_library_item(
        item_id: str,
        body: LibraryRedownloadRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        item = db.get_library_item(item_id)
        if not item or not item.get("url"):
            raise HTTPException(status_code=404, detail="Yeniden indirilecek kaynak URL bulunamadı.")
        try:
            clean_url = validate_public_url(str(item["url"]))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        from .models import DownloadOptions

        req = DownloadRequest(
            url=clean_url,
            options=DownloadOptions(mode=body.mode, quality=body.quality, useArchive=False),  # type: ignore[arg-type]
            force=True,
            source="panel",
        )
        job = jobs.enqueue(req)
        return {"job": job}

    @app.get("/api/library/{item_id}/tags")
    async def get_library_item_tags(
        item_id: str,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        item = db.get_library_item(item_id)
        if not item:
            raise HTTPException(status_code=404, detail="Kütüphane öğesi bulunamadı.")
        root = Path(db.get_settings().downloadDir)
        try:
            return await asyncio.to_thread(read_audio_tags, Path(item["path"]), root)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.put("/api/library/{item_id}/tags")
    async def put_library_item_tags(
        item_id: str,
        body: AudioTagsUpdateRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        item = db.get_library_item(item_id)
        if not item:
            raise HTTPException(status_code=404, detail="Kütüphane öğesi bulunamadı.")
        root = Path(db.get_settings().downloadDir)
        try:
            updated = await asyncio.to_thread(
                write_audio_tags, Path(item["path"]), root, body.model_dump(exclude_none=True)
            )
            if body.title:
                db.update_library_item(item_id, title=body.title)
            return updated
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.get("/api/stats/storage")
    async def get_stats_storage(_: str = Depends(require_token)) -> dict[str, Any]:
        root = Path(db.get_settings().downloadDir)
        return await asyncio.to_thread(library.storage_stats, root)

    @app.get("/api/stats/activity")
    async def get_stats_activity(
        range_key: str = Query(default="30d", alias="range", pattern="^(7d|30d|1y)$"),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        return await asyncio.to_thread(library.activity_stats, range_key)

    @app.get("/api/stats/sponsorblock")
    async def get_sponsorblock_stats_route(_: str = Depends(require_token)) -> dict[str, Any]:
        return db.get_sponsorblock_stats()

    @app.post("/api/stats/sponsorblock")
    async def post_sponsorblock_stats_route(
        body: SponsorBlockStatRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        return db.record_sponsorblock_skip(count=body.count, seconds=body.seconds)

    # ── F18 & F28: Converter pipeline, hwaccel & media tools ───────────────

    def _resolve_local_media_inputs(ids_or_paths: list[str]) -> list[Path]:
        resolved: list[Path] = []
        for raw in ids_or_paths:
            item = db.get_library_item(raw)
            if item and item.get("path"):
                resolved.append(Path(item["path"]))
                continue
            job = db.get_job(raw)
            if job and job.get("outputPath"):
                resolved.append(Path(job["outputPath"]))
                continue
            resolved.append(Path(raw))
        return resolved

    @app.get("/api/convert/recipes")
    async def get_convert_recipes(_: str = Depends(require_token)) -> dict[str, Any]:
        return {
            "builtin": BUILTIN_RECIPES,
            "custom": db.get_settings().customRecipes,
        }

    @app.get("/api/convert/hwaccel")
    async def get_convert_hwaccel(_: str = Depends(require_token)) -> dict[str, Any]:
        return await asyncio.to_thread(detect_hwaccel_encoders, ffmpeg.ffmpeg_path())

    @app.post("/api/convert", status_code=status.HTTP_202_ACCEPTED)
    async def post_convert_job(
        body: ConvertRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        if body.recipe not in BUILTIN_RECIPES:
            raise HTTPException(status_code=400, detail=f"Bilinmeyen dönüştürme tarifi: {body.recipe}")
        if not body.inputs:
            raise HTTPException(status_code=400, detail="En az bir girdi seçilmelidir.")

        settings = db.get_settings()
        root = Path(settings.downloadDir).expanduser().resolve()
        input_paths = _resolve_local_media_inputs(body.inputs)
        # Validate path containment synchronously before queueing
        try:
            for p in input_paths:
                ensure_inside_root(p, root)
                if not p.exists():
                    raise FileNotFoundError(f"Girdi dosyası bulunamadı: {p.name}")
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

        job_id = f"conv_{uuid.uuid4().hex[:10]}"
        params = dict(body.params)
        params.setdefault("hwaccel", settings.hwaccel)
        job = db.create_job(
            job_id=job_id,
            url=f"local://convert/{body.recipe}",
            platform="local",
            options={"mode": "convert", "recipe": body.recipe, "params": params},
            title=f"{input_paths[0].stem} → {body.recipe}",
            source="panel",
        )
        ws_manager.broadcast_threadsafe({"type": "job.created", "job": job})

        def _run_conv() -> None:
            try:
                db.update_job(job_id, status="processing", stage="processing", engine="ffmpeg")
                res = run_convert_recipe(
                    ffmpeg=ffmpeg,
                    inputs=input_paths,
                    allowed_root=root,
                    recipe=body.recipe,
                    params=params,
                    output_dir=Path(body.outputDir) if body.outputDir else None,
                    progress_cb=lambda upd: ws_manager.broadcast_threadsafe(
                        {"type": "job.progress", "jobId": job_id, "status": "processing", **upd}
                    ),
                )
                done = db.update_job(
                    job_id,
                    status="completed",
                    stage="completed",
                    progress=100.0,
                    engine="ffmpeg",
                    outputPath=res["outputPath"],
                    outputFiles=res["files"],
                    completedAt=datetime.now(timezone.utc).isoformat(),
                )
                if done:
                    library.index_job(done)
                    ws_manager.broadcast_threadsafe({"type": "library.changed", "jobId": job_id})
                ws_manager.broadcast_threadsafe({"type": "job.completed", "jobId": job_id, "job": done})
            except Exception as exc:
                failed = db.update_job(job_id, status="failed", stage="failed", error=str(exc))
                ws_manager.broadcast_threadsafe({"type": "job.failed", "jobId": job_id, "error": str(exc), "job": failed})

        jobs._executor.submit(_run_conv)
        return {"job": job}

    @app.post("/api/tools/subtitles")
    async def post_tools_subtitles(
        body: SubtitleToolRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        if body.action == "shift":
            return {"result": shift_srt_timestamps(body.srtText, body.offsetMs), "format": "srt"}
        if body.action == "to_vtt":
            return {"result": srt_to_vtt(body.srtText), "format": "vtt"}
        if body.action == "merge_bilingual":
            if not body.secondarySrtText:
                raise HTTPException(status_code=400, detail="İki dilli birleştirme için ikinci SRT metni gereklidir.")
            return {"result": merge_bilingual_srt(body.srtText, body.secondarySrtText), "format": "srt"}
        raise HTTPException(status_code=400, detail="Desteklenmeyen altyazı işlemi.")

    @app.post("/api/tools/images")
    async def post_tools_images(
        body: ImageBatchToolRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        root = Path(db.get_settings().downloadDir).expanduser().resolve()
        paths = _resolve_local_media_inputs(body.inputs)
        try:
            outputs = await asyncio.to_thread(
                batch_process_images,
                inputs=paths,
                allowed_root=root,
                target_format=body.targetFormat,
                strip_exif=body.stripExif,
                max_width=body.maxWidth,
                quality=body.quality,
            )
            return {"outputs": outputs, "count": len(outputs)}
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/tools/transcribe")
    async def post_tools_transcribe(
        body: TranscribeToolRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        settings = db.get_settings()
        if not settings.experimentalTranscription:
            raise HTTPException(
                status_code=400,
                detail="Yerel transkripsiyon deneysel özelliği Ayarlar'dan etkinleştirilmelidir.",
            )
        root = Path(settings.downloadDir).expanduser().resolve()
        paths = _resolve_local_media_inputs([body.inputId])
        if not paths:
            raise HTTPException(status_code=404, detail="Girdi dosyası bulunamadı.")
        try:
            return await asyncio.to_thread(
                transcribe_local_to_srt,
                input_path=paths[0],
                allowed_root=root,
                model_size=body.modelSize,
                language=body.language,
            )
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    # ── F32.6: Full-text library search (SQLite FTS5) ──────────────────────

    @app.get("/api/library/search")
    async def search_library_route(
        q: str | None = Query(default=None),
        tag: str | None = Query(default=None),
        platform: str | None = Query(default=None),
        limit: int = Query(default=100, ge=1, le=500),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        items = db.search_library(query=q, tag=tag, platform=platform, limit=limit)
        return {"jobs": items, "count": len(items)}

    # ── F32.7: Storage quota & Recycle Bin cleanup ─────────────────────────

    @app.get("/api/storage/status")
    def get_storage_status(_: str = Depends(require_token)) -> dict[str, Any]:
        # Not async: walking a large download folder must not hold up every other request.
        settings = db.get_settings()
        root = Path(settings.downloadDir).expanduser()
        used_bytes = 0
        file_count = 0
        if root.exists():
            for p in root.rglob("*"):
                if p.is_file():
                    file_count += 1
                    try:
                        used_bytes += p.stat().st_size
                    except OSError:
                        pass
        quota_gb = settings.storageQuotaGb
        quota_bytes = int(quota_gb * (1024**3)) if quota_gb and quota_gb > 0 else None
        percent_used = round((used_bytes / quota_bytes) * 100.0, 2) if quota_bytes else None
        quota_warning = bool(percent_used is not None and percent_used >= 85.0)
        free_disk = None
        try:
            probe_dir = root if root.exists() else root.parent
            if probe_dir.exists():
                free_disk = shutil.disk_usage(probe_dir).free
        except OSError:
            pass
        return {
            "downloadDir": str(root),
            "usedBytes": used_bytes,
            "fileCount": file_count,
            "storageQuotaGb": quota_gb,
            "quotaBytes": quota_bytes,
            "percentUsed": percent_used,
            "quotaWarning": quota_warning,
            "freeDiskBytes": free_disk,
            "autoCleanupDays": settings.autoCleanupDays,
        }

    @app.post("/api/storage/cleanup")
    async def post_storage_cleanup(
        body: StorageCleanupRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        days = max(1, int(body.olderThanDays))
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
        settings = db.get_settings()
        root = Path(settings.downloadDir).expanduser().resolve()
        old_jobs = db.list_completed_jobs_older_than(cutoff)

        candidates: list[dict[str, Any]] = []
        reclaimed_bytes = 0
        trashed_count = 0
        errors: list[dict[str, str]] = []

        for job in old_jobs:
            raw_files = list(job.get("outputFiles") or [])
            if not raw_files and job.get("outputPath"):
                raw_files = [job["outputPath"]]
            for fp_str in raw_files:
                fp = Path(fp_str)
                if not fp.exists() or not fp.is_file():
                    continue
                try:
                    fp.resolve().relative_to(root)
                except ValueError:
                    continue
                size = fp.stat().st_size
                entry = {
                    "jobId": job["id"],
                    "title": job.get("title") or fp.name,
                    "path": str(fp),
                    "sizeBytes": size,
                    "completedAt": job.get("completedAt") or job.get("updatedAt"),
                }
                candidates.append(entry)
                reclaimed_bytes += size
                if not body.dryRun:
                    try:
                        if send_to_trash(fp, root):
                            trashed_count += 1
                    except Exception as exc:
                        errors.append({"path": str(fp), "error": str(exc)})

        return {
            "dryRun": body.dryRun,
            "olderThanDays": days,
            "candidateCount": len(candidates),
            "trashedCount": trashed_count,
            "reclaimedBytes": reclaimed_bytes,
            "candidates": candidates[:200],
            "errors": errors,
        }

    # ── F32.9: Scoped local API tokens ─────────────────────────────────────

    @app.get("/api/tokens")
    async def list_api_tokens_route(_: str = Depends(require_token)) -> dict[str, Any]:
        return {"tokens": db.list_api_tokens()}

    @app.post("/api/tokens", status_code=status.HTTP_201_CREATED)
    async def create_api_token_route(
        body: ApiTokenCreateRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        name = (body.name or "").strip()
        if not name:
            raise HTTPException(status_code=422, detail="Anahtar adı boş olamaz.")
        allowed_scopes = {"download", "read"}
        scopes = [s for s in body.scopes if s in allowed_scopes] or ["download"]
        raw_token = f"sk_tok_{secrets.token_urlsafe(24)}"
        token_id = f"tok_{uuid.uuid4().hex[:10]}"
        record = db.create_api_token(
            token_id=token_id,
            name=name[:64],
            token_hash=hash_api_token(raw_token),
            scopes=scopes,
        )
        return {"token": raw_token, "record": record}

    @app.delete("/api/tokens/{token_id}")
    async def revoke_api_token_route(
        token_id: str,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        if not db.revoke_api_token(token_id):
            raise HTTPException(status_code=404, detail="API anahtarı bulunamadı veya zaten iptal edilmiş.")
        return {"revoked": True, "id": token_id}

    # ── F23: Full Backup/Restore, Maintenance & Master Token Rotation ──────

    @app.get("/api/backup")
    async def get_full_backup(
        include_jobs: bool = Query(default=True, alias="includeJobs"),
        _: str = Depends(require_token),
    ) -> Response:
        blob = await asyncio.to_thread(build_backup_zip, db, include_jobs=include_jobs)
        return Response(
            content=blob,
            media_type="application/zip",
            headers={"Content-Disposition": 'attachment; filename="savekit-backup.zip"'},
        )

    @app.post("/api/restore")
    async def post_restore_backup(
        file: UploadFile = File(...),
        mode: str = Query(default="merge", pattern="^(merge|overwrite)$"),
        dry_run: bool = Query(default=True, alias="dryRun"),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        raw = await file.read()
        if len(raw) > 25 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="Yedek dosyası en fazla 25 MB olabilir.")
        try:
            res = await asyncio.to_thread(restore_backup_zip, db, raw, mode=mode, dry_run=dry_run)
            if not dry_run:
                ws_manager.broadcast_threadsafe({"type": "settings.updated", "settings": db.get_settings().model_dump()})
            return res
        except (ValueError, ValidationError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/maintenance/run")
    async def post_maintenance_run(_: str = Depends(require_token)) -> dict[str, Any]:
        root = Path(db.get_settings().downloadDir)
        return await asyncio.to_thread(run_maintenance, db, svc_config, root)

    @app.post("/api/security/rotate-token")
    async def post_rotate_token(_: str = Depends(require_token)) -> dict[str, Any]:
        new_token = svc_config.rotate_token()
        await ws_manager.broadcast({"type": "security.token_rotated"})
        return {"token": new_token, "rotated": True}

    @app.websocket("/ws")
    async def websocket_endpoint(websocket: WebSocket) -> None:
        token = websocket.query_params.get("token") or websocket.headers.get("x-savekit-token")
        if token != svc_config.token:
            await websocket.close(code=1008)
            return
        await ws_manager.connect(websocket)
        try:
            await websocket.send_json({"type": "connected", "version": __version__})
            while True:
                msg = await websocket.receive_text()
                if msg == "ping":
                    await websocket.send_json({"type": "pong"})
                elif msg == "focus":
                    focused_panels.add(id(websocket))
                elif msg == "blur":
                    focused_panels.discard(id(websocket))
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            logger.debug("WebSocket closed with error: %s", exc)
        finally:
            ws_manager.disconnect(websocket)
            focused_panels.discard(id(websocket))

    # Serve built React dashboard when available
    dashboard_dist = _find_dashboard_dist()
    if dashboard_dist is not None:
        assets_dir = dashboard_dist / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="dashboard-assets")

        @app.get("/")
        async def serve_dashboard_index():
            return FileResponse(dashboard_dist / "index.html")

        favicon = dashboard_dist / "favicon.svg"
        if favicon.exists():

            @app.get("/favicon.svg", include_in_schema=False)
            async def serve_favicon():
                return FileResponse(favicon, media_type="image/svg+xml")

    onboarding_file = _find_onboarding_html()
    if onboarding_file is not None:
        @app.get("/onboarding")
        async def serve_onboarding():
            return FileResponse(onboarding_file)

    return app


def _find_onboarding_html() -> Path | None:
    candidates: list[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "installer" / "first_run.html")
        candidates.append(Path(meipass) / "first_run.html")
    if getattr(sys, "frozen", False):
        candidates.append(Path(sys.executable).resolve().parent.parent / "first_run.html")
    candidates.append(Path(__file__).resolve().parents[2] / "installer" / "first_run.html")
    for c in candidates:
        if c.exists():
            return c
    return None


def _find_dashboard_dist() -> Path | None:
    env_dist = os.environ.get("SAVEKIT_DASHBOARD_DIR")
    if env_dist:
        p = Path(env_dist)
        if (p / "index.html").exists():
            return p
    candidates: list[Path] = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "savekit_service" / "dashboard_dist")
    candidates.extend(
        [
            Path(__file__).resolve().parents[2] / "dashboard" / "dist",
            Path(__file__).resolve().parent / "dashboard_dist",
        ]
    )
    for c in candidates:
        if (c / "index.html").exists():
            return c
    return None
