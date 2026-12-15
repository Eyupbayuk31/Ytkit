from __future__ import annotations

import errno
import time
from collections import namedtuple
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.security import validate_public_url

DiskUsage = namedtuple("DiskUsage", ["total", "used", "free"])


@pytest.fixture()
def hardened_client(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48794)
    app = create_app(cfg)
    settings = app.state.db.get_settings()
    settings.downloadDir = str(tmp_path / "downloads")
    app.state.db.save_settings(settings)
    with TestClient(app) as c:
        yield c, cfg, app


def test_all_protected_endpoints_reject_missing_token(hardened_client):
    c, _, _ = hardened_client
    protected = [
        ("GET", "/api/jobs"),
        ("GET", "/api/settings"),
        ("GET", "/api/permissions"),
        ("GET", "/api/logs"),
        ("GET", "/api/updates/status"),
        ("GET", "/api/archive"),
        ("POST", "/api/info"),
        ("POST", "/api/download"),
        ("POST", "/api/cookies"),
        ("POST", "/api/pair/code"),
        ("POST", "/api/adapters/report"),
    ]
    for method, path in protected:
        resp = c.request(method, path, json={} if method == "POST" else None)
        assert resp.status_code == 401, f"{method} {path} should require token"


def test_cors_strict_allowlist(hardened_client):
    c, _, _ = hardened_client
    for allowed in [
        "chrome-extension://" + "b" * 32,
        "moz-extension://12345678-1234-1234-1234-123456789abc",
        "http://127.0.0.1:48721",
    ]:
        r = c.options("/api/health", headers={"Origin": allowed, "Access-Control-Request-Method": "GET"})
        assert r.headers.get("access-control-allow-origin") == allowed

    for blocked in [
        "https://attacker.example",
        "http://localhost:3000",
        "http://192.168.1.50:48721",
        "null",
    ]:
        r = c.options("/api/health", headers={"Origin": blocked, "Access-Control-Request-Method": "GET"})
        assert r.headers.get("access-control-allow-origin") is None


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://172.16.0.1/internal",
        "http://[::ffff:127.0.0.1]/admin",
        "http://0.0.0.0/",
        "http://service.local/secret",
        "javascript:alert(1)",
    ],
)
def test_ssrf_hardening_extra_vectors(bad_url: str):
    with pytest.raises(ValueError):
        validate_public_url(bad_url, resolve_dns=False)


def test_disk_full_preflight_and_mid_download_enospc(hardened_client, monkeypatch):
    c, cfg, app = hardened_client
    headers = {"X-SaveKit-Token": cfg.token}

    # Preflight low disk space -> fails cleanly with stage=disk_full
    monkeypatch.setattr("savekit_service.jobs.shutil.disk_usage", lambda p: DiskUsage(1000, 999, 1024))
    r1 = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=jNQXAC9IVRw"})
    j1_id = r1.json()["job"]["id"]
    for _ in range(30):
        j1 = app.state.db.get_job(j1_id)
        if j1 and j1["status"] == "failed":
            break
        time.sleep(0.05)
    assert j1["stage"] == "disk_full"
    assert "Disk dolu" in j1["error"]

    # Mid-download ENOSPC
    monkeypatch.setattr("savekit_service.jobs.shutil.disk_usage", lambda p: DiskUsage(10**11, 10**9, 10**10))

    def enospc_runner(**kwargs):
        raise OSError(errno.ENOSPC, "No space left on device")

    app.state.jobs.engine_runner = enospc_runner
    r2 = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=jNQXAC9IVRw"})
    j2_id = r2.json()["job"]["id"]
    for _ in range(30):
        j2 = app.state.db.get_job(j2_id)
        if j2 and j2["status"] == "failed":
            break
        time.sleep(0.05)
    assert j2["stage"] == "disk_full"


def test_network_disconnect_and_retry_recovery(hardened_client):
    c, cfg, app = hardened_client
    headers = {"X-SaveKit-Token": cfg.token}
    attempts = {"n": 0}

    def flaky_net(**kwargs):
        attempts["n"] += 1
        if attempts["n"] == 1:
            raise ConnectionError("Network is unreachable")
        out = kwargs["download_root"] / "after_reconnect.mp4"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"RECOVERED")
        return {
            "engine": "yt-dlp",
            "engineAttempts": [{"engine": "yt-dlp", "ok": True, "error": None}],
            "platform": "youtube",
            "title": "Recovered Video",
            "uploader": "Ch",
            "files": [str(out)],
            "outputPath": str(out),
        }

    # Disable automatic retry here to exercise manual retry recovery on network_error
    c.patch("/api/settings", headers=headers, json={"retry": {"maxAttempts": 0}})
    app.state.jobs.engine_runner = flaky_net
    r1 = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=jNQXAC9IVRw"})
    j1_id = r1.json()["job"]["id"]
    for _ in range(30):
        j1 = app.state.db.get_job(j1_id)
        if j1 and j1["status"] == "failed":
            break
        time.sleep(0.05)
    assert j1["stage"] == "network_error"

    # Retry succeeds once network is back
    r2 = c.post(f"/api/jobs/{j1_id}/retry", headers=headers)
    j2_id = r2.json()["job"]["id"]
    for _ in range(30):
        j2 = app.state.db.get_job(j2_id)
        if j2 and j2["status"] == "completed":
            break
        time.sleep(0.05)
    assert j2["status"] == "completed"


def test_profile_rate_limit_delay_and_speed_cap_propagated(hardened_client):
    c, cfg, app = hardened_client
    headers = {"X-SaveKit-Token": cfg.token}
    settings = app.state.db.get_settings()
    settings.profileRateLimitDelaySec = 2.5
    settings.rateLimitBps = 512 * 1024
    app.state.db.save_settings(settings)

    seen = {}

    def capture(**kwargs):
        seen.update(kwargs)
        out = kwargs["download_root"] / "ok.mp4"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"OK")
        return {"engine": "yt-dlp", "platform": "tiktok", "title": "Profile", "files": [str(out)], "outputPath": str(out)}

    app.state.jobs.engine_runner = capture
    r = c.post(
        "/api/download",
        headers=headers,
        json={"url": "https://www.tiktok.com/@creator", "options": {"playlistRange": "1-5"}},
    )
    jid = r.json()["job"]["id"]
    for _ in range(30):
        j = app.state.db.get_job(jid)
        if j and j["status"] == "completed":
            break
        time.sleep(0.05)
    assert seen["profile_delay_sec"] == 2.5
    assert seen["rate_limit_bps"] == 512 * 1024


def test_broken_adapter_report_persisted_and_broadcast(hardened_client):
    c, cfg, _ = hardened_client
    headers = {"X-SaveKit-Token": cfg.token}
    with c.websocket_connect(f"/ws?token={cfg.token}") as ws:
        assert ws.receive_json()["type"] == "connected"
        r = c.post(
            "/api/adapters/report",
            headers=headers,
            json={"platform": "tiktok", "status": "degraded", "url": "https://www.tiktok.com/foryou", "reason": "Seçici değişti"},
        )
        assert r.status_code == 200
        ev = ws.receive_json()
        assert ev["type"] == "adapter.warning"
        assert ev["platform"] == "tiktok"

    settings_resp = c.get("/api/settings", headers=headers).json()
    assert any(a["platform"] == "tiktok" and a["status"] == "degraded" for a in settings_resp["adapters"])
