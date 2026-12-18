"""Subprocess client speaking the newline-JSON savekit_worker protocol (F28.2)."""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
from collections import deque
import subprocess
import threading
from pathlib import Path
from typing import Any, Callable

from ..winproc import close_worker_job, terminate_worker_job, worker_job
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
        # Embeddable Python ignores PYTHONPATH. Load the current bundled sources
        # explicitly so upgrades also repair existing isolated runtimes.
        bundle = getattr(sys, "_MEIPASS", None)
        root = Path(bundle) / "worker-src" if bundle else Path(__file__).resolve().parents[2]
        bootstrap = "import runpy,sys; sys.path.insert(0,sys.argv.pop(1)); runpy.run_module(sys.argv.pop(1),run_name='__main__',alter_sys=True)"
        return [str(py), "-X", "utf8", "-c", bootstrap, str(root), self.worker_module, subcmd]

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
                encoding="utf-8", errors="replace",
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

    def _query(self, command: str, payload: dict[str, Any], timeout: float) -> subprocess.CompletedProcess[str]:
        try:
            return subprocess.run(
                self._python_cmd(command),
                input=json.dumps(payload, ensure_ascii=False) + "\n",
                capture_output=True, encoding="utf-8", errors="replace", timeout=timeout, env=self._env(), check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise EngineError("Medya bilgileri alınırken zaman aşımı oluştu. Lütfen tekrar deneyin.") from exc

    def extract_info(self, url: str, *, cookiefile: Path | None = None, timeout: float = 60.0) -> MediaInfoResponse:
        deno = self.runtime.resolve_deno_path()
        payload = {
            "url": url,
            "cookiefile": str(cookiefile) if cookiefile else None,
            "ffmpegLocation": self.ffmpeg_location,
            "denoPath": str(deno) if deno else None,
        }
        proc = self._query("extract", payload, timeout)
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
        proc = self._query("items", payload, timeout)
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

        while True:
            while pause_event.is_set() and not cancel_event.wait(0.1):
                pass
            if cancel_event.is_set():
                raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
            result = self._download_once(payload, progress_cb, cancel_event, pause_event)
            if result is not None:
                return result

    def _download_once(
        self, payload: dict[str, Any], progress_cb: Callable[[dict[str, Any]], None],
        cancel_event: threading.Event, pause_event: threading.Event,
    ) -> dict[str, Any] | None:
        proc = subprocess.Popen(
            self._python_cmd("download"), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, encoding="utf-8", errors="replace", env=self._env(), start_new_session=os.name != "nt",
        )
        assert proc.stdin and proc.stdout and proc.stderr
        job = worker_job(proc)
        stderr = proc.stderr
        tail: deque[str] = deque(maxlen=2)
        done = threading.Event()
        interrupted = threading.Event()

        def drain() -> None:
            for chunk in iter(lambda: stderr.read(4096), ""):
                tail.append(chunk)

        def stop_tree() -> None:
            if job and terminate_worker_job(job):
                return
            if proc.poll() is not None:
                return
            try:
                if os.name == "nt":
                    subprocess.run(["taskkill.exe", "/T", "/F", "/PID", str(proc.pid)],
                                   capture_output=True, timeout=8, check=True)
                else:
                    os.killpg(proc.pid, signal.SIGKILL)  # type: ignore[attr-defined]
            except (OSError, subprocess.SubprocessError):
                if proc.poll() is None:
                    proc.kill()

        def watch() -> None:
            while not done.wait(0.05):
                if cancel_event.is_set() or pause_event.is_set():
                    interrupted.set()
                    stop_tree()
                    return

        reader = threading.Thread(target=drain, daemon=True)
        watcher = threading.Thread(target=watch, daemon=True)
        reader.start()
        result = error = None
        try:
            with proc.stdin:
                proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
            watcher.start()
            for line in proc.stdout:
                ev = parse_worker_line(line)
                if not ev or interrupted.is_set():
                    continue
                kind, data = ev.get("event"), ev.get("data")
                if kind in ("progress", "postprocess") and isinstance(data, dict):
                    progress_cb(data)
                elif kind == "result" and isinstance(data, dict):
                    result = data
                elif kind == "error":
                    error = ev
            proc.wait(timeout=10)
        finally:
            done.set()
            if watcher.ident is not None:
                watcher.join()
            stop_tree()
            if job:
                close_worker_job(job)
            proc.wait()
            proc.stdout.close()
            reader.join()
            stderr.close()

        if cancel_event.is_set():
            raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
        if result is not None:
            return result
        if interrupted.is_set():
            return None
        if error is not None:
            _raise_worker_error(error, payload["url"])
        raise EngineError(("".join(tail) or f"Motor işçisi beklenmedik şekilde sonlandı (kod={proc.returncode})")[-300:])
