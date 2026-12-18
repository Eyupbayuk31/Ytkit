from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig


def test_offline_e2e_smoke_with_fake_engine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Full service + dashboard + fake engine offline smoke test (F33.3)."""
    dl_dir = tmp_path / "downloads"
    dl_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("SAVEKIT_FAKE_ENGINE", "1")
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl_dir))
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")

    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    with TestClient(app) as client:
        # 1. Health endpoint works
        health = client.get("/api/health")
        assert health.status_code == 200
        assert health.json()["service"] == "savekit"

        # 2. Dashboard HTML is served (when dashboard/dist is built)
        dash_dist = Path(__file__).resolve().parents[2] / "dashboard" / "dist" / "index.html"
        if dash_dist.exists():
            root_resp = client.get(f"/?token={cfg.token}")
            assert root_resp.status_code == 200
            assert "SaveKit" in root_resp.text

        # 3. Inspect URL offline via FakeEngineRouter
        info = client.post(
            "/api/info",
            json={"url": "https://www.youtube.com/watch?v=fakeSmoke01"},
            headers=headers,
        )
        assert info.status_code == 200
        assert info.json()["engine"] == "fake"
        assert info.json()["formats"][0]["label"] == "1080p"

        # 4. Queue download and verify completion + file on disk
        dl = client.post(
            "/api/download",
            json={"url": "https://www.youtube.com/watch?v=fakeSmoke01", "options": {"mode": "video"}},
            headers=headers,
        )
        assert dl.status_code == 202
        job_id = dl.json()["job"]["id"]

        deadline = time.monotonic() + 10.0
        completed_job = None
        while time.monotonic() < deadline:
            jobs = client.get("/api/jobs", headers=headers).json()["jobs"]
            match = next((j for j in jobs if j["id"] == job_id), None)
            if match and match["status"] == "completed":
                completed_job = match
                break
            time.sleep(0.05)

        assert completed_job is not None
        assert completed_job["engine"] == "fake"
        assert completed_job["outputPath"]
        out_path = Path(completed_job["outputPath"])
        assert out_path.exists()
        assert out_path.stat().st_size > 0
