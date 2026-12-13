from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig


@pytest.fixture()
def f9_client(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48795)
    app = create_app(cfg)
    settings = app.state.db.get_settings()
    settings.downloadDir = str(tmp_path / "downloads")
    app.state.db.save_settings(settings)

    captured_calls: list[dict] = []

    def mock_runner(**kwargs):
        captured_calls.append(kwargs)
        root: Path = kwargs["download_root"]
        root.mkdir(parents=True, exist_ok=True)
        url = kwargs["url"]
        out = root / ("track.mp3" if "soundcloud" in url else "clip.mp4")
        out.write_bytes(b"MEDIA_BYTES")
        archive_path: Path | None = kwargs.get("archive_path")
        if archive_path:
            archive_path.parent.mkdir(parents=True, exist_ok=True)
            with archive_path.open("a", encoding="utf-8") as fh:
                fh.write(f"mock {url}\n")
        return {
            "engine": "yt-dlp",
            "engineAttempts": [{"engine": "yt-dlp", "ok": True, "error": None}],
            "platform": "soundcloud" if "soundcloud" in url else "youtube",
            "title": "Audio Track" if "soundcloud" in url else "Clipped Video",
            "uploader": "Artist",
            "files": [str(out)],
            "outputPath": str(out),
        }

    app.state.jobs.engine_runner = mock_runner
    with TestClient(app) as c:
        yield c, cfg, captured_calls, tmp_path / "downloads"


def _wait_complete(c: TestClient, headers: dict[str, str], job_id: str) -> dict:
    for _ in range(40):
        jobs = c.get("/api/jobs", headers=headers).json()["jobs"]
        j = next(x for x in jobs if x["id"] == job_id)
        if j["status"] == "completed":
            return j
        time.sleep(0.05)
    raise AssertionError("Job did not complete in time")


def test_presets_applied_on_download(f9_client):
    c, cfg, captured, _ = f9_client
    headers = {"X-SaveKit-Token": cfg.token}

    r = c.post(
        "/api/download",
        headers=headers,
        json={"url": "https://soundcloud.com/forss/flickermood", "preset": "soundcloud"},
    )
    assert r.status_code == 202
    _wait_complete(c, headers, r.json()["job"]["id"])

    opts = captured[-1]["options"]
    assert opts.mode == "audio"
    assert opts.audioFormat == "mp3"
    assert opts.audioBitrate == 320


def test_history_search_filter_deleted_file_flag_and_retry(f9_client):
    c, cfg, _, dl_dir = f9_client
    headers = {"X-SaveKit-Token": cfg.token}

    r1 = c.post(
        "/api/download",
        headers=headers,
        json={
            "url": "https://www.youtube.com/watch?v=jNQXAC9IVRw",
            "options": {"mode": "video", "clipStart": 1, "clipEnd": 5, "subtitles": ["tr"], "subtitleFormat": "srt"},
        },
    )
    j1 = _wait_complete(c, headers, r1.json()["job"]["id"])
    assert j1["fileExists"] is True

    # Delete file on disk -> history MUST mark fileExists=False
    Path(j1["outputPath"]).unlink()
    filtered = c.get("/api/jobs?platform=youtube&q=Clipped", headers=headers).json()["jobs"]
    assert len(filtered) == 1
    assert filtered[0]["fileExists"] is False

    # Archive recorded & clearable
    arch = c.get("/api/archive", headers=headers).json()
    assert arch["count"] >= 1
    assert c.delete("/api/archive", headers=headers).status_code == 200
    assert c.get("/api/archive", headers=headers).json()["count"] == 0

    # Retry re-downloads
    r_retry = c.post(f"/api/jobs/{j1['id']}/retry", headers=headers)
    assert r_retry.status_code == 202
    j2 = _wait_complete(c, headers, r_retry.json()["job"]["id"])
    assert j2["fileExists"] is True
    assert (dl_dir / "clip.mp4").exists()
