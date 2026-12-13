from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.engines.ytdlp_engine import AuthRequiredError


@pytest.fixture()
def cookie_client(tmp_path: Path):
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48797)
    app = create_app(cfg)
    settings = app.state.db.get_settings()
    settings.downloadDir = str(tmp_path / "downloads")
    app.state.db.save_settings(settings)

    seen_cookie_files: list[tuple[Path, str]] = []

    def auth_aware_runner(**kwargs):
        cookiefile: Path | None = kwargs.get("cookiefile")
        download_root: Path = kwargs["download_root"]
        download_root.mkdir(parents=True, exist_ok=True)
        if cookiefile is None:
            raise AuthRequiredError("Login required for instagram.com", reason="login_required", domain="instagram.com")
        text = cookiefile.read_text(encoding="utf-8")
        seen_cookie_files.append((cookiefile, text))
        if "sessionid\tSECRET_SESSION_VALUE" not in text:
            raise AuthRequiredError("Missing sessionid", reason="login_required", domain="instagram.com")
        out = download_root / "private_reel.mp4"
        out.write_bytes(b"PRIVATE_VIDEO")
        return {
            "engine": "yt-dlp",
            "engineAttempts": [{"engine": "yt-dlp", "ok": True, "error": None}],
            "platform": "instagram",
            "title": "Private Reel",
            "uploader": "friend",
            "files": [str(out)],
            "outputPath": str(out),
        }

    app.state.jobs.engine_runner = auth_aware_runner
    with TestClient(app) as c:
        yield c, cfg, seen_cookie_files


def test_cookie_scoped_upload_download_and_secure_cleanup(cookie_client):
    c, cfg, seen_cookie_files = cookie_client
    headers = {"X-SaveKit-Token": cfg.token}

    # 1. Without cookies -> fails with auth_required
    r_fail = c.post(
        "/api/download",
        headers=headers,
        json={"url": "https://www.instagram.com/reel/abc123/"},
    )
    assert r_fail.status_code == 202
    fail_id = r_fail.json()["job"]["id"]
    for _ in range(40):
        jobs = c.get("/api/jobs", headers=headers).json()["jobs"]
        j = next(x for x in jobs if x["id"] == fail_id)
        if j["status"] == "failed":
            assert j["stage"] == "auth_required"
            break
        time.sleep(0.05)

    # 2. Upload cookies (including a foreign domain cookie that MUST be stripped)
    ck_resp = c.post(
        "/api/cookies",
        headers=headers,
        json={
            "domain": "instagram.com",
            "cookies": [
                {"domain": ".instagram.com", "path": "/", "secure": True, "name": "sessionid", "value": "SECRET_SESSION_VALUE"},
                {"domain": ".google.com", "path": "/", "secure": True, "name": "SID", "value": "SHOULD_NOT_LEAK"},
            ],
        },
    )
    assert ck_resp.status_code == 200
    ref = ck_resp.json()["cookiesRef"]

    # 3. Retry download with cookiesRef -> succeeds
    r_ok = c.post(
        "/api/download",
        headers=headers,
        json={"url": "https://www.instagram.com/reel/abc123/", "cookiesRef": ref},
    )
    assert r_ok.status_code == 202
    ok_id = r_ok.json()["job"]["id"]

    for _ in range(40):
        jobs = c.get("/api/jobs", headers=headers).json()["jobs"]
        j = next(x for x in jobs if x["id"] == ok_id)
        if j["status"] == "completed":
            break
        time.sleep(0.05)

    assert j["status"] == "completed"
    assert len(seen_cookie_files) == 1
    cookie_path, content = seen_cookie_files[0]

    # Foreign cookie stripped, temp file deleted after completion, and secret never logged
    assert "SHOULD_NOT_LEAK" not in content
    assert not cookie_path.exists()
    logs = "\n".join(c.get("/api/logs", headers=headers).json()["lines"])
    assert "SECRET_SESSION_VALUE" not in logs


def test_site_permissions_crud_and_revoke_all(cookie_client):
    c, cfg, _ = cookie_client
    headers = {"X-SaveKit-Token": cfg.token}

    r1 = c.put("/api/permissions/instagram.com", headers=headers, json={"policy": "always"})
    assert r1.status_code == 200
    r2 = c.put("/api/permissions/x.com", headers=headers, json={"policy": "deny"})
    assert r2.status_code == 200

    perms = c.get("/api/permissions", headers=headers).json()["permissions"]
    assert {p["domain"]: p["policy"] for p in perms} == {"instagram.com": "always", "x.com": "deny"}

    assert c.delete("/api/permissions/x.com", headers=headers).status_code == 200
    perms2 = c.get("/api/permissions", headers=headers).json()["permissions"]
    assert len(perms2) == 1

    # Revoke all
    assert c.delete("/api/permissions", headers=headers).status_code == 200
    assert c.get("/api/permissions", headers=headers).json()["permissions"] == []
