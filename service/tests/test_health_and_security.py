from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.security import resolve_safe_output_path, sanitize_filename_part, validate_public_url


@pytest.fixture()
def client(tmp_path: Path):
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48799)
    app = create_app(cfg)
    with TestClient(app) as c:
        yield c, cfg


def test_health_endpoint_returns_expected_shape(client):
    c, _ = client
    resp = c.get("/api/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["service"] == "savekit"
    assert "engines" in body
    assert "platforms" in body
    assert "queue" in body


def test_settings_requires_valid_token(client):
    c, cfg = client
    assert c.get("/api/settings").status_code == 401
    assert c.get("/api/settings", headers={"X-SaveKit-Token": "wrong"}).status_code == 401
    ok = c.get("/api/settings", headers={"X-SaveKit-Token": cfg.token})
    assert ok.status_code == 200
    assert "settings" in ok.json()


def test_pairing_flow_exchanges_code_once(client):
    c, cfg = client
    r1 = c.post("/api/pair/code", headers={"X-SaveKit-Token": cfg.token})
    assert r1.status_code == 200
    code = r1.json()["code"]
    assert len(code) == 6

    ext_headers = {"Origin": "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
    r2 = c.post("/api/pair/exchange", headers=ext_headers, json={"code": code})
    assert r2.status_code == 200
    assert r2.json()["token"] == cfg.token

    # One-time code cannot be reused
    r3 = c.post("/api/pair/exchange", headers=ext_headers, json={"code": code})
    assert r3.status_code == 401


def test_cors_allows_extension_and_blocks_random_web_origin(client):
    c, _ = client
    ext_origin = "chrome-extension://" + "a" * 32
    r_ok = c.options(
        "/api/health",
        headers={"Origin": ext_origin, "Access-Control-Request-Method": "GET"},
    )
    assert r_ok.headers.get("access-control-allow-origin") == ext_origin

    r_bad = c.options(
        "/api/health",
        headers={"Origin": "https://evil.example.com", "Access-Control-Request-Method": "GET"},
    )
    assert r_bad.headers.get("access-control-allow-origin") is None


def test_websocket_requires_token(client):
    c, cfg = client
    with c.websocket_connect(f"/ws?token={cfg.token}") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "connected"
        ws.send_text("ping")
        assert ws.receive_json()["type"] == "pong"


@pytest.mark.parametrize(
    "bad_url",
    [
        "file:///C:/Windows/win.ini",
        "http://localhost:48721/api/health",
        "http://127.0.0.1/secret",
        "http://10.0.0.1/admin",
        "http://192.168.1.1/",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/",
        "ftp://example.com/file.mp4",
        "",
    ],
)
def test_ssrf_blocks_internal_and_non_http_urls(bad_url: str):
    with pytest.raises(ValueError):
        validate_public_url(bad_url, resolve_dns=False)


def test_public_url_accepted():
    url = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    assert validate_public_url(url, resolve_dns=False) == url


def test_path_traversal_and_filename_sanitization(tmp_path: Path):
    assert sanitize_filename_part('a<b>c:d/e\\f|g?h*i') == "a_b_c_d_e_f_g_h_i"
    assert sanitize_filename_part("CON") == "_CON"

    safe = resolve_safe_output_path(tmp_path, ["youtube", "kanal", "video.mp4"])
    assert safe.parent.parent.parent == tmp_path.resolve()

    with pytest.raises(ValueError):
        resolve_safe_output_path(tmp_path, ["..", "escape.txt"])


def test_windowless_start_gets_stdio_streams(monkeypatch):
    """pythonw.exe (desktop shortcut) has no stdout/stderr; uvicorn's log setup crashed on that."""
    import sys

    from savekit_service import main as main_mod

    monkeypatch.setattr(sys, "stdout", None)
    monkeypatch.setattr(sys, "stderr", None)
    main_mod._ensure_std_streams()
    assert sys.stdout is not None and sys.stderr is not None
    import uvicorn

    uvicorn.Config("savekit_service.app:create_app", log_level="info")  # must not raise


def test_private_network_preflight_allowed_only_for_extension(client):
    """Chrome sends a Private Network Access preflight before an extension reaches 127.0.0.1."""
    client, _ = client
    headers = {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-savekit-token",
        "Access-Control-Request-Private-Network": "true",
    }
    ok = client.options(
        "/api/info", headers={**headers, "Origin": "chrome-extension://abcdefghijklmnopabcdefghijklmnop"}
    )
    assert ok.status_code == 200
    assert ok.headers.get("access-control-allow-private-network") == "true"

    web = client.options("/api/info", headers={**headers, "Origin": "https://evil.example"})
    assert web.status_code == 400
    assert "access-control-allow-origin" not in web.headers  # the browser blocks it
