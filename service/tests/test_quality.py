from __future__ import annotations

from pathlib import Path

from savekit_service.config import UserSettings
from savekit_service.db import Database
from savekit_service.engines.ytdlp_engine import YtDlpEngine
from savekit_service.jobs import _final_size_fields
from savekit_service.models import DownloadOptions


def test_compatible_no_longer_caps_resolution_at_h264():
    sel = YtDlpEngine._build_format_selector(YtDlpEngine.__new__(YtDlpEngine), DownloadOptions(), "youtube")
    assert "avc1" not in sel  # H.264-only filter is gone
    sort = YtDlpEngine._format_sort(DownloadOptions(codecPreference="compatible"))
    assert sort[0] == "res" and "vcodec:h264" in sort  # resolution first, H.264 only breaks ties
    assert YtDlpEngine._format_sort(DownloadOptions(mode="audio")) == []


def test_height_choice_still_limits():
    sel = YtDlpEngine._build_format_selector(
        YtDlpEngine.__new__(YtDlpEngine), DownloadOptions(quality="720p"), "youtube"
    )
    assert "[height<=720]" in sel


def test_old_youtube_preset_is_upgraded_but_custom_one_kept(tmp_path: Path):
    db = Database(tmp_path / "s.db")
    s = UserSettings()
    s.presets["youtube"] = {
        "mode": "video", "quality": "1080p", "container": "mp4",
        "codecPreference": "compatible", "embedMetadata": True, "embedThumbnail": True,
    }
    db.save_settings(s)
    assert db.get_settings().presets["youtube"]["quality"] == "best"

    s2 = db.get_settings()
    s2.presets["youtube"]["quality"] = "720p"  # the user's own choice
    db.save_settings(s2)
    assert db.get_settings().presets["youtube"]["quality"] == "720p"
    assert UserSettings().presets["youtube"]["quality"] == "best"


def test_completed_size_is_the_file_on_disk(tmp_path: Path):
    f = tmp_path / "v.mp4"
    f.write_bytes(b"x" * 5000)
    assert _final_size_fields({"files": [str(f)], "outputPath": str(f)}) == {"totalBytes": 5000, "downloadedBytes": 5000}
    assert _final_size_fields({"outputPath": str(tmp_path / "missing.mp4")}) == {}
