from __future__ import annotations

import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.db import Database

URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw"


@pytest.fixture()
def env(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(tmp_path / "dl"))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48796)
    app = create_app(cfg)
    gate = threading.Event()
    started = threading.Event()

    def runner(**kw):
        started.set()
        gate.wait(5)  # hold the single worker until the test lets go
        out = Path(kw["download_root"]) / "v.mp4"
        out.write_bytes(b"x")
        return {"engine": "mock", "title": "v", "files": [str(out)], "outputPath": str(out)}

    app.state.jobs.engine_runner = runner
    # One worker: a second job waits in the queue.
    app.state.jobs._executor._max_workers = 1
    with TestClient(app) as c:
        yield c, {"X-SaveKit-Token": cfg.token}, gate, started
        gate.set()


def _status(c, h, jid):
    return next(j for j in c.get("/api/jobs", headers=h).json()["jobs"] if j["id"] == jid)["status"]


def _wait(c, h, jid, want):
    for _ in range(100):
        if _status(c, h, jid) == want:
            return
        time.sleep(0.03)
    raise AssertionError(f"{jid} never reached {want}, is {_status(c, h, jid)}")


def test_queued_job_pause_resume_stays_queued_and_cancel_never_starts(env):
    c, h, gate, started = env
    first = c.post("/api/download", json={"url": URL}, headers=h).json()["job"]["id"]
    assert started.wait(3)
    second = c.post("/api/download", json={"url": URL}, headers=h).json()["job"]["id"]
    assert _status(c, h, second) == "queued"

    assert c.post(f"/api/jobs/{second}/pause", headers=h).status_code == 200
    assert c.post(f"/api/jobs/{second}/resume", headers=h).status_code == 200
    assert _status(c, h, second) == "queued"  # was "downloading" although nothing downloaded

    assert c.post(f"/api/jobs/{second}/cancel", headers=h).status_code == 200
    gate.set()
    _wait(c, h, first, "completed")
    time.sleep(0.2)
    assert _status(c, h, second) == "cancelled"  # used to start anyway once the worker was free


def test_finished_jobs_reject_pause_resume_cancel(env):
    c, h, gate, started = env
    gate.set()
    jid = c.post("/api/download", json={"url": URL}, headers=h).json()["job"]["id"]
    _wait(c, h, jid, "completed")
    for action in ("pause", "resume", "cancel"):
        assert c.post(f"/api/jobs/{jid}/{action}", headers=h).status_code == 409
    assert _status(c, h, jid) == "completed"


def test_interrupted_jobs_are_failed_on_startup(tmp_path: Path):
    from savekit_service.jobs import JobManager

    db = Database(tmp_path / "s.db")
    db.create_job(job_id="a", url=URL, platform="youtube", title="t", options={})
    db.update_job("a", status="downloading")
    db.create_job(job_id="b", url=URL, platform="youtube", title="t", options={})
    db.update_job("b", status="completed")
    assert db.fail_interrupted_jobs("yarım") == 1
    assert db.get_job("a")["status"] == "failed" and db.get_job("a")["error"] == "yarım"
    assert db.get_job("b")["status"] == "completed"
    assert JobManager  # imported fine
