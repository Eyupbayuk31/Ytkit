from __future__ import annotations

import threading
import time
from pathlib import Path

from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.url_utils import (
    extract_media_key,
    extract_urls_from_text,
    filter_media_items,
    normalize_url,
    parse_import_content,
)


def test_url_normalization_media_key_and_text_extraction():
    u1 = "https://youtu.be/dQw4w9WgXcQ?si=abc123&utm_source=share"
    u2 = "https://m.youtube.com/watch?v=dQw4w9WgXcQ&feature=youtu.be"
    u3 = "https://www.youtube.com/shorts/dQw4w9WgXcQ?si=xyz"
    assert normalize_url(u1) == normalize_url(u2) == normalize_url(u3)
    assert extract_media_key(u1) == ("youtube", "dQw4w9WgXcQ")
    assert extract_media_key("https://www.instagram.com/reel/Cx123Abc/?igsh=foo") == ("instagram", "Cx123Abc")
    assert extract_media_key("https://x.com/user/status/987654321?s=20") == ("x", "987654321")

    chat = "Şuna bak: https://youtu.be/aaa11122233, bir de https://vimeo.com/123456! Tekrar https://youtu.be/aaa11122233."
    assert extract_urls_from_text(chat) == ["https://youtu.be/aaa11122233", "https://vimeo.com/123456"]


def test_import_parsers_txt_csv_and_bookmarks_html():
    txt = "# yorum satırı\nhttps://youtu.be/abc12345678\n\nhttps://vimeo.com/999\n"
    assert [i["url"] for i in parse_import_content("list.txt", txt)] == [
        "https://youtu.be/abc12345678",
        "https://vimeo.com/999",
    ]

    csv_text = "url,mode,quality,folder\nhttps://youtu.be/vid1,audio,320,Muzik\nhttps://vimeo.com/12,video,1080p,Klipler\n"
    parsed_csv = parse_import_content("links.csv", csv_text)
    assert len(parsed_csv) == 2
    assert parsed_csv[0]["mode"] == "audio"
    assert parsed_csv[0]["folder"] == "Muzik"

    html = '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF="https://youtu.be/bm1">V1</A><DT><A HREF="https://x.com/u/status/5">T1</A></DL>'
    assert [i["url"] for i in parse_import_content("bookmarks.html", html)] == [
        "https://youtu.be/bm1",
        "https://x.com/u/status/5",
    ]


def test_filter_media_items_server_side():
    items = [
        {"id": "1", "title": "Podcast Bölüm 1", "url": "https://youtube.com/watch?v=1", "duration": 1200, "uploadDate": "20261210"},
        {"id": "2", "title": "Hızlı Short", "url": "https://youtube.com/shorts/2", "duration": 40, "uploadDate": "20261212"},
        {"id": "3", "title": "Canlı Yayın", "url": "https://youtube.com/watch?v=3", "duration": 3600, "uploadDate": "20261214", "isLive": True},
        {"id": "4", "title": "Podcast Bölüm 2 (Reklam)", "url": "https://youtube.com/watch?v=4", "duration": 900, "uploadDate": "20261215"},
    ]
    filtered = filter_media_items(
        items,
        min_duration=60,
        title_includes="podcast",
        title_excludes="reklam",
        exclude_shorts=True,
        exclude_live=True,
        archived_ids={"999"},
        only_not_in_archive=True,
    )
    assert [i["id"] for i in filtered] == ["1"]


def test_batch_download_dedupe_import_export_and_child_jobs(tmp_path: Path, monkeypatch):
    dl_dir = tmp_path / "dl"
    dl_dir.mkdir()
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl_dir))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")

    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    gate = threading.Event()

    def runner(**kw):
        gate.wait(2)
        out = dl_dir / "item.mp4"
        out.write_bytes(b"ok")
        return {"engine": "mock", "title": "Item", "id": "vid_done", "outputPath": str(out), "files": [str(out)]}

    app.state.jobs.engine_runner = runner
    app.state.jobs.set_max_concurrent(1)

    with TestClient(app) as c:
        # 1. Batch with valid, duplicate normalized URL, and SSRF blocked URL
        batch = c.post(
            "/api/download/batch",
            headers=headers,
            json={
                "urls": [
                    "https://youtu.be/abc12345678?si=1",
                    "https://www.youtube.com/watch?v=abc12345678&utm_medium=social",
                    "http://127.0.0.1:48721/secret",
                    "not-a-url",
                ],
                "dedupe": True,
                "source": "panel",
            },
        )
        assert batch.status_code == 202
        body = batch.json()
        assert body["summary"]["created"] == 1
        assert body["summary"]["skipped"] == 3
        reasons = {s["reason"] for s in body["skipped"]}
        assert "duplicate_active" in reasons
        assert "blocked_ssrf" in reasons
        assert "invalid" in reasons

        # 2. Single download with checkDuplicate=True hits active duplicate (409)
        dup_resp = c.post(
            "/api/download",
            headers=headers,
            json={"url": "https://m.youtube.com/shorts/abc12345678", "checkDuplicate": True},
        )
        assert dup_resp.status_code == 409
        assert dup_resp.json()["reason"] == "duplicate_active"

        # 3. Export queue in txt, csv, json
        exp_txt = c.get("/api/export/queue?format=txt&status=active", headers=headers)
        assert exp_txt.status_code == 200
        assert "abc12345678" in exp_txt.text
        exp_csv = c.get("/api/export/queue?format=csv&status=all", headers=headers)
        assert exp_csv.status_code == 200 and exp_csv.text.startswith("id,url,platform")
        exp_json = c.get("/api/export/queue?format=json&status=all", headers=headers)
        assert exp_json.status_code == 200 and len(exp_json.json()) >= 1

        # 4. File import dryRun + real import
        csv_bytes = b"url,mode,quality,folder\nhttps://youtu.be/abc12345678,video,1080p,A\nhttps://vimeo.com/777888,audio,320,Muzik\nhttp://192.168.1.1/x,video,720p,Bad\n"
        dry = c.post(
            "/api/import?dryRun=true",
            headers=headers,
            files={"file": ("batch.csv", csv_bytes, "text/csv")},
        )
        assert dry.status_code == 200
        assert dry.json()["valid"] == 1
        assert dry.json()["duplicates"] == 1
        assert dry.json()["invalid"] == 1

        real_imp = c.post(
            "/api/import?dryRun=false",
            headers=headers,
            files={"file": ("batch.csv", csv_bytes, "text/csv")},
        )
        assert real_imp.status_code == 200
        assert real_imp.json()["summary"]["created"] == 1
        assert real_imp.json()["created"][0]["source"] == "import"
        assert real_imp.json()["created"][0]["options"]["targetFolder"] == "Muzik"

        # 5. Let queued jobs finish & verify archive duplicate -> 200 alreadyDownloaded + force=True override
        gate.set()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if app.state.db.find_archive_entry("youtube", "vid_done"):
                break
            time.sleep(0.03)

        app.state.db.record_archive("youtube", "archVid0001", "https://youtu.be/archVid0001", str(dl_dir / "item.mp4"))
        arch_dup = c.post(
            "/api/download",
            headers=headers,
            json={"url": "https://youtube.com/watch?v=archVid0001", "checkDuplicate": True},
        )
        assert arch_dup.status_code == 200
        assert arch_dup.json()["alreadyDownloaded"] is True

        forced = c.post(
            "/api/download",
            headers=headers,
            json={"url": "https://youtube.com/watch?v=archVid0001", "checkDuplicate": True, "force": True},
        )
        assert forced.status_code == 202

        # 6. Parent + child jobs sync
        pl = c.post(
            "/api/download",
            headers=headers,
            json={
                "url": "https://www.youtube.com/playlist?list=PL123",
                "title": "Test Listesi",
                "childItems": [
                    {"url": "https://www.youtube.com/watch?v=childA", "title": "Child A"},
                    {"url": "https://www.youtube.com/watch?v=childB", "title": "Child B"},
                ],
            },
        )
        assert pl.status_code == 202
        parent_id = pl.json()["job"]["id"]
        assert len(pl.json()["children"]) == 2

        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            p_job = app.state.db.get_job(parent_id)
            if p_job and p_job["status"] == "completed":
                break
            time.sleep(0.03)
        assert app.state.db.get_job(parent_id)["status"] == "completed"


def test_paged_info_items_endpoint_with_filters(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    app.state.router.extract_items_page = lambda url, offset=0, limit=50, cookiefile=None: {
        "url": url,
        "platform": "youtube",
        "title": "Kanal",
        "offset": offset,
        "limit": limit,
        "total": 100,
        "hasMore": True,
        "items": [
            {"index": 1, "id": "a1", "title": "Uzun Ders", "url": "https://youtube.com/watch?v=a1", "duration": 600},
            {"index": 2, "id": "a2", "title": "Kısa", "url": "https://youtube.com/shorts/a2", "duration": 25},
        ],
    }

    with TestClient(app) as c:
        r = c.post(
            "/api/info/items",
            headers=headers,
            json={
                "url": "https://www.youtube.com/@demo",
                "offset": 0,
                "limit": 20,
                "filters": {"excludeShorts": True, "minDuration": 60},
            },
        )
        assert r.status_code == 200
        data = r.json()
        assert data["total"] == 100
        assert [it["id"] for it in data["items"]] == ["a1"]
