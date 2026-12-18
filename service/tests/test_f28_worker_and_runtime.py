from __future__ import annotations

import sys
import threading
import time
from pathlib import Path

import pytest

from savekit_service.config import ServiceConfig
from savekit_service.db import Database
from savekit_service.engines.ffmpeg_manager import FFmpegManager
from savekit_service.engines.runtime_manager import EngineRuntimeManager
from savekit_service.engines.worker_client import WorkerClient, parse_worker_line
from savekit_service.engines.ytdlp_engine import (
    AuthRequiredError,
    DownloadCancelledError,
    ExtractorOutdatedError,
    YtDlpEngine,
)
from savekit_service.jobs import JobManager
from savekit_service.main import run_self_test
from savekit_service.models import DownloadOptions, DownloadRequest, FormatInfo, MediaInfoResponse
from savekit_service.platform_health import PlatformHealthMonitor
from savekit_service.ws import ConnectionManager


def test_worker_selftest_and_protocol_parser(tmp_path: Path):
    rt = EngineRuntimeManager(tmp_path / "engines")
    client = WorkerClient(rt)
    ok, data = client.selftest()
    assert ok is True
    assert data["ok"] is True
    assert "yt-dlp" in data["versions"]
    assert "gallery-dl" in data["versions"]

    assert parse_worker_line("not json") is None
    assert parse_worker_line('{"event":"progress","data":{"progress":50}}') == {
        "event": "progress",
        "data": {"progress": 50},
    }


def test_fake_worker_progress_cancel_and_error_mapping(tmp_path: Path, monkeypatch):
    # Create a tiny fake worker module under tmp_path so WorkerClient talks to a real subprocess
    pkg = tmp_path / "fake_worker_mod"
    pkg.mkdir()
    (pkg / "__init__.py").write_text("", encoding="utf-8")
    (pkg / "__main__.py").write_text(
        """
import json, sys, time
cmd = sys.argv[1]
req = json.loads(sys.stdin.readline() or "{}")
url = req.get("url", "")
if "auth_err" in url:
    print(json.dumps({"event": "error", "category": "auth", "message": "Login needed", "requiresAuth": True, "authReason": "login_required", "domain": "instagram.com"}), flush=True)
    sys.exit(1)
if "outdated" in url:
    print(json.dumps({"event": "error", "category": "extractor_outdated", "message": "nsig failed"}), flush=True)
    sys.exit(1)
if "slow_cancel" in url:
    print(json.dumps({"event": "progress", "data": {"stage": "downloading", "progress": 10.0}}), flush=True)
    time.sleep(10)
    sys.exit(0)
print(json.dumps({"event": "progress", "data": {"stage": "downloading", "progress": 50.0}}), flush=True)
print(json.dumps({"event": "postprocess", "data": {"stage": "processing", "progress": 99.0}}), flush=True)
print(json.dumps({"event": "result", "data": {"engine": "yt-dlp", "title": "Fake", "files": [], "outputPath": None}}), flush=True)
""",
        encoding="utf-8",
    )

    monkeypatch.setenv("PYTHONPATH", str(tmp_path))
    rt = EngineRuntimeManager(tmp_path / "engines")
    client = WorkerClient(rt, worker_module="fake_worker_mod")

    seen: list[float] = []
    res = client.download(
        url="https://www.youtube.com/watch?v=ok",
        options=DownloadOptions(),
        download_root=tmp_path,
        filename_template="{title}.{ext}",
        progress_cb=lambda d: seen.append(float(d.get("progress", 0))),
        cancel_event=threading.Event(),
        pause_event=threading.Event(),
    )
    assert res["title"] == "Fake"
    assert seen == [50.0, 99.0]

    # Auth error mapping
    with pytest.raises(AuthRequiredError) as auth_exc:
        client.extract_info("https://instagram.com/p/auth_err")
    assert auth_exc.value.domain == "instagram.com"

    # ExtractorOutdatedError mapping
    with pytest.raises(ExtractorOutdatedError):
        client.extract_info("https://youtube.com/watch?v=outdated")

    # Cancellation terminates worker subprocess cleanly
    cancel_ev = threading.Event()
    got_progress = threading.Event()

    def _on_prog(_d):
        got_progress.set()
        cancel_ev.set()

    with pytest.raises(DownloadCancelledError):
        client.download(
            url="https://youtube.com/watch?v=slow_cancel",
            options=DownloadOptions(),
            download_root=tmp_path,
            filename_template="{title}.{ext}",
            progress_cb=_on_prog,
            cancel_event=cancel_ev,
            pause_event=threading.Event(),
        )
    assert got_progress.is_set()


def test_ytdlp_base_opts_passes_deno_js_runtime():
    eng = YtDlpEngine(ffmpeg_location=None, deno_path="C:\\tools\\deno.exe")
    opts = eng._base_opts()
    assert opts["js_runtimes"] == {"deno": {"path": "C:\\tools\\deno.exe"}}


def test_jobs_wait_while_engine_update_is_running(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(tmp_path / "dl"))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    db = Database(cfg.db_path)
    ws = ConnectionManager()
    ff = FFmpegManager(cfg.engines_dir)

    updating = [True]
    ran = threading.Event()

    def runner(**kw):
        ran.set()
        out = Path(kw["download_root"]) / "v.mp4"
        out.write_bytes(b"ok")
        return {"engine": "mock", "title": "v", "files": [str(out)], "outputPath": str(out)}

    jm = JobManager(
        config=cfg,
        db=db,
        ws=ws,
        ffmpeg=ff,
        engine_runner=runner,
        is_updating=lambda: updating[0],
    )
    try:
        job = jm.enqueue(DownloadRequest(url="https://www.youtube.com/watch?v=upd1"))
        time.sleep(0.15)
        assert not ran.is_set()
        assert db.get_job(job["id"])["stage"] == "waiting_update"

        # Once update finishes and dispatch is triggered, job runs immediately
        updating[0] = False
        jm._dispatch()
        assert ran.wait(3)
    finally:
        jm.shutdown()


def test_youtube_health_probe_flags_missing_hd_formats(tmp_path: Path):
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    db = Database(cfg.db_path)
    ws = ConnectionManager()

    class _FakeRouter:
        def extract_info(self, url: str):
            return MediaInfoResponse(
                url=url,
                platform="youtube",
                engine="yt-dlp",
                mediaType="video",
                title="Low Res Only",
                formats=[FormatInfo(formatId="18", label="360p", ext="mp4", height=360, hasVideo=True, hasAudio=True)],
            )

    mon = PlatformHealthMonitor(router=_FakeRouter(), db=db, ws=ws)  # type: ignore[arg-type]
    res = mon.probe_one("youtube", "https://www.youtube.com/watch?v=jNQXAC9IVRw")
    assert res["status"] == "yellow"
    assert "720p" in res["message"]


def test_self_test_schema(tmp_path: Path):
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    data = run_self_test(cfg)
    assert data["ok"] is True
    assert data["frozen"] is False
    assert data["runtimePython"] == sys.executable
    assert isinstance(data["engines"], dict)
    assert "jsRuntime" in data["engines"]
    assert "version" in data
