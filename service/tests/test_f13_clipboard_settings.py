from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.clipboard_watch import ClipboardDeduper, ClipboardWatcher, is_supported_clipboard_url
from savekit_service.config import CURRENT_SETTINGS_VERSION, ServiceConfig, _OLD_YOUTUBE_PRESET
from savekit_service.db import Database


def _make_client(tmp_path: Path) -> tuple[TestClient, dict[str, str], any]:
    os.environ["SAVEKIT_DISABLE_SCHEDULER"] = "1"
    os.environ["SAVEKIT_SKIP_OS_TASKS"] = "1"
    os.environ["SAVEKIT_NO_CLIPBOARD_WIN32"] = "1"
    cfg = ServiceConfig(data_dir=tmp_path)
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}
    return TestClient(app), headers, app


def test_clipboard_url_filtering_and_ssrf_guard():
    assert is_supported_clipboard_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ") == (
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "youtube",
    )
    assert is_supported_clipboard_url("https://cdn.example.com/media/clip.mp4") == (
        "https://cdn.example.com/media/clip.mp4",
        "cdn",
    )
    # Multi-line, whitespace, non-http, SSRF, or unknown plain webpage rejected
    assert is_supported_clipboard_url("https://youtube.com/watch?v=1\nhttps://youtube.com/watch?v=2") is None
    assert is_supported_clipboard_url("not a url at all") is None
    assert is_supported_clipboard_url("file:///C:/Windows/win.ini") is None
    assert is_supported_clipboard_url("http://127.0.0.1:48721/api/health") is None
    assert is_supported_clipboard_url("http://192.168.1.5/video.mp4") is None
    assert is_supported_clipboard_url("https://example.com/article") is None


def test_clipboard_deduper_ttl_and_recent_limit():
    now = [100.0]
    deduper = ClipboardDeduper(ttl_seconds=60.0, max_recent=50, clock=lambda: now[0])

    first = deduper.accept("https://youtu.be/abc", "youtube", "notify")
    assert first is not None
    # Same URL within 60s suppressed
    now[0] += 30.0
    assert deduper.accept("https://youtu.be/abc", "youtube", "notify") is None
    # After 60s allowed again
    now[0] += 31.0
    assert deduper.accept("https://youtu.be/abc", "youtube", "notify") is not None

    # Max 50 items retained
    for i in range(60):
        deduper.accept(f"https://youtu.be/id_{i}", "youtube", "panel")
    assert len(deduper.recent()) == 50


def test_clipboard_watcher_never_reads_when_disabled():
    import time

    reads = [0]

    def reader() -> str:
        reads[0] += 1
        return "https://www.youtube.com/watch?v=dQw4w9WgXcQ"

    events = []
    watcher = ClipboardWatcher(on_detected=events.append, poll_reader=reader, poll_interval_sec=0.02)
    time.sleep(0.05)
    assert not watcher.enabled
    assert reads[0] == 0
    assert events == []

    # Live toggle on & off
    watcher.set_enabled(True)
    assert watcher.enabled
    deadline = time.monotonic() + 1.0
    while not events and time.monotonic() < deadline:
        time.sleep(0.02)
    assert reads[0] >= 1
    assert any(e.url == "https://www.youtube.com/watch?v=dQw4w9WgXcQ" and e.platform == "youtube" for e in events)
    watcher.set_enabled(False)
    assert not watcher.enabled
    reads_after_stop = reads[0]
    time.sleep(0.06)
    assert reads[0] == reads_after_stop


def test_settings_version_upgrade_and_partial_patch(tmp_path: Path):
    # Seed legacy v1 settings directly into DB
    db_path = tmp_path / "savekit.db"
    db = Database(db_path)
    legacy = {
        "maxConcurrent": 4,
        "presets": {"youtube": dict(_OLD_YOUTUBE_PRESET)},
    }
    with db._connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('user_settings', ?)",
            (json.dumps(legacy),),
        )

    loaded = db.get_settings()
    assert loaded.settingsVersion == CURRENT_SETTINGS_VERSION
    assert loaded.presets["youtube"]["quality"] == "best"
    assert loaded.clipboardAction == "notify"
    assert loaded.maxConcurrent == 4


def test_settings_patch_put_and_turkish_validation_errors(tmp_path: Path):
    client, headers, app = _make_client(tmp_path)
    with client:
        # Initial clipboard watcher disabled
        assert app.state.clipboard_watcher.enabled is False

        # Partial PATCH updates only sent fields and preserves nested presets
        r = client.patch(
            "/api/settings",
            headers=headers,
            json={"clipboardWatch": True, "clipboardAction": "panel", "maxConcurrent": 5},
        )
        assert r.status_code == 200
        s = r.json()["settings"]
        assert s["clipboardWatch"] is True
        assert s["clipboardAction"] == "panel"
        assert s["maxConcurrent"] == 5
        assert app.state.clipboard_watcher.enabled is True

        # Partial PUT also merges rather than wiping other settings
        r2 = client.put("/api/settings", headers=headers, json={"useArchive": False})
        assert r2.status_code == 200
        assert r2.json()["settings"]["maxConcurrent"] == 5
        assert r2.json()["settings"]["useArchive"] is False

        # Trigger simulated clipboard detection and verify /api/clipboard/recent
        ev = app.state.clipboard_watcher.handle_text("https://www.youtube.com/watch?v=test123")
        assert ev is not None
        rec = client.get("/api/clipboard/recent", headers=headers)
        assert rec.status_code == 200
        body = rec.json()
        assert body["watching"] is True
        assert body["action"] == "panel"
        assert len(body["items"]) == 1
        assert body["items"][0]["platform"] == "youtube"

        # Turn off live
        r3 = client.patch("/api/settings", headers=headers, json={"clipboardWatch": False})
        assert r3.status_code == 200
        assert app.state.clipboard_watcher.enabled is False

        # Invalid settings -> 422 with Turkish field-level messages
        bad = client.patch(
            "/api/settings",
            headers=headers,
            json={"maxConcurrent": 99, "clipboardAction": "invalid_mode"},
        )
        assert bad.status_code == 422
        payload = bad.json()
        assert "fields" in payload
        assert "maxConcurrent" in payload["fields"]
        assert "clipboardAction" in payload["fields"]
        assert "en fazla 8" in payload["fields"]["maxConcurrent"]


def test_job_new_fields_and_source_persistence(tmp_path: Path):
    client, headers, app = _make_client(tmp_path)
    app.state.jobs.engine_runner = lambda **kw: {
        "engine": "yt-dlp",
        "title": "Yeni İş",
        "id": "vid_99",
        "duration": 123.5,
        "thumbnail": "https://i.ytimg.com/vi/vid_99/hqdefault.jpg",
        "outputPath": str(tmp_path / "out.mp4"),
        "files": [str(tmp_path / "out.mp4")],
    }
    with client:
        r = client.post(
            "/api/download",
            headers=headers,
            json={
                "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                "source": "panel",
                "priority": 4,
                "tags": ["muzik", "favori"],
                "options": {"mode": "video"},
            },
        )
        assert r.status_code == 202
        job = r.json()["job"]
        assert job["source"] == "panel"
        assert job["priority"] == 4
        assert job["tags"] == ["muzik", "favori"]
        assert job["attempts"] == 0
