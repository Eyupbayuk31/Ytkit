from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.engines.ytdlp_engine import YtDlpEngine
from savekit_service.models import DownloadOptions


def test_info_cache_speed_samples_and_sponsorblock_stats(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_FAKE_ENGINE", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    extract_calls = 0
    orig_extract = app.state.router.extract_info

    def _counting_extract(url: str, *, cookiefile=None, hint=None):
        nonlocal extract_calls
        extract_calls += 1
        return orig_extract(url, cookiefile=cookiefile, hint=hint)

    monkeypatch.setattr(app.state.router, "extract_info", _counting_extract)

    with TestClient(app) as client:
        # First call misses cache, second call with tracking param hits normalized cache!
        r1 = client.post("/api/info", json={"url": "https://www.youtube.com/watch?v=cacheTest1"}, headers=headers)
        assert r1.status_code == 200
        assert r1.json().get("cached") is not True

        r2 = client.post(
            "/api/info",
            json={"url": "https://youtu.be/cacheTest1?si=tracking123"},
            headers=headers,
        )
        assert r2.status_code == 200
        assert r2.json().get("cached") is True
        assert extract_calls == 1

        # Speed samples endpoint
        app.state.db.create_job(job_id="job_spd", url="https://youtu.be/spd", platform="youtube", options={}, title="Speed Test")
        app.state.db.record_speed_sample("job_spd", 1_500_000.0)
        app.state.db.record_speed_sample("job_spd", 2_250_000.0)
        spd = client.get("/api/jobs/job_spd/speeds", headers=headers)
        assert spd.status_code == 200
        assert len(spd.json()["samples"]) == 2
        assert spd.json()["samples"][-1]["speedBps"] == 2_250_000.0

        # SponsorBlock persistent stats
        sb1 = client.post("/api/stats/sponsorblock", json={"count": 2, "seconds": 47.5}, headers=headers)
        assert sb1.status_code == 200
        assert sb1.json()["skippedCount"] == 2
        assert sb1.json()["skippedSeconds"] == 47.5

        sb2 = client.get("/api/stats/sponsorblock", headers=headers)
        assert sb2.status_code == 200
        assert sb2.json()["skippedCount"] == 2


def test_fragment_concurrency_in_ytdlp_opts(tmp_path: Path) -> None:
    engine = YtDlpEngine()
    opts = engine.build_download_opts(
        "https://www.youtube.com/watch?v=frag123",
        options=DownloadOptions(mode="video"),
        download_root=tmp_path,
        filename_template="{title}.{ext}",
        fragment_concurrency=8,
    )
    assert opts["concurrent_fragment_downloads"] == 8
