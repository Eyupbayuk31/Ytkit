from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.engines.ytdlp_engine import AuthRequiredError, ExtractorOutdatedError, classify_ytdlp_error, detect_platform


@pytest.fixture()
def client_with_fake_runner(tmp_path: Path):
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48798)
    app = create_app(cfg)
    settings = app.state.db.get_settings()
    settings.downloadDir = str(tmp_path / "downloads")
    app.state.db.save_settings(settings)

    def fake_runner(**kwargs):
        progress_cb = kwargs["progress_cb"]
        download_root: Path = kwargs["download_root"]
        download_root.mkdir(parents=True, exist_ok=True)
        out_file = download_root / "sample.mp4"
        progress_cb({"stage": "downloading", "progress": 40.0, "downloadedBytes": 400, "totalBytes": 1000, "speedBps": 200.0, "etaSeconds": 3, "title": "Demo Video", "engine": "yt-dlp"})
        time.sleep(0.05)
        out_file.write_bytes(b"FAKE_MP4_DATA")
        progress_cb({"stage": "processing", "progress": 99.0, "engine": "yt-dlp"})
        return {
            "engine": "yt-dlp",
            "engineAttempts": [{"engine": "yt-dlp", "ok": True, "error": None}],
            "platform": "youtube",
            "title": "Demo Video",
            "uploader": "Demo Channel",
            "files": [str(out_file)],
            "outputPath": str(out_file),
        }

    app.state.jobs.engine_runner = fake_runner
    with TestClient(app) as c:
        yield c, cfg, tmp_path / "downloads"


def test_detect_platform_urls():
    assert detect_platform("https://www.youtube.com/watch?v=abc") == "youtube"
    assert detect_platform("https://music.youtube.com/watch?v=abc") == "youtube"
    assert detect_platform("https://www.tiktok.com/@user/video/123") == "tiktok"
    assert detect_platform("https://x.com/user/status/123") == "x"
    assert detect_platform("https://vimeo.com/123456") == "vimeo"
    assert detect_platform("https://soundcloud.com/artist/track") == "soundcloud"
    assert detect_platform("https://www.instagram.com/reel/abc/") == "instagram"


def test_error_classification():
    err1 = classify_ytdlp_error("ERROR: Sign in to confirm your age", "https://youtube.com/watch?v=1")
    assert isinstance(err1, AuthRequiredError)
    assert err1.reason == "age_restricted"

    err2 = classify_ytdlp_error("ERROR: [instagram] Login required to access this content", "https://instagram.com/p/123")
    assert isinstance(err2, AuthRequiredError)
    assert err2.domain == "instagram.com"

    err3 = classify_ytdlp_error("ERROR: Unable to extract player JS signature", "https://youtube.com/watch?v=1")
    assert isinstance(err3, ExtractorOutdatedError)


def test_download_job_lifecycle_and_ws_events(client_with_fake_runner):
    c, cfg, dl_dir = client_with_fake_runner
    headers = {"X-SaveKit-Token": cfg.token}

    with c.websocket_connect(f"/ws?token={cfg.token}") as ws:
        assert ws.receive_json()["type"] == "connected"

        resp = c.post(
            "/api/download",
            headers=headers,
            json={
                "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "options": {"mode": "video", "quality": "720p", "container": "mp4"},
            },
        )
        assert resp.status_code == 202
        job_id = resp.json()["job"]["id"]

        seen_types: list[str] = []
        deadline = time.time() + 5
        while time.time() < deadline:
            ev = ws.receive_json()
            seen_types.append(ev["type"])
            if ev["type"] == "job.completed" and ev["jobId"] == job_id:
                break

        assert "job.created" in seen_types
        assert "job.completed" in seen_types

    jobs_resp = c.get("/api/jobs", headers=headers)
    assert jobs_resp.status_code == 200
    jobs = jobs_resp.json()["jobs"]
    assert len(jobs) == 1
    assert jobs[0]["status"] == "completed"
    assert jobs[0]["engine"] == "yt-dlp"
    assert jobs[0]["fileExists"] is True
    assert (dl_dir / "sample.mp4").exists()


def test_download_rejects_ssrf_url(client_with_fake_runner):
    c, cfg, _ = client_with_fake_runner
    resp = c.post(
        "/api/download",
        headers={"X-SaveKit-Token": cfg.token},
        json={"url": "http://127.0.0.1:48721/api/health"},
    )
    assert resp.status_code == 400
