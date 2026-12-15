from __future__ import annotations

import errno
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import (
    ActiveHoursSettings,
    BandwidthRule,
    QuietHoursSettings,
    ServiceConfig,
    UserSettings,
)
from savekit_service.db import Database
from savekit_service.engines.errors import (
    DomainCircuitBreaker,
    classify_error,
    compute_backoff_seconds,
)
from savekit_service.engines.ytdlp_engine import (
    AuthRequiredError,
    DownloadCancelledError,
    ExtractorOutdatedError,
)
from savekit_service.scheduler import QueueScheduler, evaluate_schedule_policy, is_time_in_window
from savekit_service.trash import send_to_trash


# ── F14.2: Error classifier (30+ real error strings) ───────────────────────


@pytest.mark.parametrize(
    ("exc", "url", "expected"),
    [
        # network
        (ConnectionError("Connection aborted"), "https://youtube.com/watch?v=1", "network"),
        (TimeoutError("Read timed out"), "https://youtube.com/watch?v=1", "network"),
        (RuntimeError("Unable to download webpage: <urlopen error timed out>"), "https://vimeo.com/1", "network"),
        (RuntimeError("Connection reset by peer"), "https://x.com/u/status/1", "network"),
        (RuntimeError("SSL: UNEXPECTED_EOF_WHILE_READING"), "https://tiktok.com/@a/video/1", "network"),
        (RuntimeError("Temporary failure in name resolution"), "https://reddit.com/r/a/1", "network"),
        (RuntimeError("RemoteDisconnected: Remote end closed connection"), "https://soundcloud.com/a/b", "network"),
        (RuntimeError("ChunkedEncodingError: Incomplete read"), "https://twitch.tv/videos/1", "network"),
        (RuntimeError("getaddrinfo failed"), "https://youtube.com/watch?v=2", "network"),
        # rate_limited
        (RuntimeError("HTTP Error 429: Too Many Requests"), "https://instagram.com/p/1", "rate_limited"),
        (RuntimeError("ERROR: [youtube] Sign in to confirm you're not a bot"), "https://youtube.com/watch?v=1", "rate_limited"),
        (RuntimeError("ERROR: Sign in to confirm you’re not a bot. This helps protect our community."), "https://youtube.com/watch?v=2", "rate_limited"),
        (RuntimeError("Rate limit exceeded, please try again later"), "https://x.com/a/status/1", "rate_limited"),
        (RuntimeError("Request was throttled (429)"), "https://tiktok.com/@u/video/1", "rate_limited"),
        # server
        (RuntimeError("HTTP Error 500: Internal Server Error"), "https://youtube.com/watch?v=1", "server"),
        (RuntimeError("HTTP Error 502: Bad Gateway"), "https://vimeo.com/1", "server"),
        (RuntimeError("HTTP Error 503: Service Unavailable"), "https://reddit.com/r/a/1", "server"),
        (RuntimeError("HTTP Error 504: Gateway Timeout"), "https://twitch.tv/videos/1", "server"),
        # auth
        (AuthRequiredError("Login required", "login_required", "instagram.com"), "https://instagram.com/p/1", "auth"),
        (RuntimeError("Sign in to confirm your age"), "https://youtube.com/watch?v=1", "auth"),
        (RuntimeError("This video is members-only"), "https://youtube.com/watch?v=1", "auth"),
        (RuntimeError("HTTP Error 401: Unauthorized"), "https://vimeo.com/1", "auth"),
        (RuntimeError("HTTP Error 403: Forbidden"), "https://instagram.com/p/1", "auth"),
        (RuntimeError("Must be logged in to view this story"), "https://instagram.com/stories/a/1", "auth"),
        # not_found
        (RuntimeError("HTTP Error 404: Not Found"), "https://youtube.com/watch?v=1", "not_found"),
        (RuntimeError("ERROR: Video unavailable"), "https://youtube.com/watch?v=1", "not_found"),
        (RuntimeError("This video has been removed by the uploader"), "https://youtube.com/watch?v=1", "not_found"),
        (RuntimeError("This tweet was deleted"), "https://x.com/u/status/1", "not_found"),
        (RuntimeError("The account associated with this video has been terminated"), "https://youtube.com/watch?v=1", "not_found"),
        # geo
        (RuntimeError("The uploader has not made this video available in your country"), "https://youtube.com/watch?v=1", "geo"),
        (RuntimeError("This content is geo-restricted"), "https://dailymotion.com/video/1", "geo"),
        (RuntimeError("Unavailable in your region"), "https://bbc.co.uk/1", "geo"),
        # extractor_outdated
        (ExtractorOutdatedError("nsig extraction failed"), "https://youtube.com/watch?v=1", "extractor_outdated"),
        (RuntimeError("Unable to extract player JS signature"), "https://youtube.com/watch?v=1", "extractor_outdated"),
        (RuntimeError("HTTP Error 403: Forbidden"), "https://youtube.com/watch?v=1", "extractor_outdated"),
        # disk_full
        (OSError(errno.ENOSPC, "No space left on device"), "https://youtube.com/watch?v=1", "disk_full"),
        (RuntimeError("Disk dolu: yazma durduruldu"), "https://youtube.com/watch?v=1", "disk_full"),
        # cancelled
        (DownloadCancelledError("İptal edildi"), "https://youtube.com/watch?v=1", "cancelled"),
        # unknown
        (RuntimeError("Something completely unexpected happened"), "https://example.com/v", "unknown"),
    ],
)
def test_classify_error_matrix(exc: BaseException, url: str, expected: str):
    category, _ = classify_error(exc, url)
    assert category == expected


def test_backoff_and_domain_circuit_breaker():
    assert compute_backoff_seconds(1, base_sec=5.0, max_sec=300.0, rng=lambda: 0.5) == 5.0
    assert compute_backoff_seconds(2, base_sec=5.0, max_sec=300.0, rng=lambda: 0.5) == 10.0
    assert compute_backoff_seconds(3, base_sec=5.0, max_sec=300.0, rng=lambda: 0.0) == 15.0
    assert compute_backoff_seconds(10, base_sec=5.0, max_sec=60.0, rng=lambda: 1.0) == 60.0

    now = [1000.0]
    cb = DomainCircuitBreaker(threshold=3, cooldown_sec=120.0, clock=lambda: now[0])
    assert cb.record_rate_limit("instagram.com") is None
    assert cb.record_rate_limit("instagram.com") is None
    tripped = cb.record_rate_limit("instagram.com")
    assert tripped is not None
    assert tripped["domain"] == "instagram.com"
    assert tripped["active"] is True
    assert cb.remaining_seconds("instagram.com") == pytest.approx(120.0)
    assert len(cb.active_cooldowns()) == 1

    now[0] += 121.0
    assert cb.remaining_seconds("instagram.com") == 0.0
    assert cb.active_cooldowns() == []


# ── F14.1: Priority & Move to Top ──────────────────────────────────────────


def test_move_last_job_to_top_starts_next(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(tmp_path / "dl"))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    gate = threading.Event()
    first_started = threading.Event()
    start_order: list[str] = []
    lock = threading.Lock()

    def runner(**kw):
        url = kw["url"]
        with lock:
            start_order.append(url)
            is_first = len(start_order) == 1
        if is_first:
            first_started.set()
            gate.wait(5)
        out = Path(kw["download_root"]) / f"{len(start_order)}.mp4"
        out.write_bytes(b"ok")
        return {"engine": "mock", "title": url, "files": [str(out)], "outputPath": str(out)}

    app.state.jobs.engine_runner = runner
    app.state.jobs.set_max_concurrent(1)

    with TestClient(app) as c:
        j1 = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=111"}).json()["job"]["id"]
        assert first_started.wait(3)
        j2 = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=222"}).json()["job"]["id"]
        j3 = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=333"}).json()["job"]["id"]
        j4 = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=444"}).json()["job"]["id"]

        # Move j4 (last) to top -> it must start immediately after j1 finishes
        mv = c.post(f"/api/jobs/{j4}/move", headers=headers, json={"position": "top"})
        assert mv.status_code == 200
        gate.set()

        deadline = time.monotonic() + 5
        while len(start_order) < 4 and time.monotonic() < deadline:
            time.sleep(0.03)

    assert start_order[0].endswith("111")
    assert start_order[1].endswith("444")
    assert {j1, j2, j3, j4}


# ── F14.7: Per-domain concurrency ──────────────────────────────────────────


def test_per_domain_concurrency_caps_instagram_to_one(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(tmp_path / "dl"))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    active_insta = 0
    max_insta = 0
    active_total = 0
    max_total = 0
    lock = threading.Lock()
    gate = threading.Event()
    two_running = threading.Event()

    def runner(**kw):
        nonlocal active_insta, max_insta, active_total, max_total
        is_insta = "instagram.com" in kw["url"]
        with lock:
            active_total += 1
            max_total = max(max_total, active_total)
            if is_insta:
                active_insta += 1
                max_insta = max(max_insta, active_insta)
            if active_total >= 2:
                two_running.set()
        gate.wait(2)
        with lock:
            active_total -= 1
            if is_insta:
                active_insta -= 1
        out = Path(kw["download_root"]) / "m.mp4"
        out.write_bytes(b"ok")
        return {"engine": "mock", "title": "m", "files": [str(out)], "outputPath": str(out)}

    app.state.jobs.engine_runner = runner
    with TestClient(app) as c:
        c.post("/api/download", headers=headers, json={"url": "https://www.instagram.com/reel/aaa/"})
        c.post("/api/download", headers=headers, json={"url": "https://www.instagram.com/reel/bbb/"})
        c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=ccc"})
        # 1 Instagram + 1 YouTube run in parallel, second Instagram waits
        assert two_running.wait(3)
        assert max_insta == 1
        assert max_total == 2
        gate.set()


# ── F14.2: Smart retry in JobManager ───────────────────────────────────────


def test_smart_retry_recovers_network_and_does_not_retry_not_found(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(tmp_path / "dl"))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    calls: dict[str, int] = {}

    def runner(**kw):
        url = kw["url"]
        calls[url] = calls.get(url, 0) + 1
        if "flaky" in url and calls[url] == 1:
            raise ConnectionError("Connection reset by peer")
        if "missing" in url:
            raise RuntimeError("HTTP Error 404: Not Found")
        out = Path(kw["download_root"]) / "ok.mp4"
        out.write_bytes(b"ok")
        return {"engine": "mock", "title": "ok", "files": [str(out)], "outputPath": str(out)}

    app.state.jobs.engine_runner = runner
    with TestClient(app) as c:
        # Fast backoff for test
        c.patch("/api/settings", headers=headers, json={"retry": {"maxAttempts": 2, "backoffBaseSec": 0.1, "backoffMaxSec": 1.0}})
        flaky_id = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=flaky"}).json()["job"]["id"]
        miss_id = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=missing"}).json()["job"]["id"]

        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            jobs_map = {j["id"]: j for j in c.get("/api/jobs", headers=headers).json()["jobs"]}
            if jobs_map[flaky_id]["status"] == "completed" and jobs_map[miss_id]["status"] == "failed":
                break
            time.sleep(0.04)

        jobs_map = {j["id"]: j for j in c.get("/api/jobs", headers=headers).json()["jobs"]}
        assert jobs_map[flaky_id]["status"] == "completed"
        assert jobs_map[flaky_id]["attempts"] == 1
        assert jobs_map[miss_id]["status"] == "failed"
        assert jobs_map[miss_id]["attempts"] == 0
        assert jobs_map[miss_id]["errorCategory"] == "not_found"
        assert calls["https://www.youtube.com/watch?v=missing"] == 1


# ── F14.3: Startup resume vs needs_auth ────────────────────────────────────


def test_startup_resumes_interrupted_and_marks_cookie_jobs_needs_auth(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(tmp_path / "dl"))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")

    # Seed DB before JobManager starts
    db = Database(cfg.db_path)
    db.create_job(job_id="j_resume", url="https://www.youtube.com/watch?v=res", platform="youtube", title="Res", options={})
    db.update_job("j_resume", status="downloading")
    db.create_job(job_id="j_paused", url="https://www.youtube.com/watch?v=pau", platform="youtube", title="Pau", options={})
    db.update_job("j_paused", status="paused")
    db.create_job(
        job_id="j_cookie",
        url="https://www.instagram.com/reel/priv/",
        platform="instagram",
        title="Priv",
        options={},
        requires_cookies=True,
    )
    db.update_job("j_cookie", status="downloading")

    app = create_app(cfg)
    # Pause global so j_resume stays queued for inspection
    app.state.jobs.pause_all()
    assert app.state.db.get_job("j_cookie")["status"] == "needs_auth"
    assert app.state.db.get_job("j_paused")["status"] == "paused"
    assert app.state.db.get_job("j_resume")["status"] in ("queued", "downloading", "paused")
    app.state.jobs.shutdown()


# ── F14.4: Scheduler, quiet hours, bandwidth schedule ──────────────────────


def test_scheduler_windows_and_policies():
    # Overnight window 23:00 - 07:00
    assert is_time_in_window(datetime(2026, 12, 15, 23, 30).time(), "23:00", "07:00") is True
    assert is_time_in_window(datetime(2026, 12, 15, 3, 0).time(), "23:00", "07:00") is True
    assert is_time_in_window(datetime(2026, 12, 15, 12, 0).time(), "23:00", "07:00") is False

    settings = UserSettings(
        rateLimitBps=5_000_000,
        quietHours=QuietHoursSettings(enabled=True, start="01:00", end="07:00", mode="pause"),
        activeHours=ActiveHoursSettings(enabled=False),
        bandwidthSchedule=[
            BandwidthRule(enabled=True, days=[0, 1, 2, 3, 4], start="09:00", end="18:00", limitBps=2_000_000)
        ],
    )
    # Tuesday 03:00 -> paused by quietHours
    p_night = evaluate_schedule_policy(settings, datetime(2026, 12, 15, 3, 0))
    assert p_night.paused is True

    # Tuesday 11:00 -> active, bandwidthSchedule caps at 2 MB/s (< 5 MB/s)
    p_work = evaluate_schedule_policy(settings, datetime(2026, 12, 15, 11, 0))
    assert p_work.paused is False
    assert p_work.effective_limit_bps == 2_000_000

    # Saturday 11:00 -> weekend, uses global 5 MB/s
    p_weekend = evaluate_schedule_policy(settings, datetime(2026, 12, 19, 11, 0))
    assert p_weekend.paused is False
    assert p_weekend.effective_limit_bps == 5_000_000


def test_scheduled_job_waits_until_tick_or_start_now(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(tmp_path / "dl"))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    ran: list[str] = []

    def runner(**kw):
        ran.append(kw["url"])
        out = Path(kw["download_root"]) / "s.mp4"
        out.write_bytes(b"ok")
        return {"engine": "mock", "title": "s", "files": [str(out)], "outputPath": str(out)}

    app.state.jobs.engine_runner = runner
    future = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    with TestClient(app) as c:
        r = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=fut1", "scheduledAt": future})
        assert r.status_code == 202
        assert r.json()["job"]["id"]
        assert r.json()["job"]["status"] == "scheduled"
        time.sleep(0.1)
        assert ran == []

        # Fake clock jumps 3 hours forward via QueueScheduler
        sched = QueueScheduler(
            get_settings=app.state.db.get_settings,
            jobs=app.state.jobs,
            now_fn=lambda: datetime.now(timezone.utc) + timedelta(hours=3),
        )
        res = sched.tick()
        assert res["releasedScheduled"] == 1

        deadline = time.monotonic() + 3
        while not ran and time.monotonic() < deadline:
            time.sleep(0.03)
        assert ran == ["https://www.youtube.com/watch?v=fut1"]


# ── F14.5: Live rate limit change ──────────────────────────────────────────


def test_live_rate_limit_restarts_running_job_with_new_limit(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(tmp_path / "dl"))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    seen_limits: list[int | None] = []
    first_running = threading.Event()

    def runner(**kw):
        seen_limits.append(kw["rate_limit_bps"])
        cancel_ev = kw["cancel_event"]
        if len(seen_limits) == 1:
            first_running.set()
            # Wait until live rate-limit triggers cancel
            if cancel_ev.wait(3):
                raise DownloadCancelledError("restarting for rate limit")
        out = Path(kw["download_root"]) / "rl.mp4"
        out.write_bytes(b"ok")
        return {"engine": "mock", "title": "rl", "files": [str(out)], "outputPath": str(out)}

    app.state.jobs.engine_runner = runner
    with TestClient(app) as c:
        jid = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=rl1"}).json()["job"]["id"]
        assert first_running.wait(3)
        upd = c.post(f"/api/jobs/{jid}/rate-limit", headers=headers, json={"bps": 256_000})
        assert upd.status_code == 200

        deadline = time.monotonic() + 5
        while len(seen_limits) < 2 and time.monotonic() < deadline:
            time.sleep(0.03)

    assert seen_limits == [None, 256_000]


# ── F14.6 & F14.8: Bulk actions, clear, and delete with Recycle Bin ────────


def test_bulk_actions_clear_and_delete_files_to_trash(tmp_path: Path, monkeypatch):
    dl_dir = tmp_path / "dl"
    trash_dir = tmp_path / "trash"
    dl_dir.mkdir()
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl_dir))
    monkeypatch.setenv("SAVEKIT_TRASH_DIR", str(trash_dir))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")

    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    # Path traversal / outside-root protection
    outside = tmp_path / "secret.txt"
    outside.write_text("keep", encoding="utf-8")
    with pytest.raises(PermissionError):
        send_to_trash(outside, dl_dir)
    assert outside.exists()

    # Seed completed jobs with real files inside download_root
    f1 = dl_dir / "clip1.mp4"
    f2 = dl_dir / "clip2.mp4"
    f1.write_bytes(b"data1")
    f2.write_bytes(b"data2")

    app.state.db.create_job(job_id="j1", url="https://youtube.com/watch?v=1", platform="youtube", title="1", options={})
    app.state.db.update_job("j1", status="completed", outputPath=str(f1), outputFiles=[str(f1)])
    app.state.db.create_job(job_id="j2", url="https://youtube.com/watch?v=2", platform="youtube", title="2", options={})
    app.state.db.update_job("j2", status="completed", outputPath=str(f2), outputFiles=[str(f2)])
    app.state.db.create_job(job_id="j3", url="https://youtube.com/watch?v=3", platform="youtube", title="3", options={})
    app.state.db.update_job("j3", status="failed", error="err")

    with TestClient(app) as c:
        # DELETE with deleteFiles=true moves file to trash (not permanent unlink)
        d1 = c.delete("/api/jobs/j1?deleteFiles=true", headers=headers)
        assert d1.status_code == 200
        assert not f1.exists()
        assert (trash_dir / "clip1.mp4").exists()

        # Bulk action with partial failure (missing id)
        bulk = c.post(
            "/api/jobs/bulk",
            headers=headers,
            json={"ids": ["j2", "does_not_exist"], "action": "delete_with_files"},
        )
        assert bulk.status_code == 200
        body = bulk.json()
        assert body["succeeded"] == 1
        assert body["failed"] == 1
        assert not f2.exists()
        assert (trash_dir / "clip2.mp4").exists()

        # Clear failed jobs
        clr = c.post("/api/jobs/clear", headers=headers, json={"status": "failed"})
        assert clr.status_code == 200
        assert clr.json()["deleted"] == 1
