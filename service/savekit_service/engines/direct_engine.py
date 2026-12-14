from __future__ import annotations

import logging
import mimetypes
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable
from urllib.parse import unquote, urlparse

import httpx
from PIL import Image

from ..models import DownloadOptions, FormatInfo, MediaInfoResponse
from ..security import resolve_safe_output_path, sanitize_filename_part, validate_public_url
from .ytdlp_engine import DownloadCancelledError, EngineError, detect_platform

logger = logging.getLogger("savekit.direct")

DIRECT_MEDIA_PREFIXES = ("video/", "audio/", "image/")
DIRECT_EXTS = {
    ".mp4", ".webm", ".mkv", ".mov",
    ".mp3", ".m4a", ".ogg", ".opus", ".wav", ".flac",
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif",
}


class DirectDownloadEngine:
    """Direct HTTP(S) media downloader for plain .mp4/.mp3/.jpg URLs with SSRF redirect checks."""

    name = "direct"

    def _safe_redirect_hook(self, response: httpx.Response) -> None:
        if response.is_redirect and "location" in response.headers:
            target = str(response.next_request.url) if response.next_request else response.headers["location"]
            validate_public_url(target)

    def _filename_from_url(self, url: str, content_type: str | None) -> tuple[str, str]:
        parsed = urlparse(url)
        raw_name = unquote(Path(parsed.path).name) or "media"
        stem = sanitize_filename_part(Path(raw_name).stem, fallback="media")
        ext = Path(raw_name).suffix.lower()
        if not ext and content_type:
            ct_main = content_type.split(";")[0].strip().lower()
            guessed = mimetypes.guess_extension(ct_main)
            if guessed:
                ext = ".jpg" if guessed == ".jpe" else guessed
        if not ext:
            ext = ".bin"
        return stem, ext.lstrip(".")

    def extract_info(self, url: str, *, cookiefile: Path | None = None) -> MediaInfoResponse:
        validate_public_url(url)
        headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) SaveKit/0.1"}
        with httpx.Client(follow_redirects=True, timeout=20.0, event_hooks={"response": [self._safe_redirect_hook]}) as client:
            resp = client.head(url, headers=headers)
            if resp.status_code >= 400:
                resp = client.get(url, headers={**headers, "Range": "bytes=0-1023"})
            resp.raise_for_status()
            ct = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
            size_hdr = resp.headers.get("content-length")
            size = int(size_hdr) if size_hdr and size_hdr.isdigit() else None

        stem, ext = self._filename_from_url(url, ct)
        is_media = ct.startswith(DIRECT_MEDIA_PREFIXES) or f".{ext}" in DIRECT_EXTS
        if not is_media:
            raise EngineError(f"Doğrudan indirilebilir medya değil (Content-Type: {ct or 'bilinmiyor'}).")

        if ct.startswith("audio/") or f".{ext}" in {".mp3", ".m4a", ".ogg", ".opus", ".wav", ".flac"}:
            media_type = "audio"
        elif ct.startswith("image/") or f".{ext}" in {".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"}:
            media_type = "image"
        else:
            media_type = "video"

        return MediaInfoResponse(
            url=url,
            platform=detect_platform(url),
            engine=self.name,
            mediaType=media_type,  # type: ignore[arg-type]
            title=stem,
            formats=[
                FormatInfo(
                    formatId="direct",
                    label=f"Orijinal ({ext.upper()})",
                    ext=ext,
                    filesizeApprox=size,
                    hasVideo=media_type == "video",
                    hasAudio=media_type in ("video", "audio"),
                )
            ],
        )

    def download(
        self,
        url: str,
        *,
        options: DownloadOptions,
        download_root: Path,
        progress_cb: Callable[[dict[str, Any]], None],
        cancel_event: threading.Event,
        pause_event: threading.Event,
        rate_limit_bps: int | None = None,
    ) -> dict[str, Any]:
        validate_public_url(url)
        platform = detect_platform(url)
        today = datetime.now().strftime("%Y-%m-%d")
        headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) SaveKit/0.1"}

        with httpx.Client(follow_redirects=True, timeout=60.0, event_hooks={"response": [self._safe_redirect_hook]}) as client:
            with client.stream("GET", url, headers=headers) as resp:
                resp.raise_for_status()
                ct = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
                total_hdr = resp.headers.get("content-length")
                total_bytes = int(total_hdr) if total_hdr and total_hdr.isdigit() else None
                stem, ext = self._filename_from_url(str(resp.url), ct)
                # Same gate as extract_info: never save a web page (e.g. a YouTube watch page) as a "download".
                if ct == "text/html" or not (ct.startswith(DIRECT_MEDIA_PREFIXES) or f".{ext}" in DIRECT_EXTS):
                    raise EngineError(f"Doğrudan indirilebilir medya değil (Content-Type: {ct or 'bilinmiyor'}).")

                out_path = resolve_safe_output_path(
                    download_root,
                    [platform, f"{today}_{stem}.{ext}"],
                )
                out_path.parent.mkdir(parents=True, exist_ok=True)

                downloaded = 0
                started = time.monotonic()
                with out_path.open("wb") as fh:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        if cancel_event.is_set():
                            fh.close()
                            out_path.unlink(missing_ok=True)
                            raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
                        while pause_event.is_set():
                            if cancel_event.is_set():
                                fh.close()
                                out_path.unlink(missing_ok=True)
                                raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
                            time.sleep(0.25)

                        fh.write(chunk)
                        downloaded += len(chunk)
                        elapsed = max(0.001, time.monotonic() - started)
                        speed = downloaded / elapsed
                        if rate_limit_bps and rate_limit_bps > 0 and speed > rate_limit_bps:
                            sleep_for = (downloaded / rate_limit_bps) - elapsed
                            if sleep_for > 0:
                                time.sleep(min(sleep_for, 1.0))
                        pct = round((downloaded / total_bytes) * 100.0, 2) if total_bytes else 50.0
                        eta = int((total_bytes - downloaded) / speed) if (total_bytes and speed > 0) else None
                        progress_cb(
                            {
                                "stage": "downloading",
                                "progress": min(pct, 99.0),
                                "downloadedBytes": downloaded,
                                "totalBytes": total_bytes,
                                "speedBps": speed,
                                "etaSeconds": eta,
                                "title": stem,
                                "engine": self.name,
                            }
                        )

        # Optional image format conversion
        final_path = out_path
        if options.imageFormat != "original" and final_path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}:
            ext_map = {"jpg": ".jpg", "png": ".png", "webp": ".webp"}
            pil_map = {"jpg": "JPEG", "png": "PNG", "webp": "WEBP"}
            target_ext = ext_map.get(options.imageFormat)
            if target_ext and final_path.suffix.lower() != target_ext:
                converted = final_path.with_suffix(target_ext)
                with Image.open(final_path) as im:
                    if options.imageFormat == "jpg" and im.mode in ("RGBA", "P"):
                        im = im.convert("RGB")
                    im.save(converted, format=pil_map[options.imageFormat], quality=95)
                final_path.unlink(missing_ok=True)
                final_path = converted

        return {
            "engine": self.name,
            "platform": platform,
            "title": stem,
            "uploader": None,
            "files": [str(final_path)],
            "outputPath": str(final_path),
        }
