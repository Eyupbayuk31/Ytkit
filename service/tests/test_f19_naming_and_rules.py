from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import DownloadRule, RuleAction, RuleCondition, ServiceConfig
from savekit_service.naming import render_template_path, resolve_conflict, to_ytdlp_outtmpl
from savekit_service.rules import RuleEvaluationContext, evaluate_rules, safe_regex_search


def test_naming_tokens_modifiers_and_windows_safety(tmp_path: Path):
    meta = {
        "platform": "youtube",
        "uploader": "",
        "title": "CON: Çok Uzun Bir Video Başlığı 🎬🔥",
        "id": "abc123",
        "uploadDate": "20261215",
        "resolution": "1080p",
        "fps": 60,
        "vcodec": "avc1",
        "duration": 95,
        "ext": "mp4",
    }

    # Truncation + fallback + date format + stripEmoji
    p, warnings = render_template_path(
        "{platform}/{uploader|Anonim}/{date:%Y-%m}/{id}_{title:15}_{resolution}.{ext}",
        meta,
        tmp_path,
        strip_emoji=True,
    )
    assert warnings == []
    rel = p.relative_to(tmp_path)
    assert rel.parts[0] == "youtube"
    assert rel.parts[1] == "Anonim"
    assert rel.parts[2] == "2026-12"
    assert "🎬" not in p.name
    assert p.suffix == ".mp4"
    assert "1080p" in p.name

    # Reserved Windows filename sanitized
    p_res, _ = render_template_path("{title}.{ext}", {"title": "CON", "ext": "mp4"}, tmp_path)
    assert p_res.stem == "_CON"

    # Path traversal blocked
    p_trav, trav_warnings = render_template_path("../../evil/{title}.{ext}", {"title": "ok", "ext": "mp4"}, tmp_path)
    assert p_trav.relative_to(tmp_path)
    assert any(".." in w for w in trav_warnings)

    # 240-char path length limit keeps extension
    long_title = "A" * 300
    p_long, len_warnings = render_template_path(
        "{platform}/{title}.{ext}",
        {"platform": "youtube", "title": long_title, "ext": "mkv"},
        tmp_path,
        max_path_len=240,
    )
    assert len(str(p_long)) <= 240
    assert p_long.suffix == ".mkv"
    assert len_warnings

    # yt-dlp outtmpl conversion stays inside download_root
    yt_out = to_ytdlp_outtmpl("{platform}/{date:%Y-%m}/{title:40}.{ext}", platform="youtube", download_root=tmp_path)
    assert str(tmp_path.resolve()) in yt_out
    assert "%(title|untitled).40s" in yt_out


def test_conflict_policies(tmp_path: Path):
    existing = tmp_path / "video.mp4"
    existing.write_bytes(b"1")

    p_rename, skipped = resolve_conflict(existing, "rename")
    assert not skipped and p_rename == tmp_path / "video (2).mp4"

    p_skip, skipped = resolve_conflict(existing, "skip")
    assert skipped and p_skip is None

    p_over, skipped = resolve_conflict(existing, "overwrite")
    assert not skipped and p_over == existing


def test_rule_engine_matching_and_regex_safety():
    rules = [
        DownloadRule(
            id="r_shorts",
            name="YouTube Shorts",
            condition=RuleCondition(platform="youtube", durationLt=60),
            action=RuleAction(folder="Shorts", tags=["shorts"]),
        ),
        DownloadRule(
            id="r_music",
            name="Müzik",
            condition=RuleCondition(mediaType="audio"),
            action=RuleAction(folder="Muzik", template="{uploader}/{title}.{ext}", tags=["muzik"]),
        ),
        DownloadRule(
            id="r_podcast",
            name="Podcast",
            condition=RuleCondition(titleMatches=r"podcast|bölüm\s+\d+"),
            action=RuleAction(folder="Podcastler", tags=["podcast"]),
        ),
    ]

    m1 = evaluate_rules(rules, RuleEvaluationContext(platform="youtube", media_type="video", duration=45, title="Kısa"))
    assert m1 is not None and m1.rule_id == "r_shorts" and m1.folder == "Shorts"

    m2 = evaluate_rules(rules, RuleEvaluationContext(platform="soundcloud", media_type="audio", duration=200, title="Track"))
    assert m2 is not None and m2.rule_id == "r_music" and m2.template == "{uploader}/{title}.{ext}"

    m3 = evaluate_rules(rules, RuleEvaluationContext(platform="youtube", media_type="video", duration=1800, title="Bölüm 12 Söyleşi"))
    assert m3 is not None and m3.rule_id == "r_podcast"

    m4 = evaluate_rules(rules, RuleEvaluationContext(platform="vimeo", media_type="video", duration=300, title="Normal"))
    assert m4 is None

    # Dangerous nested quantifier regex is rejected cleanly
    assert safe_regex_search("(a+)+$", "aaaaaaaaaaaaaaaaaaaa!") is False
    assert safe_regex_search("x" * 201, "x" * 250) is False


def test_api_naming_preview_rules_on_enqueue_and_reorganize_undo(tmp_path: Path, monkeypatch):
    dl_dir = tmp_path / "dl"
    dl_dir.mkdir()
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl_dir))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    app.state.jobs.engine_runner = lambda **kw: {
        "engine": "mock",
        "title": "Kısa Klip",
        "outputPath": str(dl_dir / "kisa.mp4"),
        "files": [str(dl_dir / "kisa.mp4")],
    }

    with TestClient(app) as c:
        # Preview endpoint
        prev = c.post(
            "/api/naming/preview",
            headers=headers,
            json={"template": "{platform}/{year}/{title:20}.{ext}"},
        )
        assert prev.status_code == 200
        assert prev.json()["relativePath"].startswith("youtube")
        assert prev.json()["warnings"] == []

        # Save a rule and enqueue a matching job
        c.patch(
            "/api/settings",
            headers=headers,
            json={
                "rules": [
                    {
                        "id": "shorts",
                        "name": "Shorts Klasörü",
                        "enabled": True,
                        "condition": {"platform": "youtube", "durationLt": 60},
                        "action": {"folder": "Shorts", "tags": ["short-clip"]},
                    }
                ]
            },
        )
        r = c.post(
            "/api/download",
            headers=headers,
            json={
                "url": "https://www.youtube.com/watch?v=short1",
                "title": "Kısa Klip",
                "duration": 30,
                "options": {"mode": "video"},
            },
        )
        assert r.status_code == 202
        job = r.json()["job"]
        assert job["appliedRule"] == "Shorts Klasörü"
        assert job["options"]["targetFolder"] == "Shorts"
        assert "short-clip" in job["tags"]

        # Seed a real file on disk for reorganize + undo
        orig_file = dl_dir / "old_name.mp4"
        orig_file.write_bytes(b"VIDEO_BYTES")
        app.state.db.create_job(
            job_id="j_reorg",
            url="https://www.youtube.com/watch?v=r1",
            platform="youtube",
            title="Düzenlenecek Video",
            options={},
        )
        app.state.db.update_job(
            "j_reorg",
            status="completed",
            uploader="KanalX",
            outputPath=str(orig_file),
            outputFiles=[str(orig_file)],
            completedAt="2026-12-15T10:00:00+00:00",
        )

        # Dry run leaves file untouched
        dry = c.post(
            "/api/library/reorganize",
            headers=headers,
            json={"template": "{platform}/{uploader}/{title}.{ext}", "ids": ["j_reorg"], "dryRun": True},
        )
        assert dry.status_code == 200
        assert dry.json()["count"] == 1
        assert orig_file.exists()

        # Real reorganize moves file and updates DB
        real = c.post(
            "/api/library/reorganize",
            headers=headers,
            json={"template": "{platform}/{uploader}/{title}.{ext}", "ids": ["j_reorg"], "dryRun": False},
        )
        assert real.status_code == 200
        op_id = real.json()["opId"]
        assert op_id
        new_path = Path(real.json()["items"][0]["newPath"])
        assert new_path.exists()
        assert not orig_file.exists()
        assert app.state.db.get_job("j_reorg")["outputPath"] == str(new_path)

        # Undo restores original file and DB path
        undo = c.post(f"/api/library/reorganize/{op_id}/undo", headers=headers)
        assert undo.status_code == 200
        assert undo.json()["restored"] == 1
        assert orig_file.exists()
        assert not new_path.exists()
        assert app.state.db.get_job("j_reorg")["outputPath"] == str(orig_file)
