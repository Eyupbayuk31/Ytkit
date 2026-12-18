"""D3: simple interface by default; developer options only change visibility."""

from __future__ import annotations

import os
from pathlib import Path

from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig, UserSettings


def _client(tmp_path: Path) -> tuple[TestClient, dict[str, str]]:
    os.environ["SAVEKIT_DISABLE_SCHEDULER"] = "1"
    os.environ["SAVEKIT_SKIP_OS_TASKS"] = "1"
    os.environ["SAVEKIT_NO_CLIPBOARD_WIN32"] = "1"
    cfg = ServiceConfig(data_dir=tmp_path)
    return TestClient(create_app(cfg)), {"X-SaveKit-Token": cfg.token}


def test_developer_mode_is_off_by_default() -> None:
    assert UserSettings().developerMode is False


def test_toggling_developer_mode_keeps_advanced_values(tmp_path: Path) -> None:
    client, headers = _client(tmp_path)
    with client:
        r = client.patch("/api/settings", json={"maxConcurrent": 5, "developerMode": True}, headers=headers)
        assert r.status_code == 200, r.text
        assert r.json()["settings"]["developerMode"] is True

        r = client.patch("/api/settings", json={"developerMode": False}, headers=headers)
        assert r.status_code == 200, r.text
        saved = client.get("/api/settings", headers=headers).json()["settings"]
        assert saved["developerMode"] is False
        assert saved["maxConcurrent"] == 5


def test_settings_defaults_endpoint(tmp_path: Path) -> None:
    client, headers = _client(tmp_path)
    with client:
        assert client.get("/api/settings/defaults").status_code == 401
        r = client.get("/api/settings/defaults", headers=headers)
        assert r.status_code == 200
        defaults = r.json()["settings"]
        assert defaults["developerMode"] is False
        assert defaults["maxConcurrent"] == UserSettings().maxConcurrent
        assert "presets" in defaults and "sponsorblock" in defaults


def test_reset_advanced_keeps_simple_settings_and_user_content(tmp_path: Path) -> None:
    client, headers = _client(tmp_path)
    with client:
        patch = {
            "maxConcurrent": 6,
            "perDomainConcurrency": {"example.com": 4},
            "retry": {"maxAttempts": 7},
            "autoStart": False,
            "language": "en",
            "notifications": "off",
            "developerMode": True,
            "sponsorblock": {"sponsor": "auto"},
            "hoverButtonDisabledDomains": ["example.com"],
        }
        assert client.patch("/api/settings", json=patch, headers=headers).status_code == 200
        changed = client.get("/api/settings/defaults", headers=headers).json()["advancedChanged"]
        assert {"maxConcurrent", "perDomainConcurrency", "retry"} <= set(changed)
        assert "autoStart" not in changed and "developerMode" not in changed

        r = client.post("/api/settings/reset-advanced", headers=headers)
        assert r.status_code == 200, r.text
        assert {"maxConcurrent", "perDomainConcurrency", "retry"} <= set(r.json()["reset"])
        s = r.json()["settings"]
        defaults = UserSettings().model_dump()
        assert s["maxConcurrent"] == defaults["maxConcurrent"]
        assert s["perDomainConcurrency"] == defaults["perDomainConcurrency"]  # extra domain removed, not merged
        assert s["retry"] == defaults["retry"]
        assert s["autoStart"] is False and s["language"] == "en" and s["notifications"] == "off"
        assert s["developerMode"] is True
        assert s["sponsorblock"]["sponsor"] == "auto"
        assert s["hoverButtonDisabledDomains"] == ["example.com"]
        assert client.get("/api/settings/defaults", headers=headers).json()["advancedChanged"] == []
