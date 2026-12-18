from __future__ import annotations

import hashlib
import io
import json
import logging
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.app_updater import AppUpdater, extract_sha256_from_notes, is_newer_version, verify_sha256
from savekit_service.config import ServiceConfig
from savekit_service.logging_setup import RedactingFormatter, redact_sensitive_text

EXT_ORIGIN = {"Origin": "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}


def test_pair_exchange_requires_extension_origin_and_locks_out_after_5_failures(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    with TestClient(app) as c:
        code = c.post("/api/pair/code", headers=headers).json()["code"]

        # Reject non-extension origin (e.g. random webpage or no origin)
        assert c.post("/api/pair/exchange", json={"code": code}).status_code == 403
        assert c.post("/api/pair/exchange", headers={"Origin": "https://evil.example"}, json={"code": code}).status_code == 403

        # 5 wrong attempts invalidate the code
        for _ in range(5):
            r = c.post("/api/pair/exchange", headers=EXT_ORIGIN, json={"code": "999999"})
            assert r.status_code == 401

        # Even the real code now fails because lockout wiped it
        assert c.post("/api/pair/exchange", headers=EXT_ORIGIN, json={"code": code}).status_code == 401

        # Excess rapid attempts trigger 429 rate limit
        got_429 = False
        for _ in range(10):
            r = c.post("/api/pair/exchange", headers=EXT_ORIGIN, json={"code": "000000"})
            if r.status_code == 429:
                got_429 = True
                break
        assert got_429


def test_websocket_disconnects_cleanly_in_finally_on_error(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)

    with TestClient(app) as c:
        with c.websocket_connect(f"/ws?token={cfg.token}") as ws:
            assert ws.receive_json()["type"] == "connected"
            assert len(app.state.ws._connections) == 1
        assert len(app.state.ws._connections) == 0


def test_log_redaction_scrubs_tracebacks_and_query_tokens():
    fmt = RedactingFormatter("%(message)s")
    try:
        raise RuntimeError("GET /ws?token=SUPER_SECRET_TOKEN_123 X-SaveKit-Token: ABC999 sessionid=COOKIEVAL")
    except RuntimeError:
        import sys

        rec = logging.LogRecord(
            name="uvicorn.access",
            level=logging.ERROR,
            pathname="x.py",
            lineno=1,
            msg="Request failed for /api/jobs?token=QUERY_SECRET",
            args=(),
            exc_info=sys.exc_info(),
        )
        out = fmt.format(rec)
    assert "SUPER_SECRET_TOKEN_123" not in out
    assert "QUERY_SECRET" not in out
    assert "ABC999" not in out
    assert "COOKIEVAL" not in out
    assert "[REDACTED]" in out
    assert "Authorization: Bearer [REDACTED]" in redact_sensitive_text("Authorization: Bearer myjwt123")


def test_app_updater_sha256_verification_and_semver(tmp_path: Path):
    assert is_newer_version("0.2.0", "0.1.0") is True
    assert is_newer_version("v0.1.0", "0.1.0") is False
    assert is_newer_version("0.0.9", "0.1.0") is False

    payload = b"FAKE_INNO_SETUP_BINARY"
    good_sha = hashlib.sha256(payload).hexdigest()
    notes = f"## SaveKit v0.2.0\n`{good_sha}  SaveKit-Setup-0.2.0.exe`\n"
    assert extract_sha256_from_notes(notes, "SaveKit-Setup-0.2.0.exe") == good_sha

    cfg = ServiceConfig(data_dir=tmp_path / "data")
    updater = AppUpdater(
        config=cfg,
        current_version="0.1.0",
        fetch_json=lambda _u: {
            "tag_name": "v0.2.0",
            "html_url": "https://github.com/Eyupbayuk31/Ytkit/releases/tag/v0.2.0",
            "body": notes,
            "assets": [
                {"name": "SaveKit-Setup-0.2.0.exe", "browser_download_url": "https://example.com/setup.exe"}
            ],
        },
        download_file=lambda _u, dest: dest.write_bytes(payload),
    )
    st = updater.check_for_updates()
    assert st["updateAvailable"] is True
    assert st["expectedSha256"] == good_sha

    verified = updater.download_and_verify_installer()
    assert verified.exists()
    assert verify_sha256(verified, good_sha) is True

    # Tampered file MUST fail verification and be deleted
    tampered_updater = AppUpdater(
        config=cfg,
        current_version="0.1.0",
        fetch_json=updater._fetch_json,
        download_file=lambda _u, dest: dest.write_bytes(b"TAMPERED"),
    )
    tampered_updater.check_for_updates()
    with pytest.raises(ValueError, match="SHA-256"):
        tampered_updater.download_and_verify_installer()


def test_settings_export_import_dry_run_and_diagnostics_zip(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    # Write a fake log line containing a secret token to verify diagnostics redacts it
    app.state.log_file.write_text(
        f"2026-12-18 12:00:00 | INFO | savekit | /ws?token={cfg.token} ok\n",
        encoding="utf-8",
    )

    with TestClient(app) as c:
        exp = c.get("/api/settings/export", headers=headers)
        assert exp.status_code == 200
        exported = exp.json()
        assert "token" not in exported
        assert exported["engineChannel"] == "stable"

        # Import dryRun computes diff without persisting
        dry = c.post(
            "/api/settings/import?dryRun=true",
            headers=headers,
            json={"maxConcurrent": 6, "engineChannel": "nightly", "token": "ignored"},
        )
        assert dry.status_code == 200
        assert dry.json()["dryRun"] is True
        assert "maxConcurrent" in dry.json()["diff"]
        assert "engineChannel" in dry.json()["diff"]
        assert app.state.db.get_settings().maxConcurrent == 3

        # Real import applies changes
        real = c.post(
            "/api/settings/import?dryRun=false",
            headers=headers,
            json={"maxConcurrent": 6, "engineChannel": "nightly"},
        )
        assert real.status_code == 200
        assert app.state.db.get_settings().maxConcurrent == 6
        assert app.state.db.get_settings().engineChannel == "nightly"

        # Diagnostics zip contains expected files and NO raw token
        diag = c.get("/api/diagnostics.zip", headers=headers)
        assert diag.status_code == 200
        zf = zipfile.ZipFile(io.BytesIO(diag.content))
        names = set(zf.namelist())
        assert {"logs.txt", "self_test.json", "settings.json", "platform_health.json", "engines.json"} <= names
        logs_txt = zf.read("logs.txt").decode("utf-8")
        assert cfg.token not in logs_txt
        assert "[REDACTED]" in logs_txt
        settings_txt = zf.read("settings.json").decode("utf-8")
        assert cfg.token not in settings_txt
        self_test = json.loads(zf.read("self_test.json").decode("utf-8"))
        assert self_test["ok"] is True
