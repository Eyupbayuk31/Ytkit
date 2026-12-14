from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.security import PairRequests

EXT = {"Origin": "chrome-extension://" + "b" * 32}


@pytest.fixture()
def client(tmp_path: Path):
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48798)
    with TestClient(create_app(cfg)) as c:
        yield c, cfg


def test_one_click_pairing_flow(client):
    c, cfg = client
    r = c.post("/api/pair/request", json={"browser": "Google Chrome"}, headers=EXT)
    assert r.status_code == 200
    rid, secret = r.json()["requestId"], r.json()["secret"]

    auth = {"X-SaveKit-Token": cfg.token}
    pending = c.get("/api/pair/requests", headers=auth).json()["requests"]
    assert [p["id"] for p in pending] == [rid]
    assert "secret" not in pending[0]

    assert c.post(f"/api/pair/requests/{rid}/approve", headers=auth).status_code == 200
    got = c.post("/api/pair/poll", json={"requestId": rid, "secret": secret}, headers=EXT).json()
    assert got == {"status": "approved", "token": cfg.token}
    # Consumed: a second poll gets nothing.
    assert c.post("/api/pair/poll", json={"requestId": rid, "secret": secret}, headers=EXT).json()["status"] == "unknown"
    assert c.get("/api/onboarding/status", headers=auth).json()["pairedAt"]


def test_pairing_request_needs_extension_origin_and_panel_approval(client):
    c, cfg = client
    assert c.post("/api/pair/request", json={}, headers={"Origin": "https://evil.example"}).status_code == 403
    assert c.post("/api/pair/request", json={}).status_code == 403  # no origin (local script)

    r = c.post("/api/pair/request", json={}, headers=EXT).json()
    # Approving needs the panel token.
    assert c.post(f"/api/pair/requests/{r['requestId']}/approve").status_code == 401
    # Wrong secret never sees the token, even after approval.
    c.post(f"/api/pair/requests/{r['requestId']}/approve", headers={"X-SaveKit-Token": cfg.token})
    bad = c.post("/api/pair/poll", json={"requestId": r["requestId"], "secret": "nope"}, headers=EXT).json()
    assert bad == {"status": "unknown"}


def test_denied_and_replaced_requests():
    pr = PairRequests()
    a, sa = pr.create("chrome-extension://x", "Chrome")
    b, sb = pr.create("chrome-extension://x", "Chrome")  # same extension reloaded: replaces a
    assert [p["id"] for p in pr.pending()] == [b]
    assert pr.poll(a, sa) == "unknown"
    assert pr.decide(b, approve=False)
    assert pr.poll(b, sb) == "denied"
    assert pr.pending() == []


def test_open_panel_only_for_extension(client, monkeypatch):
    c, _ = client
    opened: list[str] = []
    import savekit_service.panel_window as pw

    monkeypatch.setattr(pw, "open_panel_window", lambda url, data_dir: opened.append(url) or "app")
    assert c.post("/api/extension/open-panel", headers={"Origin": "https://evil.example"}).status_code == 403
    assert c.post("/api/extension/open-panel").status_code == 403
    r = c.post("/api/extension/open-panel", headers=EXT)
    assert r.status_code == 200 and "token" not in r.text
    assert len(opened) == 1
