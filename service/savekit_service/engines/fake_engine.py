"""Deterministic offline fake engine for E2E smoke tests (`SAVEKIT_FAKE_ENGINE=1`, F33.3)."""

from __future__ import annotations

import hashlib
import threading
import time
from pathlib import Path
from typing import Any, Callable

from ..models import DownloadOptions, FormatInfo, MediaInfoResponse, ThumbnailInfo
from .ytdlp_engine import detect_platform


class FakeEngineRouter:
    """Drop-in offline replacement for EngineRouter when SAVEKIT_FAKE_ENGINE=1."""

    def extract_info(
        self,
        url: str,
        *,
        cookiefile: Path | None = None,
        hint: str | None = None,
    ) -> MediaInfoResponse:
        platform = detect_platform(url)
        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:8]
        return MediaInfoResponse(
            url=url,
            platform=platform,
            engine="fake",
            mediaType="video",
            id=f"fake_{digest}",
            title=f"SaveKit Test Video {digest}",
            uploader="SaveKit E2E",
            uploadDate="20261218",
            duration=42.0,
            thumbnails=[ThumbnailInfo(url="https://example.com/thumb.jpg", width=1280, height=720)],
            formats=[
                FormatInfo(
                    formatId="fake_1080p",
                    label="1080p",
                    ext="mp4",
                    width=1920,
                    height=1080,
                    fps=30,
                    vcodec="avc1",
                    acodec="mp4a",
                    codecGroup="compatible",
                    filesizeApprox=4096,
                    hasVideo=True,
                    hasAudio=True,
                )
            ],
            audioFormats=[],
            subtitles=[],
            chapters=[],
            items=[],
        )

    def extract_items_page(
        self,
        url: str,
        *,
        offset: int = 0,
        limit: int = 50,
        cookiefile: Path | None = None,
    ) -> dict[str, Any]:
        platform = detect_platform(url)
        return {
            "url": url,
            "platform": platform,
            "title": "SaveKit Test List",
            "offset": offset,
            "limit": limit,
            "total": 1,
            "hasMore": False,
            "items": [
                {
                    "index": 1,
                    "id": "fake_item_1",
                    "title": "SaveKit Test Video 1",
                    "url": "https://www.youtube.com/watch?v=fakeItem001",
                    "mediaType": "video",
                    "duration": 42.0,
                }
            ],
        }

    def download(
        self,
        url: str,
        *,
        options: DownloadOptions,
        download_root: Path,
        filename_template: str,
        progress_cb: Callable[[dict[str, Any]], None],
        cancel_event: threading.Event,
        pause_event: threading.Event,
        cookiefile: Path | None = None,
        archive_path: Path | None = None,
        items: list[int] | None = None,
        rate_limit_bps: int | None = None,
        profile_delay_sec: float = 0.0,
    ) -> dict[str, Any]:
        platform = detect_platform(url)
        digest = hashlib.sha1(url.encode("utf-8")).hexdigest()[:8]
        title = f"SaveKit Test Video {digest}"
        ext = options.audioFormat if options.mode == "audio" else (options.container or "mp4")
        out_dir = download_root / (options.targetFolder or "")
        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / f"savekit_fake_{digest}.{ext}"

        progress_cb(
            {
                "stage": "downloading",
                "progress": 50.0,
                "downloadedBytes": 1024,
                "totalBytes": 2048,
                "speedBps": 2048,
                "etaSeconds": 1,
                "title": title,
                "uploader": "SaveKit E2E",
            }
        )
        time.sleep(0.05)
        out_file.write_bytes(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + b"0" * 512)
        progress_cb({"stage": "processing", "progress": 99.0, "title": title, "uploader": "SaveKit E2E"})
        return {
            "engine": "fake",
            "platform": platform,
            "title": title,
            "uploader": "SaveKit E2E",
            "files": [str(out_file)],
            "outputPath": str(out_file),
            "engineAttempts": [{"engine": "fake", "ok": True, "error": None}],
        }
