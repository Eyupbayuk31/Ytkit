from __future__ import annotations

import threading
from pathlib import Path
from unittest.mock import MagicMock

from savekit_service.engines.ffmpeg_manager import FFmpegManager
from savekit_service.engines.router import EngineRouter
from savekit_service.engines.ytdlp_engine import EngineError
from savekit_service.models import DownloadOptions, MediaInfoResponse, MediaItemInfo


def test_router_falls_back_from_ytdlp_to_gallerydl(tmp_path: Path):
    fm = FFmpegManager(tmp_path / "engines")
    router = EngineRouter(fm)

    router.ytdlp.extract_info = MagicMock(side_effect=EngineError("No video could be found in this tweet"))
    router.gallerydl.extract_info = MagicMock(
        return_value=MediaInfoResponse(
            url="https://x.com/NASA/status/1845873207980892425",
            platform="x",
            engine="gallery-dl",
            mediaType="image",
            title="NASA Photo",
            items=[
                MediaItemInfo(index=1, title="img1", url="https://pbs.twimg.com/media/abc.jpg", mediaType="image", ext="jpg"),
                MediaItemInfo(index=2, title="img2", url="https://pbs.twimg.com/media/def.jpg", mediaType="image", ext="jpg"),
            ],
        )
    )

    info = router.extract_info("https://x.com/NASA/status/1845873207980892425")
    assert info.engine == "gallery-dl"
    assert info.mediaType == "image"
    assert len(info.items) == 2
    assert [a.engine for a in info.engineAttempts] == ["yt-dlp", "gallery-dl"]
    assert info.engineAttempts[0].ok is False
    assert info.engineAttempts[1].ok is True


def test_router_prefers_direct_engine_for_plain_media_url(tmp_path: Path):
    fm = FFmpegManager(tmp_path / "engines")
    router = EngineRouter(fm)

    router.direct.extract_info = MagicMock(
        return_value=MediaInfoResponse(
            url="https://example.com/clip.mp4",
            platform="example",
            engine="direct",
            mediaType="video",
            title="clip",
        )
    )
    info = router.extract_info("https://example.com/clip.mp4")
    assert info.engine == "direct"
    assert len(info.engineAttempts) == 1


def test_router_download_fallback_records_engine_attempts(tmp_path: Path):
    fm = FFmpegManager(tmp_path / "engines")
    router = EngineRouter(fm)

    router.ytdlp.download = MagicMock(side_effect=EngineError("No video"))
    out_img = tmp_path / "photo.jpg"
    out_img.write_bytes(b"IMG")
    router.gallerydl.download = MagicMock(
        return_value={
            "engine": "gallery-dl",
            "platform": "x",
            "title": "photo",
            "uploader": "NASA",
            "files": [str(out_img)],
            "outputPath": str(out_img),
        }
    )

    res = router.download(
        url="https://x.com/NASA/status/1845873207980892425",
        options=DownloadOptions(mode="best"),
        download_root=tmp_path,
        filename_template="{platform}/{title}.{ext}",
        progress_cb=lambda d: None,
        cancel_event=threading.Event(),
        pause_event=threading.Event(),
    )
    assert res["engine"] == "gallery-dl"
    assert len(res["engineAttempts"]) == 2
    assert res["engineAttempts"][0]["engine"] == "yt-dlp"
    assert res["engineAttempts"][0]["ok"] is False
    assert res["engineAttempts"][1]["engine"] == "gallery-dl"
    assert res["engineAttempts"][1]["ok"] is True


def test_direct_download_refuses_html_page(tmp_path: Path, monkeypatch):
    """A web page (e.g. a YouTube watch page) must fail, not be saved as a "completed" download."""
    import httpx
    import pytest

    from savekit_service.engines import direct_engine

    monkeypatch.setattr(direct_engine, "validate_public_url", lambda url: url)
    real_client = httpx.Client

    def fake_client(*args, **kwargs):
        kwargs.pop("event_hooks", None)
        kwargs["transport"] = httpx.MockTransport(
            lambda request: httpx.Response(200, headers={"content-type": "text/html; charset=utf-8"}, text="<html></html>")
        )
        return real_client(*args, **kwargs)

    monkeypatch.setattr(direct_engine.httpx, "Client", fake_client)
    engine = direct_engine.DirectDownloadEngine()
    with pytest.raises(EngineError):
        engine.download(
            "https://www.youtube.com/watch?v=jNQXAC9IVRw",
            options=DownloadOptions(),
            download_root=tmp_path,
            progress_cb=lambda _: None,
            cancel_event=threading.Event(),
            pause_event=threading.Event(),
        )
    assert not any(p.is_file() for p in tmp_path.rglob("*"))
