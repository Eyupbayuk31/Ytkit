from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.engines.ytdlp_engine import AuthRequiredError, ExtractorOutdatedError
from savekit_service.models import DownloadRequest, MediaInfoResponse
from savekit_service.single_instance import SingleInstanceLock
from savekit_service.winproc import run_tree


class FakePip:
    """Stands in for run_tree: answers pip's dry-run report, downloads and installs without a network."""

    def __init__(self, new: dict[str, str], *, on: dict[str, Any] | None = None) -> None:
        self.new = new
        self.on = on or {}
        self.steps: list[str] = []
        self.commands: list[list[str]] = []

    def __call__(self, cmd: list[str], timeout: float, cancel: Any = None) -> subprocess.CompletedProcess[str]:
        args = cmd[3:]
        step = "check" if "--dry-run" in args else args[0]
        self.steps.append(step)
        self.commands.append(args)
        if step in self.on:
            self.on[step]()
        out = ""
        if step == "check":
            out = json.dumps({"install": [{"metadata": {"name": n, "version": v}} for n, v in self.new.items()]})
        elif step == "download":
            for pin in (a for a in args if "==" in a):
                (Path(args[args.index("--dest") + 1]) / f"{pin.replace('==', '-')}-py3-none-any.whl").write_bytes(b"x")
        return subprocess.CompletedProcess(cmd, 0, out, "")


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
    monkeypatch.setattr("savekit_service.updater.run_tree", FakePip({"deno": "2.9.10"}))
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


@pytest.fixture()
def engines(f5_client, monkeypatch):
    """The app's updater with everything outside pip faked, and a recorder for "may downloads start?"."""
    c, cfg, app = f5_client
    updater = app.state.updater
    monkeypatch.setattr(updater, "run_smoke_test", lambda: (True, None))
    monkeypatch.setattr(updater, "snapshot_versions", lambda: {"deno": "2.9.9 (stable)"})
    monkeypatch.setattr("savekit_service.updater.IDLE_POLL_SEC", 0.01)

    def use(new: dict[str, str], **on: Any) -> FakePip:
        pip = FakePip(new, on=on)
        monkeypatch.setattr("savekit_service.updater.run_tree", pip)
        return pip

    return updater, use, app


def test_queue_is_held_only_while_installing(engines):
    updater, use, _app = engines
    held: dict[str, bool] = {}
    pip = use(
        {"deno": "2.9.10"},
        check=lambda: held.update(check=updater.is_updating),
        download=lambda: held.update(download=updater.is_updating),
        install=lambda: held.update(install=updater.is_updating),
    )

    assert updater.update_engines(background=True)["ok"] is True
    assert pip.steps == ["check", "download", "install"]
    assert held == {"check": False, "download": False, "install": True}
    assert updater.is_updating is False
    assert updater.is_python_due() is False


def test_nothing_new_never_holds_the_queue(engines, monkeypatch):
    updater, use, _app = engines
    pip = use({})
    monkeypatch.setattr(updater, "_hold_queue", lambda on: pytest.fail("queue was held"))

    assert updater.update_engines(background=True)["ok"] is True
    assert pip.steps == ["check"]
    assert updater.is_python_due() is False


def test_nightly_uses_prereleases_for_ytdlp_only(engines):
    updater, use, _app = engines
    pip = use({})
    updater.update_engines(channel="nightly")
    with_pre = [args for args in pip.commands if "--pre" in args]
    assert len(pip.commands) == 2 and len(with_pre) == 1
    assert "deno" not in with_pre[0] and "gallery-dl" not in with_pre[0]


def test_automatic_update_waits_for_running_downloads(engines, monkeypatch):
    updater, use, _app = engines
    running = {"n": 1}
    updater._running_jobs = lambda: running["n"]
    pip = use({"deno": "2.9.10"}, install=lambda: seen.append(running["n"]))
    seen: list[int] = []

    thread = updater.start_background_update()
    time.sleep(0.15)
    assert "install" not in pip.steps
    assert updater.is_updating is False
    running["n"] = 0
    thread.join(5)
    assert seen == [0]

    # Never a quiet moment: postponed, which is not a failure.
    running["n"] = 1
    monkeypatch.setattr("savekit_service.updater.IDLE_WAIT_SEC", 0.05)
    assert updater.update_engines(background=True)["deferred"] is True
    assert updater.may_retry_now() is True
    # Started by hand: installs right away, as before.
    assert updater.update_engines()["ok"] is True


def test_failing_download_makes_a_waiting_update_install_now(engines):
    updater, use, _app = engines
    updater._running_jobs = lambda: 1  # the job asking for the update is itself running
    pip = use({"yt-dlp": "2027.1.1"})
    thread = updater.start_background_update()
    while "download" not in pip.steps:
        time.sleep(0.01)
    assert updater.quick_auto_update_for_retry() is True
    thread.join(5)
    assert pip.steps == ["check", "download", "install"]


def test_failed_automatic_updates_are_spaced_out(engines):
    updater, use, _app = engines

    def broken() -> None:
        raise subprocess.TimeoutExpired("pip", 1800)

    use({"deno": "2.9.10"}, download=broken)
    waits = []
    for _ in range(4):
        res = updater.update_engines(background=True)
        assert res["ok"] is False and res["rolledBack"] is False  # nothing had been replaced yet
        nxt = datetime.fromisoformat(updater.get_status()["nextAttemptAt"])
        waits.append(round((nxt - datetime.now(timezone.utc)) / timedelta(hours=1)))
    assert waits == [1, 3, 12, 12]
    assert updater.may_retry_now() is False
    assert "30 dakikada" in updater.get_status()["lastError"]

    use({"deno": "2.9.10"})
    assert updater.update_engines()["ok"] is True  # by hand: not held back, and it clears the wait
    assert updater.may_retry_now() is True


def test_waiting_note_on_jobs_is_removed_after_the_update(engines, tmp_path: Path):
    _updater, _use, app = engines
    jobs = app.state.jobs
    jobs._is_updating = lambda: busy["on"]
    busy = {"on": True}
    gate = threading.Event()

    def runner(**kwargs: Any) -> dict[str, Any]:
        gate.wait(5)
        out = kwargs["download_root"] / "a.mp4"
        out.write_bytes(b"x")
        return {"engine": "yt-dlp", "files": [str(out)], "outputPath": str(out)}

    jobs.engine_runner = runner
    settings = app.state.db.get_settings()
    settings.downloadDir = str(tmp_path / "dl")
    settings.maxConcurrent = 1
    app.state.db.save_settings(settings)
    ids = [jobs.enqueue(DownloadRequest(url=f"https://example.com/{i}.mp4"))["id"] for i in range(2)]
    stages = lambda: [app.state.db.get_job(i)["stage"] for i in ids]  # noqa: E731
    assert stages() == ["waiting_update", "waiting_update"]

    busy["on"] = False
    jobs._dispatch()
    assert stages()[1] == "queued"
    gate.set()


def test_timeout_ends_the_whole_process_tree(tmp_path: Path):
    mark = tmp_path / "alive"
    child = f"import time,pathlib; time.sleep(1.5); pathlib.Path({str(mark)!r}).write_text('x')"
    parent = f"import subprocess,sys; subprocess.run([sys.executable, '-c', {child!r}])"
    started = time.monotonic()
    with pytest.raises(subprocess.TimeoutExpired):
        run_tree([sys.executable, "-c", parent], 0.6)
    assert time.monotonic() - started < 5
    time.sleep(1.6)
    assert not mark.exists()

    cancel = threading.Event()
    cancel.set()
    with pytest.raises(InterruptedError):
        run_tree([sys.executable, "-c", "import time; time.sleep(9)"], 30, cancel)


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
