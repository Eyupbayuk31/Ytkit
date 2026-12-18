from __future__ import annotations

import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.engines.ytdlp_engine import DownloadCancelledError, YtDlpEngine
from savekit_service.models import DownloadOptions


def test_live_ytdlp_options_builder(tmp_path: Path) -> None:
    engine = YtDlpEngine()
    opts = engine.build_download_opts(
        "https://www.youtube.com/watch?v=live1234567",
        options=DownloadOptions(
            mode="live",
            liveFromStart=True,
            waitForStart=True,
            maxDurationSec=1800,
            splitEveryMin=30,
        ),
        download_root=tmp_path,
        filename_template="{title}.{ext}",
    )
    assert opts["hls_use_mpegts"] is True
    assert opts["live_from_start"] is True
    assert opts["wait_for_video"] == (5, 30)
    assert opts["external_downloader_args"]["ffmpeg_i"] == ["-t", "1800"]
    assert "segment" in opts["external_downloader_args"]["ffmpeg"]


def test_live_recording_graceful_stop_finalizes_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    dl_dir = tmp_path / "dl"
    dl_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl_dir))

    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    started = threading.Event()
    rec_file = dl_dir / "twitch_live_stream.ts"

    def _fake_live_runner(*, cancel_event: threading.Event, **kwargs):
        rec_file.write_bytes(b"TS_LIVE_PACKET" * 64)
        started.set()
        while not cancel_event.is_set():
            time.sleep(0.02)
        raise DownloadCancelledError("stop requested")

    app.state.jobs.engine_runner = _fake_live_runner

    with TestClient(app) as client:
        enq = client.post(
            "/api/download",
            json={
                "url": "https://www.twitch.tv/demo_channel",
                "options": {"mode": "live", "liveFromStart": False},
            },
            headers=headers,
        )
        assert enq.status_code == 202
        job_id = enq.json()["job"]["id"]

        assert started.wait(timeout=5.0)
        # Wait until status becomes recording
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            cur = app.state.db.get_job(job_id)
            if cur and cur["status"] == "recording":
                break
            time.sleep(0.02)
        assert app.state.db.get_job(job_id)["status"] == "recording"

        # Stop recording gracefully -> job finalizes as completed with rec_file
        stop = client.post(f"/api/jobs/{job_id}/stop-recording", headers=headers)
        assert stop.status_code == 200

        deadline = time.monotonic() + 5.0
        final = None
        while time.monotonic() < deadline:
            cur = app.state.db.get_job(job_id)
            if cur and cur["status"] == "completed":
                final = cur
                break
            time.sleep(0.03)
        assert final is not None
        assert final["outputPath"] == str(rec_file)
        assert rec_file.exists()
