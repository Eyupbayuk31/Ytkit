"""D4: data the job cards on the queue screen need (cover address, which half is downloading)."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.models import DownloadOptions, DownloadRequest, web_image_url
from savekit_worker.ytdlp_engine import YtDlpEngine, _split_stream

URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
COVER = "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"


def _wait_done(client: TestClient, headers: dict[str, str], job_id: str) -> dict[str, Any]:
    deadline = time.time() + 5
    while time.time() < deadline:
        job = next(j for j in client.get("/api/jobs", headers=headers).json()["jobs"] if j["id"] == job_id)
        if job["status"] in ("completed", "failed"):
            return job
        time.sleep(0.02)
    raise AssertionError("job did not finish")


@pytest.fixture()
def service(tmp_path: Path):
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48798)
    app = create_app(cfg)
    settings = app.state.db.get_settings()
    settings.downloadDir = str(tmp_path / "downloads")
    app.state.db.save_settings(settings)
    script: list[dict[str, Any]] = []

    def runner(**kwargs: Any) -> dict[str, Any]:
        out = kwargs["download_root"] / "clip.mp4"
        out.write_bytes(b"DATA")
        for step in script:
            kwargs["progress_cb"](dict(step))
            time.sleep(0.3)  # past the 0.25 s progress throttle
        return {"engine": "yt-dlp", "title": "Demo", "files": [str(out)], "outputPath": str(out)}

    app.state.jobs.engine_runner = runner
    with TestClient(app) as client:
        yield client, {"X-SaveKit-Token": cfg.token}, script


@pytest.mark.parametrize("bad", ["javascript:alert(1)", "data:image/png;base64,AAAA", "file:///C:/x.png", "", "https://" + "a" * 2100])
def test_unusable_cover_is_dropped_not_rejected(bad: str) -> None:
    assert web_image_url(bad) is None
    assert DownloadRequest(url=URL, thumbnailUrl=bad).thumbnailUrl is None


def test_cover_is_on_the_job_from_the_start_and_survives_completion(service) -> None:
    client, headers, _ = service
    body = {"url": URL, "thumbnailUrl": COVER, "uploader": "Rick Astley", "duration": 213, "options": {"mode": "video"}}
    created = client.post("/api/download", headers=headers, json=body).json()["job"]
    assert created["thumbnailUrl"] == COVER
    assert created["uploader"] == "Rick Astley"
    done = _wait_done(client, headers, created["id"])
    assert done["status"] == "completed"
    assert done["thumbnailUrl"] == COVER
    assert done["duration"] == 213

    again = client.post(f"/api/jobs/{created['id']}/retry", headers=headers).json()["job"]
    assert again["thumbnailUrl"] == COVER


def test_progress_event_names_the_half_and_brings_the_cover(service) -> None:
    client, headers, script = service
    script += [
        {"stage": "downloading", "progress": 40.0, "stream": "video", "thumbnail": COVER},
        {"stage": "downloading", "progress": 10.0, "stream": "audio"},
        {"stage": "processing", "progress": 99.0},
    ]
    token = headers["X-SaveKit-Token"]
    events: list[dict[str, Any]] = []
    with client.websocket_connect(f"/ws?token={token}") as ws:
        client.post("/api/download", headers=headers, json={"url": URL, "options": {"mode": "video"}})
        while True:
            ev = ws.receive_json()
            if ev["type"] == "job.progress":
                events.append(ev)
            if ev["type"] in ("job.completed", "job.failed"):
                assert ev["type"] == "job.completed"
                break
    assert [e["stream"] for e in events] == ["video", "audio", None]
    assert all(e["thumbnailUrl"] == COVER for e in events)


@pytest.mark.parametrize(
    ("info", "expected"),
    [
        ({"vcodec": "avc1", "acodec": "none"}, "video"),
        ({"vcodec": "none", "acodec": "opus"}, "audio"),
        ({"vcodec": "avc1", "acodec": "mp4a"}, None),
        ({"vcodec": "avc1"}, None),
        ({}, None),
    ],
)
def test_split_stream(info: dict[str, Any], expected: str | None) -> None:
    assert _split_stream(info) == expected


def test_picked_quality_wins_over_best_when_there_is_no_separate_sound() -> None:
    selector = YtDlpEngine()._build_format_selector(DownloadOptions(formatId="h264_720p"), "tiktok")
    assert selector.split("/") == ["h264_720p+bestaudio", "h264_720p", "best"]


def test_speed_limit_is_for_the_whole_download_not_per_fragment(tmp_path: Path) -> None:
    def opts(limit: int | None) -> dict[str, Any]:
        return YtDlpEngine().build_download_opts(
            URL,
            options=DownloadOptions(),
            download_root=tmp_path,
            filename_template="{title}.{ext}",
            rate_limit_bps=limit,
        )

    assert opts(None)["concurrent_fragment_downloads"] > 1
    limited = opts(2_000_000)
    assert limited["ratelimit"] == 2_000_000
    assert limited["concurrent_fragment_downloads"] == 1


def test_retry_countdown_is_not_shown_as_time_left(service, monkeypatch) -> None:
    client, headers, _ = service
    client.patch("/api/settings", headers=headers, json={"retry": {"maxAttempts": 2, "backoffBaseSec": 0.1, "backoffMaxSec": 1.0}})
    manager = client.app.state.jobs
    good = manager.engine_runner
    seen: list[Any] = []

    def flaky(**kwargs: Any) -> dict[str, Any]:
        job = client.get("/api/jobs", headers=headers).json()["jobs"][0]
        seen.append((job["attempts"], job["etaSeconds"]))
        if len(seen) == 1:
            raise RuntimeError("Connection reset by peer")
        return good(**kwargs)

    manager.engine_runner = flaky
    created = client.post("/api/download", headers=headers, json={"url": URL}).json()["job"]
    assert _wait_done(client, headers, created["id"])["status"] == "completed"
    assert [eta for _attempts, eta in seen] == [None, None]
