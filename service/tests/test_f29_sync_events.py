from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from savekit_service import onboarding as onboarding_mod
from savekit_service.app import create_app
from savekit_service.config import ServiceConfig


def test_settings_and_permissions_broadcast_ws_events(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    with TestClient(app) as c:
        with c.websocket_connect(f"/ws?token={cfg.token}") as ws:
            assert ws.receive_json()["type"] == "connected"

            # PATCH /api/settings broadcasts settings.updated
            r = c.patch("/api/settings", headers=headers, json={"hoverButtonEnabled": False})
            assert r.status_code == 200
            ev1 = ws.receive_json()
            assert ev1["type"] == "settings.updated"
            assert ev1["settings"]["hoverButtonEnabled"] is False

            # PUT & DELETE /api/permissions broadcast permissions.updated
            c.put("/api/permissions/instagram.com", headers=headers, json={"policy": "always"})
            ev2 = ws.receive_json()
            assert ev2["type"] == "permissions.updated"
            assert any(p["domain"] == "instagram.com" for p in ev2["permissions"])

            c.delete("/api/permissions/instagram.com", headers=headers)
            ev3 = ws.receive_json()
            assert ev3["type"] == "permissions.updated"
            assert ev3["permissions"] == []


def test_extension_hello_suggests_reload_on_version_mismatch(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    ext_dir = tmp_path / "ext"
    ext_dir.mkdir()
    (ext_dir / "manifest.json").write_text(json.dumps({"version": "0.2.0"}), encoding="utf-8")
    monkeypatch.setattr(onboarding_mod, "find_extension_dir", lambda: ext_dir)

    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    with TestClient(app) as c:
        with c.websocket_connect(f"/ws?token={cfg.token}") as ws:
            assert ws.receive_json()["type"] == "connected"
            r = c.post(
                "/api/extension/hello",
                headers={"Origin": "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
                json={"version": "0.1.0", "browser": "Chrome"},
            )
            assert r.status_code == 200
            body = r.json()
            assert body["reloadSuggested"] is True
            assert body["expectedVersion"] == "0.2.0"

            seen = [ws.receive_json()["type"] for _ in range(2)]
            assert "extension.outdated" in seen
