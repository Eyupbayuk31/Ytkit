from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service import onboarding as onboarding_mod
from savekit_service.app import create_app
from savekit_service.config import ServiceConfig

EXT_ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"


@pytest.fixture()
def client(tmp_path: Path, monkeypatch):
    # Never launch real browsers / Explorer from tests.
    launched: list[list[str]] = []
    monkeypatch.setattr(onboarding_mod.subprocess, "Popen", lambda args, **kw: launched.append(list(args)))
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48798)
    app = create_app(cfg)
    with TestClient(app) as c:
        yield c, cfg, launched


def _auth(cfg: ServiceConfig) -> dict[str, str]:
    return {"X-SaveKit-Token": cfg.token}


def test_status_requires_token(client):
    c, cfg, _ = client
    assert c.get("/api/onboarding/status").status_code == 401
    body = c.get("/api/onboarding/status", headers=_auth(cfg)).json()
    assert body["pairedAt"] is None
    assert body["extensionSeenAt"] is None
    assert "engines" in body and "browsers" in body


def test_extension_hello_then_pair_is_reflected_and_persisted(client, tmp_path: Path):
    c, cfg, _ = client
    r = c.post("/api/extension/hello", json={"version": "0.1.0", "browser": "Chrome"}, headers={"Origin": EXT_ORIGIN})
    assert r.status_code == 200

    code = c.post("/api/pair/code", headers=_auth(cfg)).json()["code"]
    assert c.post("/api/pair/exchange", headers={"Origin": EXT_ORIGIN}, json={"code": code}).json()["token"] == cfg.token

    status = c.get("/api/onboarding/status", headers=_auth(cfg)).json()
    assert status["extensionVersion"] == "0.1.0"
    assert status["extensionSeenAt"] and status["pairedAt"]

    # Survives a restart (same data dir).
    app2 = create_app(ServiceConfig(data_dir=tmp_path / "data", port=48797))
    with TestClient(app2) as c2:
        again = c2.get("/api/onboarding/status", headers=_auth(cfg)).json()
        assert again["pairedAt"] == status["pairedAt"]


def test_extension_hello_rejects_web_page_origin(client):
    c, cfg, _ = client
    r = c.post("/api/extension/hello", json={"version": "x"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    assert c.get("/api/onboarding/status", headers=_auth(cfg)).json()["extensionSeenAt"] is None


def test_failed_pair_does_not_mark_paired(client):
    c, cfg, _ = client
    c.post("/api/pair/code", headers=_auth(cfg))
    assert c.post("/api/pair/exchange", headers={"Origin": EXT_ORIGIN}, json={"code": "000000x"}).status_code == 401
    assert c.get("/api/onboarding/status", headers=_auth(cfg)).json()["pairedAt"] is None


def test_open_extensions_uses_detected_exe_and_argument_list(client, monkeypatch):
    c, cfg, launched = client
    monkeypatch.setattr(
        onboarding_mod, "detect_browsers", lambda: [{"id": "edge", "name": "Microsoft Edge", "path": r"C:\Edge\msedge.exe"}]
    )
    assert c.post("/api/onboarding/open-extensions", json={"browser": "edge"}, headers=_auth(cfg)).status_code == 200
    assert launched[-1] == [r"C:\Edge\msedge.exe", "edge://extensions"]
    # Not installed / unknown ids never launch anything.
    assert c.post("/api/onboarding/open-extensions", json={"browser": "chrome"}, headers=_auth(cfg)).status_code == 404
    assert c.post("/api/onboarding/open-extensions", json={"browser": "calc"}, headers=_auth(cfg)).status_code == 400
    assert len(launched) == 1
    assert c.post("/api/onboarding/open-extensions", json={"browser": "edge"}).status_code == 401


def test_reveal_extension_folder(client, tmp_path: Path, monkeypatch):
    c, cfg, launched = client
    ext = tmp_path / "ext"
    ext.mkdir()
    (ext / "manifest.json").write_text("{}", encoding="utf-8")
    monkeypatch.setenv("SAVEKIT_EXTENSION_DIR", str(ext))
    r = c.post("/api/onboarding/reveal-extension", headers=_auth(cfg))
    assert r.status_code == 200
    assert Path(r.json()["path"]) == ext.resolve()
    assert str(ext.resolve()) in launched[-1]


def test_install_ffmpeg_starts_once_and_reports_installing(client, monkeypatch):
    import threading

    c, cfg, _ = client
    app = c.app
    release = threading.Event()
    calls: list[int] = []

    def slow_install(*a, **kw):
        calls.append(1)
        release.wait(5)
        return Path("ffmpeg.exe")

    monkeypatch.setattr(app.state.ffmpeg, "ffmpeg_path", lambda: None)
    monkeypatch.setattr(app.state.ffmpeg, "ensure_installed", slow_install)
    first = c.post("/api/onboarding/install-ffmpeg", headers=_auth(cfg)).json()
    second = c.post("/api/onboarding/install-ffmpeg", headers=_auth(cfg)).json()
    assert first["installing"] and second["installing"]
    assert c.get("/api/onboarding/status", headers=_auth(cfg)).json()["ffmpegInstalling"] is True
    release.set()
    assert c.post("/api/onboarding/install-ffmpeg").status_code == 401
    assert len(calls) <= 1
