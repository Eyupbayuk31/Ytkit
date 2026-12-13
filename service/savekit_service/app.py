from __future__ import annotations

import asyncio
import importlib.metadata
import logging
import shutil
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from . import __version__
from .config import ServiceConfig, UserSettings
from .db import Database
from .logging_setup import setup_logging
from .security import ALLOWED_ORIGIN_RE, PairingManager, require_token
from .ws import ConnectionManager

logger = logging.getLogger("savekit.app")


def _pkg_status(pkg_name: str) -> dict[str, Any]:
    try:
        ver = importlib.metadata.version(pkg_name)
        return {"installed": True, "version": ver}
    except importlib.metadata.PackageNotFoundError:
        return {"installed": False, "version": None}


def detect_engines(config: ServiceConfig) -> dict[str, Any]:
    ffmpeg_local = config.engines_dir / "ffmpeg" / "bin" / "ffmpeg.exe"
    ffmpeg_path = str(ffmpeg_local) if ffmpeg_local.exists() else shutil.which("ffmpeg")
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
            "version": None,
            "path": ffmpeg_path,
        },
    }


class PairExchangeRequest(BaseModel):
    code: str


class AdapterReportRequest(BaseModel):
    platform: str
    status: str = "degraded"
    url: str | None = None
    reason: str | None = None


def create_app(config: ServiceConfig | None = None) -> FastAPI:
    svc_config = config or ServiceConfig()
    log_file = setup_logging(svc_config.logs_dir)
    db = Database(svc_config.db_path)
    ws_manager = ConnectionManager()
    pairing = PairingManager()
    started_at = time.monotonic()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        ws_manager.bind_loop(asyncio.get_running_loop())
        logger.info("SaveKit service starting on %s:%s", svc_config.host, svc_config.port)
        yield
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
            "engines": detect_engines(svc_config),
            "platforms": db.get_platform_health(),
            "queue": db.get_queue_summary(),
        }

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
        saved = db.save_settings(body)
        return {"settings": saved.model_dump()}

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

    return app
