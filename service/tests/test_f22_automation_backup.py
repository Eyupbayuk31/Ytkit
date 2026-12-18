from __future__ import annotations

import io
import json
import os
import time
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.cli import run_cli
from savekit_service.config import ServiceConfig
from savekit_service.hooks import build_hook_argv, send_local_webhook, validate_loopback_webhook_url


def test_cli_commands_talk_to_loopback(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    cfg = ServiceConfig(data_dir=tmp_path / "cli_data")
    calls: list[tuple[str, str, str | None]] = []

    class _FakeResp:
        def __init__(self, payload: dict):
            self._raw = json.dumps(payload).encode("utf-8")

        def read(self) -> bytes:
            return self._raw

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def _fake_open(req, timeout=15):
        calls.append((req.get_method(), req.full_url, req.get_header("X-savekit-token")))
        if req.full_url.endswith("/api/health"):
            return _FakeResp({"status": "ok", "service": "savekit"})
        if req.full_url.endswith("/api/download"):
            return _FakeResp({"job": {"id": "job_cli1", "status": "queued"}})
        if "/api/jobs?" in req.full_url:
            return _FakeResp({"jobs": [{"id": "job_cli1", "status": "queued", "progress": 0, "title": "CLI Demo"}]})
        return _FakeResp({"job": {"id": "job_cli1", "status": "paused"}})

    assert run_cli(["status"], config=cfg, opener=_fake_open) == 0
    assert run_cli(["add", "https://youtu.be/abc", "--audio"], config=cfg, opener=_fake_open) == 0
    assert run_cli(["list"], config=cfg, opener=_fake_open) == 0
    assert run_cli(["pause", "job_cli1"], config=cfg, opener=_fake_open) == 0
    out = capsys.readouterr().out
    assert "job_cli1" in out
    assert all(tok == cfg.token for _, _, tok in calls)


def test_hooks_enforce_loopback_and_argv_only() -> None:
    assert validate_loopback_webhook_url("http://127.0.0.1:9999/hook") == "http://127.0.0.1:9999/hook"
    with pytest.raises(ValueError):
        validate_loopback_webhook_url("https://evil.example.com/exfiltrate")

    delivered: list[dict] = []

    class _Resp:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    def _opener(req, timeout=5):
        delivered.append(json.loads(req.data.decode("utf-8")))
        return _Resp()

    assert send_local_webhook("http://127.0.0.1:8123/cb", "job.completed", {"id": "j1"}, opener=_opener) is True
    assert delivered[0]["event"] == "job.completed"

    argv = build_hook_argv(
        "C:\\Tools\\notify.exe",
        ["--file", "{path}", "--title", "{title}"],
        {"outputPath": "C:\\dl\\a.mp4", "title": "Hello & echo pwned"},
    )
    assert argv == ["C:\\Tools\\notify.exe", "--file", "C:\\dl\\a.mp4", "--title", "Hello & echo pwned"]


def test_backup_restore_maintenance_and_token_rotation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    dl_dir = tmp_path / "dl"
    dl_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl_dir))

    # Create an old orphan .part file (>7 days) and a fresh .part file
    old_part = dl_dir / "stale.mp4.part"
    old_part.write_bytes(b"stale")
    old_mtime = time.time() - (10 * 86400)
    os.utime(old_part, (old_mtime, old_mtime))

    fresh_part = dl_dir / "active.mp4.part"
    fresh_part.write_bytes(b"fresh")

    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    with TestClient(app) as client:
        # Reject external webhook URL via settings validation
        bad_hook = client.patch(
            "/api/settings",
            json={"hooks": {"onCompleteWebhookUrl": "https://attacker.test/hook"}},
            headers=headers,
        )
        assert bad_hook.status_code == 422

        # Export full backup ZIP and verify no secrets/tokens inside
        bak = client.get("/api/backup", headers=headers)
        assert bak.status_code == 200
        with zipfile.ZipFile(io.BytesIO(bak.content), "r") as zf:
            names = set(zf.namelist())
            assert {"manifest.json", "settings.json", "subscriptions.json", "permissions.json"}.issubset(names)
            settings_txt = zf.read("settings.json").decode("utf-8")
            assert cfg.token not in settings_txt

        # Dry-run restore
        dry = client.post(
            "/api/restore?dryRun=true&mode=merge",
            files={"file": ("backup.zip", bak.content, "application/zip")},
            headers=headers,
        )
        assert dry.status_code == 200
        assert dry.json()["settingsValid"] is True

        # Maintenance removes old_part, preserves fresh_part, runs VACUUM
        maint = client.post("/api/maintenance/run", headers=headers)
        assert maint.status_code == 200
        assert maint.json()["orphanFilesRemoved"] == 1
        assert maint.json()["vacuumOk"] is True
        assert not old_part.exists()
        assert fresh_part.exists()

        # Token rotation invalidates old token and activates new token
        rot = client.post("/api/security/rotate-token", headers=headers)
        assert rot.status_code == 200
        new_tok = rot.json()["token"]
        assert new_tok != cfg.token or len(new_tok) > 20
        assert client.get("/api/settings", headers=headers).status_code == 401
        assert client.get("/api/settings", headers={"X-SaveKit-Token": new_tok}).status_code == 200


def test_hook_origin_and_backup_boundary(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    cfg = ServiceConfig(data_dir=tmp_path)
    app = create_app(cfg)
    auth = {"X-SaveKit-Token": cfg.token}
    panel = {**auth, "Origin": f"http://127.0.0.1:{cfg.port}"}
    extension = {**auth, "Origin": "chrome-extension://" + "a" * 32}
    safe = {"hooks": {"onCompleteProgram": r"C:\Tools\notify.exe"}}
    with TestClient(app) as client:
        for method, path in [("PATCH", "/api/settings"), ("PUT", "/api/settings"), ("POST", "/api/settings/import")]:
            assert client.request(method, path, headers=extension, json=safe).status_code == 403
            assert client.request(method, path, headers=auth, json=safe).status_code == 403
        for name in ["CMD.exe", "powershell.exe", "pwsh.exe", "run.bat", "run.cmd", "run.ps1"]:
            data = {"hooks": {"onCompleteProgram": "C:\\Tools\\" + name}}
            assert client.patch("/api/settings", headers=panel, json=data).status_code == 422
        assert client.patch("/api/settings", headers=panel, json=safe).status_code == 200
        data = {"hooks": {"onCompleteArgs": ["{title}"]}}
        assert client.patch("/api/settings", headers=extension, json=data).status_code == 403
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            archive.writestr("settings.json", json.dumps({"hooks": {"onCompleteProgram": "cmd.exe"}}))
        for mode in ["merge", "overwrite"]:
            result = client.post(f"/api/restore?dryRun=false&mode={mode}", headers=auth,
                                 files={"file": ("backup.zip", buf.getvalue())})
            assert result.status_code == 200
            assert app.state.db.get_settings().hooks.onCompleteProgram == safe["hooks"]["onCompleteProgram"]
