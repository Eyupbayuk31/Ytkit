from __future__ import annotations

from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.engines.ffmpeg_manager import build_audio_postprocess_args, build_square_thumbnail_args
from savekit_service.engines.ytdlp_engine import YtDlpEngine
from savekit_service.models import DownloadOptions
from savekit_service.notifications import build_failed_xml
from savekit_service.uri_scheme import dispatch_uri_to_running_service, parse_savekit_uri


def _make_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[TestClient, Any, dict[str, str]]:
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_TRASH_DIR", str(tmp_path / "trash"))
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    app.state.jobs.engine_runner = lambda *args, **kwargs: {
        "engine": "fake",
        "platform": "youtube",
        "title": "Fake Video",
        "files": [],
        "outputPath": str(tmp_path / "dl"),
    }
    headers = {"X-SaveKit-Token": cfg.token}
    return TestClient(app), app, headers


def test_subscriptions_crud_and_check_now_dedupes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app, headers = _make_client(tmp_path, monkeypatch)
    with client:
        # SSRF rejection
        bad = client.post("/api/subscriptions", json={"url": "http://127.0.0.1/feed"}, headers=headers)
        assert bad.status_code == 400

        # Create subscription
        created = client.post(
            "/api/subscriptions",
            json={
                "url": "https://www.youtube.com/@demo/videos",
                "title": "Demo Kanal",
                "intervalMin": 120,
                "filters": {"excludeShorts": True},
            },
            headers=headers,
        )
        assert created.status_code == 201
        sub = created.json()["subscription"]
        sub_id = sub["id"]
        assert sub["platform"] == "youtube"
        assert sub["intervalMin"] == 120

        # Seed archive with one item so it's skipped
        app.state.db.record_archive("youtube", "vid_old", "https://youtu.be/vid_old", "x.mp4")

        # Fake router page extraction
        def _fake_items_page(url: str, *, offset: int = 0, limit: int = 20, cookiefile=None):
            return {
                "url": url,
                "platform": "youtube",
                "title": "Demo Kanal",
                "items": [
                    {"id": "vid_old", "title": "Archived", "url": "https://www.youtube.com/watch?v=vid_old", "duration": 200},
                    {"id": "vid_short", "title": "Short #shorts", "url": "https://www.youtube.com/shorts/vid_short", "duration": 30},
                    {"id": "vid_new", "title": "Fresh Video", "url": "https://www.youtube.com/watch?v=vid_new", "duration": 300},
                ],
            }

        monkeypatch.setattr(app.state.router, "extract_items_page", _fake_items_page)

        chk1 = client.post(f"/api/subscriptions/{sub_id}/check-now", headers=headers)
        assert chk1.status_code == 200
        assert chk1.json()["newCount"] == 1
        assert chk1.json()["jobs"][0]["subscriptionId"] == sub_id

        # Second check should see zero new items because vid_new is now in subscription_seen
        chk2 = client.post(f"/api/subscriptions/{sub_id}/check-now", headers=headers)
        assert chk2.status_code == 200
        assert chk2.json()["newCount"] == 0

        # Patch & delete
        patched = client.patch(f"/api/subscriptions/{sub_id}", json={"enabled": False}, headers=headers)
        assert patched.status_code == 200
        assert patched.json()["subscription"]["enabled"] is False

        deleted = client.delete(f"/api/subscriptions/{sub_id}", headers=headers)
        assert deleted.status_code == 200
        assert client.get("/api/subscriptions", headers=headers).json()["subscriptions"] == []


def test_ytdlp_and_ffmpeg_postprocessing_options(tmp_path: Path) -> None:
    assert build_audio_postprocess_args(normalize=False, trim_silence=False) == []
    assert build_audio_postprocess_args(normalize=True, trim_silence=True) == [
        "-af",
        "silenceremove=start_periods=1:start_silence=0.5:start_threshold=-40dB,loudnorm",
    ]
    assert build_square_thumbnail_args() == ["-vf", "crop='min(iw,ih)':'min(iw,ih)'"]

    engine = YtDlpEngine()

    # Video with ASS subtitles, splitChapters, selectedChapters, SponsorBlock remove
    opts_video = engine.build_download_opts(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        options=DownloadOptions(
            mode="video",
            subtitles=["tr"],
            subtitleFormat="ass",
            embedSubtitles=True,
            splitChapters=True,
            selectedChapters=[0, 2],
            sponsorblockAction="remove",
            sponsorblockCategories=["sponsor", "intro"],
        ),
        download_root=tmp_path,
        filename_template="{title}.{ext}",
    )
    pp_keys = [pp["key"] for pp in opts_video["postprocessors"]]
    assert "FFmpegSubtitlesConvertor" in pp_keys
    assert "FFmpegEmbedSubtitle" in pp_keys
    assert "FFmpegSplitChapters" in pp_keys
    assert "SponsorBlock" in pp_keys
    assert "ModifyChapters" in pp_keys
    assert opts_video["subtitlesformat"] == "ass"
    # Verify selectedChapters download_ranges callable
    ranges = opts_video["download_ranges"](
        {
            "chapters": [
                {"title": "Intro", "start_time": 0, "end_time": 30},
                {"title": "Middle", "start_time": 30, "end_time": 120},
                {"title": "Outro", "start_time": 120, "end_time": 150},
            ]
        },
        None,
    )
    assert len(ranges) == 2
    assert [r["title"] for r in ranges] == ["Intro", "Outro"]

    # Audio with loudnorm, trimSilence, and squareThumbnail
    opts_audio = engine.build_download_opts(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        options=DownloadOptions(
            mode="audio",
            audioFormat="mp3",
            embedThumbnail=True,
            audioNormalize=True,
            trimSilence=True,
            squareThumbnail=True,
        ),
        download_root=tmp_path,
        filename_template="{title}.{ext}",
    )
    assert "extractaudio" in opts_audio["postprocessor_args"]
    assert "loudnorm" in opts_audio["postprocessor_args"]["extractaudio"][1]
    assert "thumbnailsconvertor" in opts_audio["postprocessor_args"]
    audio_pp_keys = [pp["key"] for pp in opts_audio["postprocessors"]]
    assert "FFmpegThumbnailsConvertor" in audio_pp_keys
    assert audio_pp_keys.index("FFmpegThumbnailsConvertor") < audio_pp_keys.index("EmbedThumbnail")


def test_library_fts5_search_and_tag_filter(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app, headers = _make_client(tmp_path, monkeypatch)
    with client:
        app.state.db.create_job(
            job_id="job_fts1",
            url="https://www.youtube.com/watch?v=fts1",
            platform="youtube",
            options={},
            title="Anadolu Belgeseli Bölüm 1",
            tags=["belgesel", "arsiv"],
        )
        app.state.db.update_job("job_fts1", uploader="TRT Belgesel")
        app.state.db.create_job(
            job_id="job_fts2",
            url="https://www.youtube.com/watch?v=fts2",
            platform="instagram",
            options={},
            title="Kedi Videosu",
            tags=["komik"],
        )

        res = client.get("/api/library/search", params={"q": "Anadolu"}, headers=headers)
        assert res.status_code == 200
        assert [j["id"] for j in res.json()["jobs"]] == ["job_fts1"]

        res_uploader = client.get("/api/library/search", params={"q": "TRT"}, headers=headers)
        assert [j["id"] for j in res_uploader.json()["jobs"]] == ["job_fts1"]

        res_tag = client.get("/api/library/search", params={"tag": "komik"}, headers=headers)
        assert [j["id"] for j in res_tag.json()["jobs"]] == ["job_fts2"]


def test_storage_status_quota_warning_and_cleanup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app, headers = _make_client(tmp_path, monkeypatch)
    dl_dir = tmp_path / "dl"
    dl_dir.mkdir(parents=True, exist_ok=True)
    old_file = dl_dir / "old_video.mp4"
    old_file.write_bytes(b"x" * 2048)
    new_file = dl_dir / "new_video.mp4"
    new_file.write_bytes(b"y" * 1024)

    with client:
        # Configure downloadDir + tiny quota so quotaWarning triggers
        patch_res = client.patch(
            "/api/settings",
            json={"downloadDir": str(dl_dir), "storageQuotaGb": 0.000001},
            headers=headers,
        )
        assert patch_res.status_code == 200

        status_res = client.get("/api/storage/status", headers=headers)
        assert status_res.status_code == 200
        st = status_res.json()
        assert st["fileCount"] == 2
        assert st["usedBytes"] == 3072
        assert st["quotaWarning"] is True

        # Insert an old completed job and a recent completed job
        old_iso = (datetime.now(timezone.utc) - timedelta(days=45)).isoformat()
        now_iso = datetime.now(timezone.utc).isoformat()
        app.state.db.create_job(job_id="job_old", url="https://youtu.be/old", platform="youtube", options={}, title="Old")
        app.state.db.update_job(
            "job_old",
            status="completed",
            outputPath=str(old_file),
            outputFiles=[str(old_file)],
            completedAt=old_iso,
        )
        app.state.db.create_job(job_id="job_new", url="https://youtu.be/new", platform="youtube", options={}, title="New")
        app.state.db.update_job(
            "job_new",
            status="completed",
            outputPath=str(new_file),
            outputFiles=[str(new_file)],
            completedAt=now_iso,
        )

        # Dry run leaves file untouched
        dry = client.post("/api/storage/cleanup", json={"olderThanDays": 30, "dryRun": True}, headers=headers)
        assert dry.status_code == 200
        assert dry.json()["candidateCount"] == 1
        assert dry.json()["trashedCount"] == 0
        assert old_file.exists()

        # Real run moves old_file to trash, keeps new_file
        real = client.post("/api/storage/cleanup", json={"olderThanDays": 30, "dryRun": False}, headers=headers)
        assert real.status_code == 200
        assert real.json()["trashedCount"] == 1
        assert not old_file.exists()
        assert new_file.exists()
        trash_files = list((tmp_path / "trash").glob("*"))
        assert len(trash_files) == 1


def test_uri_scheme_parse_dispatch_and_toast_xml(tmp_path: Path) -> None:
    assert parse_savekit_uri("savekit://retry/job_12345") == {"action": "retry", "jobId": "job_12345"}
    assert parse_savekit_uri("savekit://open-panel") == {"action": "open_panel"}
    assert parse_savekit_uri("savekit://inspect?url=https%3A%2F%2Fyoutu.be%2Fabc") == {
        "action": "inspect",
        "url": "https://youtu.be/abc",
    }
    assert parse_savekit_uri("https://example.com") is None

    xml = build_failed_xml({"id": "job_fail_99", "title": "Bozuk Video", "error": "Ağ hatası"})
    assert 'arguments="savekit://retry/job_fail_99"' in xml
    assert "Tekrar dene" in xml

    captured: list[tuple[str, str | None]] = []

    class _FakeResp:
        status = 202

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def _fake_open(req, timeout=5):
        captured.append((req.full_url, req.get_header("X-savekit-token")))
        return _FakeResp()

    cfg = ServiceConfig(data_dir=tmp_path / "uri_data")
    ok, _msg = dispatch_uri_to_running_service("savekit://retry/job_fail_99", cfg, opener=_fake_open)
    assert ok is True
    assert captured == [(f"http://127.0.0.1:{cfg.port}/api/jobs/job_fail_99/retry", cfg.token)]


def test_scoped_api_tokens_enforce_scope_and_revoke(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _app, headers = _make_client(tmp_path, monkeypatch)
    with client:
        res = client.post("/api/tokens", json={"name": "AutoHotkey", "scopes": ["download"]}, headers=headers)
        assert res.status_code == 201
        raw_tok = res.json()["token"]
        tok_id = res.json()["record"]["id"]
        assert raw_tok.startswith("sk_tok_")

        scoped_headers = {"X-SaveKit-Token": raw_tok}

        # Scoped download token can start download and list jobs
        dl = client.post("/api/download", json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"}, headers=scoped_headers)
        assert dl.status_code == 202
        jobs_res = client.get("/api/jobs", headers=scoped_headers)
        assert jobs_res.status_code == 200

        # Scoped token CANNOT read/modify settings or manage tokens -> 403
        assert client.get("/api/settings", headers=scoped_headers).status_code == 403
        assert client.put("/api/settings", json={"maxConcurrent": 5}, headers=scoped_headers).status_code == 403
        assert client.get("/api/tokens", headers=scoped_headers).status_code == 403

        # Listed token never leaks raw plaintext
        listed = client.get("/api/tokens", headers=headers).json()["tokens"]
        assert len(listed) == 1
        assert "token" not in listed[0]
        assert listed[0]["lastUsedAt"] is not None

        # Revoke -> 401
        rev = client.delete(f"/api/tokens/{tok_id}", headers=headers)
        assert rev.status_code == 200
        assert client.post("/api/download", json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"}, headers=scoped_headers).status_code == 401
