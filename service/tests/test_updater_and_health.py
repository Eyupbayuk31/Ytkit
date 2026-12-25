from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.engines.ytdlp_engine import AuthRequiredError, ExtractorOutdatedError
from savekit_service.models import MediaInfoResponse
from savekit_service.single_instance import SingleInstanceLock


@pytest.fixture()
def f5_client(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48796)
    app = create_app(cfg)
    with TestClient(app) as c:
        yield c, cfg, app


def test_updater_backup_and_rollback_on_smoke_failure(f5_client, monkeypatch):
    c, cfg, app = f5_client
    updater = app.state.updater

    rollback_called = {"dir": None}

    def fake_rollback(backup_dir: Path) -> bool:
        rollback_called["dir"] = backup_dir
        return True

    # Simulate pip succeeding, but smoke test failing -> must rollback!
    class FakeProc:
        returncode = 0
        stdout = "ok"
        stderr = ""

    monkeypatch.setattr("savekit_service.updater.subprocess.run", lambda *a, **kw: FakeProc())
    monkeypatch.setattr(updater, "run_smoke_test", lambda: (False, "smoke broken"))
    monkeypatch.setattr(updater, "rollback", fake_rollback)

    res = c.post("/api/updates/run", headers={"X-SaveKit-Token": cfg.token}, json={"includeFfmpeg": False})
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is False
    assert body["rolledBack"] is True
    assert rollback_called["dir"] is not None
    assert (rollback_called["dir"] / "pinned_engines.txt").exists()


def test_backup_pins_are_valid_pip_requirements(f5_client, monkeypatch):
    _c, _cfg, app = f5_client
    updater = app.state.updater
    monkeypatch.setattr(
        updater,
        "snapshot_versions",
        lambda: {"yt-dlp": "2026.12.12", "deno": "2.9.9 (stable, release, x86_64-pc-windows-msvc)", "ffmpeg": "9.1"},
    )

    lines = (updater.create_backup() / "pinned_engines.txt").read_text(encoding="utf-8").split("\n")

    assert [ln for ln in lines if ln] == ["yt-dlp==2026.12.12", "deno==2.9.9"]


def test_extractor_outdated_triggers_auto_update_and_single_retry(f5_client):
    c, cfg, app = f5_client
    calls = {"download": 0, "update": 0}

    def flaky_runner(**kwargs):
        calls["download"] += 1
        if calls["download"] == 1:
            raise ExtractorOutdatedError("Unable to extract signature")
        out = kwargs["download_root"] / "recovered.mp4"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"OK")
        return {
            "engine": "yt-dlp",
            "engineAttempts": [{"engine": "yt-dlp", "ok": True, "error": None}],
            "platform": "youtube",
            "title": "Recovered",
            "uploader": "Ch",
            "files": [str(out)],
            "outputPath": str(out),
        }

    def fake_update() -> bool:
        calls["update"] += 1
        return True

    app.state.jobs.engine_runner = flaky_runner
    app.state.jobs.auto_updater = fake_update

    import time

    resp = c.post(
        "/api/download",
        headers={"X-SaveKit-Token": cfg.token},
        json={"url": "https://www.youtube.com/watch?v=jNQXAC9IVRw"},
    )
    job_id = resp.json()["job"]["id"]
    for _ in range(40):
        jobs = c.get("/api/jobs", headers={"X-SaveKit-Token": cfg.token}).json()["jobs"]
        j = next(x for x in jobs if x["id"] == job_id)
        if j["status"] == "completed":
            break
        time.sleep(0.05)

    assert calls["update"] == 1
    assert calls["download"] == 2
    assert j["status"] == "completed"


def test_platform_health_probe_sets_green_yellow_red(f5_client):
    c, cfg, app = f5_client

    def fake_extract(url: str, **kwargs):
        if "youtube" in url:
            return MediaInfoResponse(url=url, platform="youtube", engine="yt-dlp", mediaType="video", title="OK Video")
        if "instagram" in url:
            raise AuthRequiredError("Login required", reason="login_required", domain="instagram.com")
        raise RuntimeError("Network timeout")

    app.state.router.extract_info = fake_extract

    resp = c.post(
        "/api/health/platforms/run",
        headers={"X-SaveKit-Token": cfg.token},
        json={"platforms": ["youtube", "instagram", "reddit"]},
    )
    assert resp.status_code == 200
    results = resp.json()["results"]
    assert results["youtube"]["status"] == "green"
    assert results["instagram"]["status"] == "yellow"
    assert results["reddit"]["status"] == "red"

    health = c.get("/api/health").json()
    assert health["platforms"]["youtube"]["status"] == "green"
    assert health["platforms"]["instagram"]["status"] == "yellow"
    assert health["platforms"]["reddit"]["status"] == "red"


def test_single_instance_mutex_prevents_second_instance():
    name = f"Local\\SaveKitTestMutex_{os.getpid()}"
    lock1 = SingleInstanceLock(name)
    lock2 = SingleInstanceLock(name)
    assert lock1.acquire() is True
    try:
        assert lock2.acquire() is False
    finally:
        lock1.release()
    assert lock2.acquire() is True
    lock2.release()
