from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig
from savekit_service.converter import (
    build_ffmpeg_convert_cmd,
    merge_bilingual_srt,
    parse_ffmpeg_progress_line,
    shift_srt_timestamps,
    srt_to_vtt,
)


def test_converter_whitelisted_recipes_and_progress_parser(tmp_path: Path) -> None:
    inp = tmp_path / "video.mp4"
    out = tmp_path / "out.mp4"

    cmd = build_ffmpeg_convert_cmd(ffmpeg_bin="ffmpeg", inputs=[inp], output_path=out, recipe="compat_h264")
    assert "+faststart" in cmd
    assert "libx264" in cmd

    cmd_sz = build_ffmpeg_convert_cmd(
        ffmpeg_bin="ffmpeg",
        inputs=[inp],
        output_path=out,
        recipe="target_size",
        params={"targetSizeMb": 8, "durationSec": 120},
    )
    assert "-b:v" in cmd_sz

    cmd_trim = build_ffmpeg_convert_cmd(
        ffmpeg_bin="ffmpeg",
        inputs=[inp],
        output_path=out,
        recipe="trim",
        params={"startSec": 10, "endSec": 25, "reencode": False},
    )
    assert "-c" in cmd_trim and "copy" in cmd_trim

    cmd_rot = build_ffmpeg_convert_cmd(
        ffmpeg_bin="ffmpeg", inputs=[inp], output_path=out, recipe="rotate", params={"degrees": 90}
    )
    assert "transpose=1" in cmd_rot

    with pytest.raises(ValueError):
        build_ffmpeg_convert_cmd(
            ffmpeg_bin="ffmpeg",
            inputs=[inp],
            output_path=out,
            recipe="custom",
            params={"vcodec": "evil;rm -rf /"},
        )

    assert parse_ffmpeg_progress_line("out_time_us=5000000", 10.0) == {"outTimeSec": 5.0, "progress": 50.0}
    assert parse_ffmpeg_progress_line("progress=end", 10.0) == {"progress": 100.0, "done": True}


def test_f28_subtitle_and_batch_image_tools_via_api(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    dl_dir = tmp_path / "dl"
    dl_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl_dir))

    # Create sample image inside download dir
    img_path = dl_dir / "photo.png"
    Image.new("RGB", (800, 600), color=(120, 40, 200)).save(img_path, "PNG")

    srt1 = "1\n00:00:01,000 --> 00:00:03,000\nMerhaba\n"
    srt2 = "1\n00:00:01,000 --> 00:00:03,000\nHello\n"
    assert "00:00:02,500" in shift_srt_timestamps(srt1, 1500)
    assert srt_to_vtt(srt1).startswith("WEBVTT")
    assert "Merhaba\nHello" in merge_bilingual_srt(srt1, srt2)

    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    with TestClient(app) as client:
        # Recipes & hwaccel endpoints
        rec = client.get("/api/convert/recipes", headers=headers)
        assert rec.status_code == 200
        assert "compat_h264" in rec.json()["builtin"]

        hw = client.get("/api/convert/hwaccel", headers=headers)
        assert hw.status_code == 200
        assert "available" in hw.json()

        # Path traversal blocked on /api/convert
        outside = tmp_path / "outside.mp4"
        outside.write_bytes(b"abc")
        bad_conv = client.post(
            "/api/convert",
            json={"inputs": [str(outside)], "recipe": "remux"},
            headers=headers,
        )
        assert bad_conv.status_code == 403

        # Subtitle tool endpoint
        sub_res = client.post(
            "/api/tools/subtitles",
            json={"action": "merge_bilingual", "srtText": srt1, "secondarySrtText": srt2},
            headers=headers,
        )
        assert sub_res.status_code == 200
        assert "Merhaba\nHello" in sub_res.json()["result"]

        # Batch image tool endpoint (resize + strip EXIF + convert to jpg)
        img_res = client.post(
            "/api/tools/images",
            json={"inputs": [str(img_path)], "targetFormat": "jpg", "stripExif": True, "maxWidth": 400},
            headers=headers,
        )
        assert img_res.status_code == 200
        assert img_res.json()["count"] == 1
        out_img = Path(img_res.json()["outputs"][0])
        assert out_img.exists()
        with Image.open(out_img) as check_im:
            assert check_im.width == 400

        # Transcription disabled by default
        tr_res = client.post(
            "/api/tools/transcribe",
            json={"inputId": str(img_path)},
            headers=headers,
        )
        assert tr_res.status_code == 400
