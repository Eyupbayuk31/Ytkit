from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.library import compute_quick_hash
from savekit_service.subscriptions import export_subscriptions_opml, parse_subscriptions_opml


def _make_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[TestClient, Any, dict[str, str], Path]:
    dl_dir = tmp_path / "dl"
    dl_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl_dir))
    monkeypatch.setenv("SAVEKIT_TRASH_DIR", str(tmp_path / "trash"))
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    app.state.jobs.engine_runner = lambda *args, **kwargs: {
        "engine": "fake",
        "platform": "youtube",
        "title": "Fake Video",
        "files": [],
        "outputPath": str(dl_dir),
    }
    return TestClient(app), app, {"X-SaveKit-Token": cfg.token}, dl_dir


def test_library_rescan_fts_facets_duplicates_and_stats(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _app, headers, dl_dir = _make_client(tmp_path, monkeypatch)
    f1 = dl_dir / "belgesel_a.mp4"
    f2 = dl_dir / "belgesel_copy.mp4"
    f3 = dl_dir / "song.mp3"
    payload = b"\x00\x00\x00\x18ftypmp42" + b"A" * 4096
    f1.write_bytes(payload)
    f2.write_bytes(payload)  # identical quick hash -> duplicate
    f3.write_bytes(b"ID3" + b"\x00" * 512)

    assert compute_quick_hash(f1) == compute_quick_hash(f2)

    with client:
        scan = client.post("/api/library/rescan", headers=headers)
        assert scan.status_code == 200
        assert scan.json()["added"] == 3

        listed = client.get("/api/library", params={"q": "belgesel"}, headers=headers)
        assert listed.status_code == 200
        assert listed.json()["count"] == 2

        facets = client.get("/api/library/facets", headers=headers)
        assert facets.status_code == 200
        assert facets.json()["types"]["video"] == 2
        assert facets.json()["types"]["audio"] == 1

        # Update favorite, rating, and tags
        first_id = listed.json()["items"][0]["id"]
        upd = client.patch(
            f"/api/library/{first_id}",
            json={"favorite": True, "rating": 5, "tags": ["arsiv", "hd"]},
            headers=headers,
        )
        assert upd.status_code == 200
        assert upd.json()["item"]["favorite"] is True
        assert upd.json()["item"]["tags"] == ["arsiv", "hd"]

        # Duplicates detected and resolved to trash
        dups = client.get("/api/library/duplicates", headers=headers)
        assert dups.status_code == 200
        assert dups.json()["count"] == 1
        grp = dups.json()["groups"][0]
        keep_id = grp["recommendedKeepId"]
        remove_ids = [x["id"] for x in grp["items"] if x["id"] != keep_id]
        resolved = client.post(
            "/api/library/duplicates/resolve",
            json={"keep": keep_id, "remove": remove_ids},
            headers=headers,
        )
        assert resolved.status_code == 200
        assert resolved.json()["removedCount"] == 1
        assert len(list((tmp_path / "trash").glob("*"))) == 1

        # Storage & activity stats
        st = client.get("/api/stats/storage", headers=headers)
        assert st.status_code == 200
        assert st.json()["itemCount"] == 2
        act = client.get("/api/stats/activity", params={"range": "7d"}, headers=headers)
        assert act.status_code == 200
        assert act.json()["range"] == "7d"


def test_subscription_opml_export_import_and_mark_seen(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app, headers, _dl_dir = _make_client(tmp_path, monkeypatch)
    xml = export_subscriptions_opml([{"title": "Kanal 1", "url": "https://www.youtube.com/@kanal1"}])
    parsed = parse_subscriptions_opml(xml)
    assert parsed == [{"url": "https://www.youtube.com/@kanal1", "title": "Kanal 1"}]

    with client:
        monkeypatch.setattr(
            app.state.router,
            "extract_items_page",
            lambda url, **kw: {"items": [{"id": "m1", "url": "https://youtu.be/m1", "title": "V1"}], "title": "Kanal 1"},
        )
        imp = client.post(
            "/api/subscriptions/import",
            files={"file": ("subs.opml", xml.encode("utf-8"), "application/xml")},
            headers=headers,
        )
        assert imp.status_code == 200
        assert imp.json()["imported"] == 1
        sub_id = imp.json()["subscriptions"][0]["id"]

        exp = client.get("/api/subscriptions/export.opml", headers=headers)
        assert exp.status_code == 200
        assert "https://www.youtube.com/@kanal1" in exp.text

        seen = client.post(f"/api/subscriptions/{sub_id}/mark-all-seen", headers=headers)
        assert seen.status_code == 200
        assert seen.json()["markedCount"] == 1

        items = client.get(f"/api/subscriptions/{sub_id}/items", headers=headers)
        assert items.status_code == 200
        assert len(items.json()["items"]) == 1
