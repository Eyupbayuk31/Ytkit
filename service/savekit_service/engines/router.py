from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

from ..models import DownloadOptions, EngineAttempt, MediaInfoResponse
from .direct_engine import DIRECT_EXTS, DirectDownloadEngine
from .ffmpeg_manager import FFmpegManager
from .gallerydl_engine import AUDIO_EXTS, IMAGE_EXTS, GalleryDlEngine
from .ytdlp_engine import (
    AuthRequiredError,
    DownloadCancelledError,
    EngineError,
    ExtractorOutdatedError,
    YtDlpEngine,
    detect_platform,
)

logger = logging.getLogger("savekit.router")

IMAGE_HEAVY_PLATFORMS = {"pinterest"}


def _looks_like_direct_file(url: str) -> bool:
    suffix = Path(urlparse(url).path).suffix.lower()
    return suffix in DIRECT_EXTS


def _is_gallery_preferred(url: str, platform: str, hint: str | None = None) -> bool:
    if hint in ("image", "carousel", "gallery"):
        return True
    if platform in IMAGE_HEAVY_PLATFORMS:
        return True
    lower = url.lower()
    if platform == "reddit" and "/gallery/" in lower:
        return True
    if platform == "instagram" and ("/p/" in lower or "/stories/" in lower):
        return True
    return False


class EngineRouter:
    """Routes info extraction and downloads across yt-dlp -> gallery-dl -> direct download."""

    def __init__(self, ffmpeg: FFmpegManager) -> None:
        self.ffmpeg = ffmpeg
        self.ytdlp = YtDlpEngine(ffmpeg_location=ffmpeg.location_for_ytdlp())
        self.gallerydl = GalleryDlEngine()
        self.direct = DirectDownloadEngine()

    def _refresh_ffmpeg(self) -> None:
        self.ytdlp.ffmpeg_location = self.ffmpeg.location_for_ytdlp()

    def extract_info(
        self,
        url: str,
        *,
        cookiefile: Path | None = None,
        hint: str | None = None,
    ) -> MediaInfoResponse:
        self._refresh_ffmpeg()
        platform = detect_platform(url)
        attempts: list[EngineAttempt] = []
        auth_error: AuthRequiredError | None = None

        if _looks_like_direct_file(url):
            order = ["direct", "yt-dlp", "gallery-dl"]
        elif _is_gallery_preferred(url, platform, hint):
            # Still try yt-dlp first per spec unless hint explicitly requests image/gallery,
            # or fall through seamlessly to gallery-dl when yt-dlp finds no video / fails.
            order = ["yt-dlp", "gallery-dl", "direct"]
        else:
            order = ["yt-dlp", "gallery-dl", "direct"]

        for engine_name in order:
            try:
                if engine_name == "yt-dlp":
                    res = self.ytdlp.extract_info(url, cookiefile=cookiefile)
                    # If gallery-preferred platform (e.g. Instagram /p/ carousel) returned a single video or no formats,
                    # check if gallery-dl sees a richer multi-item carousel.
                    if _is_gallery_preferred(url, platform, hint) and not res.formats and not res.items:
                        raise EngineError("yt-dlp görsel/galeri öğesi döndürmedi; gallery-dl deneniyor.")
                    attempts.append(EngineAttempt(engine=engine_name, ok=True))
                    res.engineAttempts = attempts
                    logger.info("Info extracted via %s for %s", engine_name, platform)
                    return res
                elif engine_name == "gallery-dl":
                    res = self.gallerydl.extract_info(url, cookiefile=cookiefile)
                    attempts.append(EngineAttempt(engine=engine_name, ok=True))
                    res.engineAttempts = attempts
                    logger.info("Info extracted via %s for %s (%d items)", engine_name, platform, len(res.items))
                    return res
                elif engine_name == "direct":
                    res = self.direct.extract_info(url, cookiefile=cookiefile)
                    attempts.append(EngineAttempt(engine=engine_name, ok=True))
                    res.engineAttempts = attempts
                    logger.info("Info extracted via %s for %s", engine_name, platform)
                    return res
            except AuthRequiredError as exc:
                attempts.append(EngineAttempt(engine=engine_name, ok=False, error=str(exc)))
                auth_error = auth_error or exc
                logger.info("Engine %s requires auth for %s (%s)", engine_name, platform, exc.reason)
            except Exception as exc:
                attempts.append(EngineAttempt(engine=engine_name, ok=False, error=str(exc)[:240]))
                logger.info("Engine %s failed for %s: %s", engine_name, platform, str(exc)[:180])

        if auth_error is not None:
            raise auth_error
        summary = "; ".join(f"{a.engine}: {a.error}" for a in attempts)
        raise EngineError(f"Hiçbir motor bu URL'den medya çıkaramadı ({summary})")

    def extract_items_page(
        self,
        url: str,
        *,
        offset: int = 0,
        limit: int = 50,
        cookiefile: Path | None = None,
    ) -> dict[str, Any]:
        self._refresh_ffmpeg()
        return self.ytdlp.extract_items_page(url, offset=offset, limit=limit, cookiefile=cookiefile)

    def download(
        self,
        *,
        url: str,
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
        self._refresh_ffmpeg()
        platform = detect_platform(url)
        attempts: list[dict[str, Any]] = []
        auth_error: AuthRequiredError | None = None
        outdated_error: ExtractorOutdatedError | None = None

        if _looks_like_direct_file(url):
            order = ["direct", "yt-dlp", "gallery-dl"]
        elif options.mode == "image" or (platform in IMAGE_HEAVY_PLATFORMS and options.mode != "audio"):
            order = ["gallery-dl", "yt-dlp", "direct"]
        else:
            order = ["yt-dlp", "gallery-dl", "direct"]

        for engine_name in order:
            try:
                if engine_name == "yt-dlp":
                    res = self.ytdlp.download(
                        url,
                        options=options,
                        download_root=download_root,
                        filename_template=filename_template,
                        progress_cb=progress_cb,
                        cancel_event=cancel_event,
                        pause_event=pause_event,
                        cookiefile=cookiefile,
                        archive_path=archive_path,
                        items=items,
                        rate_limit_bps=rate_limit_bps,
                        profile_delay_sec=profile_delay_sec,
                    )
                elif engine_name == "gallery-dl":
                    res = self.gallerydl.download(
                        url,
                        options=options,
                        download_root=download_root,
                        progress_cb=progress_cb,
                        cancel_event=cancel_event,
                        pause_event=pause_event,
                        cookiefile=cookiefile,
                        archive_path=archive_path,
                        items=items,
                        rate_limit_bps=rate_limit_bps,
                        profile_delay_sec=profile_delay_sec,
                    )
                    # Optional TikTok photo slideshow -> MP4 merge
                    if options.slideshowToVideo and res.get("files"):
                        paths = [Path(f) for f in res["files"]]
                        imgs = [p for p in paths if p.suffix.lower() in IMAGE_EXTS]
                        auds = [p for p in paths if p.suffix.lower() in AUDIO_EXTS]
                        if len(imgs) >= 2:
                            out_mp4 = imgs[0].parent / f"{imgs[0].stem}_slideshow.mp4"
                            self.ffmpeg.combine_slideshow(imgs, auds[0] if auds else None, out_mp4)
                            res["files"].append(str(out_mp4))
                            res["outputPath"] = str(out_mp4)
                else:
                    res = self.direct.download(
                        url,
                        options=options,
                        download_root=download_root,
                        progress_cb=progress_cb,
                        cancel_event=cancel_event,
                        pause_event=pause_event,
                        rate_limit_bps=rate_limit_bps,
                    )

                # Optional X GIF conversion (MP4 -> true .gif)
                if options.gifConvert and res.get("outputPath"):
                    src_video = Path(res["outputPath"])
                    if src_video.exists() and src_video.suffix.lower() in {".mp4", ".webm", ".mov"}:
                        out_gif = src_video.with_suffix(".gif")
                        self.ffmpeg.convert_to_gif(src_video, out_gif)
                        res["files"].append(str(out_gif))
                        res["outputPath"] = str(out_gif)

                attempts.append({"engine": engine_name, "ok": True, "error": None})
                res["engineAttempts"] = attempts
                logger.info("Download completed via %s for %s", engine_name, platform)
                return res
            except DownloadCancelledError:
                raise
            except AuthRequiredError as exc:
                attempts.append({"engine": engine_name, "ok": False, "error": str(exc)[:240]})
                auth_error = auth_error or exc
            except ExtractorOutdatedError as exc:
                attempts.append({"engine": engine_name, "ok": False, "error": str(exc)[:240]})
                outdated_error = outdated_error or exc
            except Exception as exc:
                attempts.append({"engine": engine_name, "ok": False, "error": str(exc)[:240]})
                logger.info("Download engine %s failed for %s: %s", engine_name, platform, str(exc)[:180])

        if auth_error is not None:
            raise auth_error
        if outdated_error is not None:
            raise outdated_error
        summary = "; ".join(f"{a['engine']}: {a['error']}" for a in attempts)
        raise EngineError(f"İndirme tüm motorlarda başarısız oldu ({summary})")
