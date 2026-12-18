"""Subprocess client speaking the newline-JSON savekit_worker protocol (F28.2)."""

from __future__ import annotations

import json
import logging
import subprocess
import threading
from pathlib import Path
from typing import Any, Callable

from ..models import DownloadOptions, MediaInfoResponse
from .runtime_manager import EngineRuntimeManager
from .ytdlp_engine import (
    AuthRequiredError,
    DownloadCancelledError,
    EngineError,
    ExtractorOutdatedError,
    extract_domain,
)

logger = logging.getLogger("savekit.worker_client")


def _raise_worker_error(ev: dict[str, Any], url: str) -> None:
    msg = str(ev.get("message") or "Motor işçisi hatası")
    category = str(ev.get("category") or "unknown")
    if ev.get("requiresAuth") or category == "auth":
        raise AuthRequiredError(
            msg,
            reason=str(ev.get("authReason") or "login_required"),
            domain=str(ev.get("domain") or extract_domain(url)),
        )
    if category == "extractor_outdated":
        raise ExtractorOutdatedError(msg)
    if category == "cancelled":
        raise DownloadCancelledError(msg)
    raise EngineError(msg)


def parse_worker_line(line: str) -> dict[str, Any] | None:
    text = (line or "").strip()
    if not text or not text.startswith("{"):
        return None
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except json.JSONDecodeError:
        return None


class WorkerClient:
    """Runs savekit_worker commands in an isolated Python subprocess."""

    def __init__(
        self,
        runtime: EngineRuntimeManager,
        *,
        ffmpeg_location: str | None = None,
        worker_module: str = "savekit_worker",
    ) -> None:
        self.runtime = runtime
        self.ffmpeg_location = ffmpeg_location
        self.worker_module = worker_module

    def _python_cmd(self, subcmd: str) -> list[str]:
        py = self.runtime.resolve_python()
        if py is None:
            raise EngineError("Motor çalışma zamanı henüz kurulu değil.")
        return [str(py), "-m", self.worker_module, subcmd]

    def _env(self) -> dict[str, str]:
        ff_dir = Path(self.ffmpeg_location) if self.ffmpeg_location else None
        if ff_dir and ff_dir.is_file():
            ff_dir = ff_dir.parent
        return self.runtime.worker_env(ffmpeg_dir=ff_dir)

    def selftest(self, *, timeout: float = 25.0) -> tuple[bool, dict[str, Any]]:
        try:
            proc = subprocess.run(
                self._python_cmd("selftest"),
                capture_output=True,
                text=True,
                timeout=timeout,
                env=self._env(),
                check=False,
            )
        except Exception as exc:
            return False, {"ok": False, "error": str(exc)}

        parsed = None
        for line in reversed((proc.stdout or "").splitlines()):
            parsed = parse_worker_line(line)
            if parsed is not None:
                break
        if proc.returncode == 0 and parsed and parsed.get("ok"):
            return True, parsed
        err = (parsed or {}).get("error") or (proc.stderr or proc.stdout or "selftest başarısız")[-300:]
        return False, {"ok": False, "error": err}

    def extract_info(self, url: str, *, cookiefile: Path | None = None, timeout: float = 60.0) -> MediaInfoResponse:
        deno = self.runtime.resolve_deno_path()
        payload = {
            "url": url,
            "cookiefile": str(cookiefile) if cookiefile else None,
            "ffmpegLocation": self.ffmpeg_location,
            "denoPath": str(deno) if deno else None,
        }
        proc = subprocess.run(
            self._python_cmd("extract"),
            input=json.dumps(payload, ensure_ascii=False) + "\n",
            capture_output=True,
            text=True,
            timeout=timeout,
            env=self._env(),
            check=False,
        )
        for line in (proc.stdout or "").splitlines():
            ev = parse_worker_line(line)
            if not ev:
                continue
            if ev.get("event") == "info" and isinstance(ev.get("data"), dict):
                return MediaInfoResponse.model_validate(ev["data"])
            if ev.get("event") == "error":
                _raise_worker_error(ev, url)
        raise EngineError((proc.stderr or proc.stdout or f"İşçi çıkış kodu {proc.returncode}")[-300:])

    def extract_items_page(
        self,
        url: str,
        *,
        offset: int = 0,
        limit: int = 50,
        cookiefile: Path | None = None,
        timeout: float = 60.0,
    ) -> dict[str, Any]:
        deno = self.runtime.resolve_deno_path()
        payload = {
            "url": url,
            "offset": offset,
            "limit": limit,
            "cookiefile": str(cookiefile) if cookiefile else None,
            "ffmpegLocation": self.ffmpeg_location,
            "denoPath": str(deno) if deno else None,
        }
        proc = subprocess.run(
            self._python_cmd("items"),
            input=json.dumps(payload, ensure_ascii=False) + "\n",
            capture_output=True,
            text=True,
            timeout=timeout,
            env=self._env(),
            check=False,
        )
        for line in (proc.stdout or "").splitlines():
            ev = parse_worker_line(line)
            if not ev:
                continue
            if ev.get("event") == "items" and isinstance(ev.get("data"), dict):
                return ev["data"]
            if ev.get("event") == "error":
                _raise_worker_error(ev, url)
        raise EngineError((proc.stderr or proc.stdout or f"İşçi çıkış kodu {proc.returncode}")[-300:])

    def download(
        self,
        *,
        url: str,
        options: DownloadOptions,
        download_root: Path,
        filename_template: str,
        progress_cb: Callable[[dict[str, Any]], None],
        cancel_event: threading.Event,
        pause_event: threading.Event,
        cookiefile: Path | None = None,
        archive_path: Path | None = None,
        items: list[int] | None = None,
        rate_limit_bps: int | None = None,
        profile_delay_sec: float = 0.0,
    ) -> dict[str, Any]:
        deno = self.runtime.resolve_deno_path()
        payload = {
            "url": url,
            "options": options.model_dump(),
            "downloadRoot": str(download_root),
            "filenameTemplate": filename_template,
            "cookiefile": str(cookiefile) if cookiefile else None,
            "archivePath": str(archive_path) if archive_path else None,
            "items": items,
            "rateLimitBps": rate_limit_bps,
            "profileDelaySec": profile_delay_sec,
            "ffmpegLocation": self.ffmpeg_location,
            "denoPath": str(deno) if deno else None,
        }

        proc = subprocess.Popen(
            self._python_cmd("download"),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=self._env(),
        )
        assert proc.stdin is not None and proc.stdout is not None

        # Watch cancel_event in a lightweight helper so cancellation kills the worker immediately (preserving .part)
        watcher_done = threading.Event()

        def _watch_cancel() -> None:
            while not watcher_done.is_set():
                if cancel_event.is_set():
                    try:
                        proc.terminate()
                        proc.wait(timeout=3)
                    except Exception:
                        try:
                            proc.kill()
                        except Exception:
                            pass
                    return
                watcher_done.wait(0.1)

        watcher = threading.Thread(target=_watch_cancel, daemon=True)
        watcher.start()

        result_data: dict[str, Any] | None = None
        worker_error: dict[str, Any] | None = None
        try:
            proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
            proc.stdin.flush()
            proc.stdin.close()

            for line in proc.stdout:
                if cancel_event.is_set():
                    raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
                ev = parse_worker_line(line)
                if not ev:
                    continue
                kind = ev.get("event")
                if kind in ("progress", "postprocess") and isinstance(ev.get("data"), dict):
                    progress_cb(ev["data"])
                elif kind == "result" and isinstance(ev.get("data"), dict):
                    result_data = ev["data"]
                elif kind == "error":
                    worker_error = ev

            proc.wait(timeout=10)
        finally:
            watcher_done.set()
            if proc.poll() is None:
                try:
                    proc.terminate()
                except Exception:
                    pass

        if cancel_event.is_set():
            raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
        if worker_error is not None:
            _raise_worker_error(worker_error, url)
        if result_data is not None:
            return result_data
        stderr = proc.stderr.read() if proc.stderr else ""
        raise EngineError((stderr or f"Motor işçisi beklenmedik şekilde sonlandı (kod={proc.returncode})")[-300:])
