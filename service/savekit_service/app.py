from __future__ import annotations

import asyncio
import importlib.metadata
import logging
import os
import shutil
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import __version__
from .autostart import is_autostart_enabled, set_autostart
from .config import ServiceConfig, UserSettings
from .cookies import EphemeralCookieVault
from .db import Database
from .engines.ffmpeg_manager import FFmpegManager
from .engines.router import EngineRouter
from .engines.ytdlp_engine import AuthRequiredError
from .jobs import JobManager
from .logging_setup import setup_logging
from .models import CookieUploadRequest, DownloadRequest, InfoRequest, OpenFolderRequest
from .platform_health import PlatformHealthMonitor
from .security import ALLOWED_ORIGIN_RE, PairingManager, require_token, validate_public_url
from .updater import EngineUpdater
from .ws import ConnectionManager

logger = logging.getLogger("savekit.app")


def _pkg_status(pkg_name: str) -> dict[str, Any]:
    try:
        ver = importlib.metadata.version(pkg_name)
        return {"installed": True, "version": ver}
    except importlib.metadata.PackageNotFoundError:
        return {"installed": False, "version": None}


def detect_engines(config: ServiceConfig, ffmpeg: FFmpegManager | None = None) -> dict[str, Any]:
    fm = ffmpeg or FFmpegManager(config.engines_dir)
    ffmpeg_path = fm.ffmpeg_path()
    deno_local = config.engines_dir / "deno" / "deno.exe"
    deno_pkg = _pkg_status("deno")
    deno_path = str(deno_local) if deno_local.exists() else shutil.which("deno")

    return {
        "yt_dlp": _pkg_status("yt-dlp"),
        "yt_dlp_ejs": _pkg_status("yt-dlp-ejs"),
        "curl_cffi": _pkg_status("curl-cffi"),
        "gallery_dl": _pkg_status("gallery-dl"),
        "deno": {
            "installed": deno_pkg["installed"] or bool(deno_path),
            "version": deno_pkg["version"],
            "path": deno_path,
        },
        "ffmpeg": {
            "installed": bool(ffmpeg_path),
            "version": fm.get_version() if ffmpeg_path else None,
            "path": str(ffmpeg_path) if ffmpeg_path else None,
        },
    }


class PairExchangeRequest(BaseModel):
    code: str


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


def create_app(config: ServiceConfig | None = None) -> FastAPI:
    svc_config = config or ServiceConfig()
    log_file = setup_logging(svc_config.logs_dir)
    db = Database(svc_config.db_path)
    ws_manager = ConnectionManager()
    pairing = PairingManager()
    ffmpeg = FFmpegManager(svc_config.engines_dir)
    router = EngineRouter(ffmpeg=ffmpeg)
    cookies = EphemeralCookieVault(temp_dir=svc_config.temp_dir)
    updater = EngineUpdater(config=svc_config, ffmpeg=ffmpeg, ws=ws_manager)
    health_monitor = PlatformHealthMonitor(router=router, db=db, ws=ws_manager)
    jobs = JobManager(
        config=svc_config,
        db=db,
        ws=ws_manager,
        ffmpeg=ffmpeg,
        engine_runner=router.download,
        cookie_resolver=lambda ref: cookies.checkout_file(ref, consume=True),
        auto_updater=updater.quick_auto_update_for_retry,
    )
    started_at = time.monotonic()

    async def _background_scheduler() -> None:
        # Delayed initial check so startup stays snappy
        await asyncio.sleep(45)
        while True:
            try:
                if updater.is_python_due(hours=12) or updater.is_ffmpeg_due(days=7):
                    await asyncio.to_thread(
                        updater.update_engines,
                        include_ffmpeg=updater.is_ffmpeg_due(days=7),
                    )
                if not db.get_platform_health():
                    await asyncio.to_thread(health_monitor.run_all)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Background scheduler tick error: %s", exc)
            await asyncio.sleep(3600)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        ws_manager.bind_loop(asyncio.get_running_loop())
        logger.info("SaveKit service starting on %s:%s", svc_config.host, svc_config.port)
        sched_task: asyncio.Task[None] | None = None
        if os.environ.get("SAVEKIT_DISABLE_SCHEDULER") != "1":
            sched_task = asyncio.create_task(_background_scheduler())
        yield
        if sched_task:
            sched_task.cancel()
            try:
                await sched_task
            except asyncio.CancelledError:
                pass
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
    app.state.ffmpeg = ffmpeg
    app.state.router = router
    app.state.cookies = cookies
    app.state.updater = updater
    app.state.health_monitor = health_monitor
    app.state.jobs = jobs
    app.state.log_file = log_file
    app.state.started_at = started_at

    app.add_middleware(
        CORSMiddleware,
        allow_origin_regex=ALLOWED_ORIGIN_RE.pattern,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "X-SaveKit-Token"],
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
            with cookies.checkout_file(body.cookiesRef, consume=False) as cookiefile:
                info = router.extract_info(clean_url, cookiefile=cookiefile, hint=body.hint)
                return info.model_dump()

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
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc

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
        return {"ok": True, "permissions": db.list_permissions()}

    @app.delete("/api/permissions/{domain}")
    async def delete_permission(domain: str, _: str = Depends(require_token)) -> dict[str, Any]:
        db.delete_permission(domain)
        return {"ok": True, "permissions": db.list_permissions()}

    @app.delete("/api/permissions")
    async def clear_permissions(_: str = Depends(require_token)) -> dict[str, Any]:
        db.clear_permissions()
        cookies.clear_all()
        return {"ok": True, "permissions": []}

    @app.post("/api/download", status_code=status.HTTP_202_ACCEPTED)
    async def post_download(
        body: DownloadRequest,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        try:
            body.url = validate_public_url(body.url)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

        job = jobs.enqueue(body)
        return {"job": job}

    @app.get("/api/jobs")
    async def get_jobs(
        status_filter: str | None = Query(default=None, alias="status"),
        platform: str | None = Query(default=None),
        q: str | None = Query(default=None),
        limit: int = Query(default=100, ge=1, le=500),
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        items = db.list_jobs(status=status_filter, platform=platform, query=q, limit=limit)
        return {"jobs": items, "queue": db.get_queue_summary()}

    @app.post("/api/jobs/{job_id}/pause")
    async def pause_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        job = jobs.pause(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/resume")
    async def resume_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        job = jobs.resume(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/cancel")
    async def cancel_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        job = jobs.cancel(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.post("/api/jobs/{job_id}/retry", status_code=status.HTTP_202_ACCEPTED)
    async def retry_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        job = jobs.retry(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"job": job}

    @app.delete("/api/jobs/{job_id}")
    async def delete_job(job_id: str, _: str = Depends(require_token)) -> dict[str, Any]:
        deleted = db.delete_job(job_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="İş bulunamadı.")
        return {"ok": True}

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

    @app.post("/api/pair/code")
    async def create_pair_code(_: str = Depends(require_token)) -> dict[str, Any]:
        code, expires_at = pairing.create_code()
        return {"code": code, "expiresAt": expires_at}

    @app.post("/api/pair/exchange")
    async def exchange_pair_code(body: PairExchangeRequest) -> dict[str, Any]:
        if not pairing.verify_and_consume(body.code):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Eşleştirme kodu geçersiz veya süresi dolmuş.",
            )
        return {"token": svc_config.token}

    @app.get("/api/settings")
    async def get_settings(_: str = Depends(require_token)) -> dict[str, Any]:
        settings = db.get_settings()
        return {
            "settings": settings.model_dump(),
            "permissions": db.list_permissions(),
            "adapters": db.list_adapter_reports(),
        }

    @app.put("/api/settings")
    async def put_settings(
        body: UserSettings,
        _: str = Depends(require_token),
    ) -> dict[str, Any]:
        prev = db.get_settings()
        saved = db.save_settings(body)
        autostart_msg = None
        if prev.autoStart != saved.autoStart and os.environ.get("SAVEKIT_SKIP_OS_TASKS") != "1":
            _, autostart_msg = set_autostart(saved.autoStart)
        return {"settings": saved.model_dump(), "autostartMessage": autostart_msg}

    @app.get("/api/updates/status")
    async def get_updates_status(_: str = Depends(require_token)) -> dict[str, Any]:
        return {
            **updater.get_status(),
            "autostartRegistered": is_autostart_enabled(),
        }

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
        except WebSocketDisconnect:
            ws_manager.disconnect(websocket)

    # Serve built React dashboard when available
    dashboard_dist = _find_dashboard_dist()
    if dashboard_dist is not None:
        assets_dir = dashboard_dist / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="dashboard-assets")

        @app.get("/")
        async def serve_dashboard_index():
            return FileResponse(dashboard_dist / "index.html")

    onboarding_file = Path(__file__).resolve().parents[2] / "installer" / "first_run.html"
    if onboarding_file.exists():
        @app.get("/onboarding")
        async def serve_onboarding():
            return FileResponse(onboarding_file)

    return app


def _find_dashboard_dist() -> Path | None:
    env_dist = os.environ.get("SAVEKIT_DASHBOARD_DIR")
    if env_dist:
        p = Path(env_dist)
        if (p / "index.html").exists():
            return p
    candidates = [
        Path(__file__).resolve().parents[2] / "dashboard" / "dist",
        Path(__file__).resolve().parent / "dashboard_dist",
    ]
    for c in candidates:
        if (c / "index.html").exists():
            return c
    return None
