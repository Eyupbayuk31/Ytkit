from __future__ import annotations

import json
import logging
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

from PIL import Image

from ..models import DownloadOptions, MediaInfoResponse, MediaItemInfo, ThumbnailInfo
from ..security import sanitize_filename_part
from .ytdlp_engine import (
    AuthRequiredError,
    DownloadCancelledError,
    EngineError,
    classify_ytdlp_error,
    detect_platform,
    extract_domain,
)

logger = logging.getLogger("savekit.gallerydl")

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"}
VIDEO_EXTS = {".mp4", ".webm", ".mkv", ".mov", ".m4v"}
AUDIO_EXTS = {".mp3", ".m4a", ".ogg", ".opus", ".wav", ".flac"}


def _infer_media_type(ext: str | None) -> str:
    e = f".{(ext or '').lstrip('.').lower()}"
    if e in IMAGE_EXTS:
        return "image"
    if e in VIDEO_EXTS:
        return "video"
    if e in AUDIO_EXTS:
        return "audio"
    return "unknown"


class GalleryDlEngine:
    """Isolated gallery-dl wrapper using subprocess argument lists (never shell strings)."""

    name = "gallery-dl"

    def __init__(self, python_resolver: Callable[[], Path | None] | None = None) -> None:
        self._python_resolver = python_resolver

    def _base_cmd(self, cookiefile: Path | None = None) -> list[str]:
        py = self._python_resolver() if self._python_resolver is not None else None
        if py is None:
            if getattr(sys, "frozen", False):
                raise EngineError("gallery-dl için izole Python motor çalışma zamanı henüz kurulu değil.")
            py = Path(sys.executable)
        cmd = [str(py), "-m", "gallery_dl", "--no-colors"]
        if cookiefile and cookiefile.exists():
            cmd += ["--cookies", str(cookiefile)]
        return cmd

    def extract_info(self, url: str, *, cookiefile: Path | None = None) -> MediaInfoResponse:
        cmd = self._base_cmd(cookiefile) + ["--dump-json", "--range", "1-30", url]
        proc = subprocess.run(
            cmd,
            capture_output=True,
            encoding="utf-8", errors="replace",
            timeout=45,
            check=False,
        )
        stdout = (proc.stdout or "").strip()
        stderr = (proc.stderr or "").strip()

        if proc.returncode != 0 and not stdout:
            err = classify_ytdlp_error(stderr or f"gallery-dl exit {proc.returncode}", url)
            if "401" in stderr or "403" in stderr or "login" in stderr.lower() or "cookie" in stderr.lower():
                raise AuthRequiredError(stderr or "Oturum gerekli", reason="login_required", domain=extract_domain(url))
            raise err

        try:
            records = json.loads(stdout) if stdout else []
        except json.JSONDecodeError as exc:
            raise EngineError(f"gallery-dl JSON ayrıştırılamadı: {exc}") from exc

        platform = detect_platform(url)
        items: list[MediaItemInfo] = []
        thumbnails: list[ThumbnailInfo] = []
        title: str | None = None
        uploader: str | None = None
        upload_date: str | None = None
        has_images = False
        has_videos = False

        idx = 0
        abort_errors: list[str] = []
        for rec in records if isinstance(records, list) else []:
            if not isinstance(rec, list) or len(rec) < 2:
                continue
            code = rec[0]
            if code == -1 and isinstance(rec[1], dict):
                abort_errors.append(f"{rec[1].get('error', 'Error')}: {rec[1].get('message', '')}")
                continue
            if code == 2 and isinstance(rec[1], dict):
                meta = rec[1]
                title = title or meta.get("description") or meta.get("title") or meta.get("content") or meta.get("filename")
                uploader = uploader or meta.get("username") or meta.get("author", {}).get("name") if isinstance(meta.get("author"), dict) else meta.get("author") or meta.get("user")
                if not upload_date and meta.get("date"):
                    upload_date = str(meta["date"])[:10].replace("-", "")
            elif code == 3 and len(rec) >= 3:
                media_url = str(rec[1])
                meta = rec[2] if isinstance(rec[2], dict) else {}
                idx += 1
                ext = str(meta.get("extension") or Path(urlparse(media_url).path).suffix.lstrip(".") or "jpg").lower()
                mtype = _infer_media_type(ext)
                if mtype == "image":
                    has_images = True
                elif mtype == "video":
                    has_videos = True

                item_title = str(
                    meta.get("filename")
                    or meta.get("title")
                    or meta.get("description")
                    or f"{platform}_{idx}"
                )[:120]
                if not title:
                    title = item_title
                if not uploader:
                    raw_author = meta.get("username") or meta.get("uploader") or meta.get("author")
                    if isinstance(raw_author, dict):
                        uploader = raw_author.get("name") or raw_author.get("nick")
                    elif raw_author:
                        uploader = str(raw_author)

                items.append(
                    MediaItemInfo(
                        index=idx,
                        id=str(meta.get("id") or meta.get("media_id") or idx),
                        title=item_title,
                        url=media_url,
                        mediaType=mtype,  # type: ignore[arg-type]
                        thumbnail=media_url if mtype == "image" else None,
                        width=meta.get("width"),
                        height=meta.get("height"),
                        ext=ext,
                    )
                )
                if mtype == "image" and len(thumbnails) < 6:
                    thumbnails.append(
                        ThumbnailInfo(url=media_url, width=meta.get("width"), height=meta.get("height"))
                    )

        if not items:
            err_msg = "; ".join(abort_errors) or stderr
            if err_msg and any(k in err_msg.lower() for k in ("login", "cookie", "401", "403", "private", "auth", "unavailable")):
                raise AuthRequiredError(err_msg, reason="login_required", domain=extract_domain(url))
            raise EngineError(err_msg or "gallery-dl bu URL için medya öğesi bulamadı.")

        if has_images and has_videos:
            media_type = "mixed"
        elif has_images:
            media_type = "image"
        else:
            media_type = "video"

        return MediaInfoResponse(
            url=url,
            platform=platform,
            engine=self.name,
            mediaType=media_type,  # type: ignore[arg-type]
            title=(title or f"{platform} galerisi")[:120],
            uploader=str(uploader) if uploader else None,
            uploadDate=upload_date,
            thumbnails=thumbnails,
            items=items,
        )

    def _convert_image_if_needed(self, path: Path, target_fmt: str) -> Path:
        if target_fmt == "original" or path.suffix.lower() not in IMAGE_EXTS:
            return path
        ext_map = {"jpg": ".jpg", "png": ".png", "webp": ".webp"}
        pil_map = {"jpg": "JPEG", "png": "PNG", "webp": "WEBP"}
        new_ext = ext_map.get(target_fmt)
        if not new_ext or path.suffix.lower() == new_ext:
            return path
        target_path = path.with_suffix(new_ext)
        with Image.open(path) as im:
            out_im = im.convert("RGB") if (target_fmt == "jpg" and im.mode in ("RGBA", "P")) else im
            out_im.save(target_path, format=pil_map[target_fmt], quality=95)
        try:
            path.unlink()
        except OSError:
            pass
        return target_path

    def download(
        self,
        url: str,
        *,
        options: DownloadOptions,
        download_root: Path,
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
        today = datetime.now().strftime("%Y-%m-%d")
        dest_dir = (download_root / sanitize_filename_part(platform) / today).resolve()
        dest_dir.mkdir(parents=True, exist_ok=True)

        cmd = self._base_cmd(cookiefile) + [
            "--dest", str(dest_dir),
            "--directory", "",
            "--write-info-json",
        ]
        if items:
            cmd += ["--range", ",".join(str(i) for i in items)]
        elif options.playlistRange:
            cmd += ["--range", options.playlistRange]
        if options.useArchive and archive_path is not None:
            gdl_archive = archive_path.parent / "gallery_dl_archive.sqlite3"
            cmd += ["--download-archive", str(gdl_archive)]
        if profile_delay_sec > 0:
            cmd += ["--sleep-request", str(profile_delay_sec)]
        if rate_limit_bps and rate_limit_bps > 0:
            cmd += ["-o", f"downloader.rate={int(rate_limit_bps)}"]
        cmd.append(url)

        progress_cb({"stage": "downloading", "progress": 10.0, "engine": self.name})
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            encoding="utf-8", errors="replace",
        )

        downloaded_paths: list[Path] = []
        stderr_lines: list[str] = []

        def _drain_stderr() -> None:
            assert proc.stderr is not None
            for line in proc.stderr:
                stderr_lines.append(line.strip())

        err_thread = threading.Thread(target=_drain_stderr, daemon=True)
        err_thread.start()

        assert proc.stdout is not None
        while True:
            if cancel_event.is_set():
                proc.terminate()
                raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
            while pause_event.is_set():
                if cancel_event.is_set():
                    proc.terminate()
                    raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
                time.sleep(0.25)

            line = proc.stdout.readline()
            if not line and proc.poll() is not None:
                break
            cleaned = line.strip().lstrip("# ").strip()
            if cleaned:
                p = Path(cleaned)
                if p.exists() and p.is_file() and not p.name.endswith(".json"):
                    converted = self._convert_image_if_needed(p, options.imageFormat)
                    downloaded_paths.append(converted)
                    progress_cb(
                        {
                            "stage": "downloading",
                            "progress": min(95.0, 15.0 + len(downloaded_paths) * 10.0),
                            "engine": self.name,
                        }
                    )

        err_thread.join(timeout=2.0)
        rc = proc.wait()

        # Cleanup sidecar json files written for metadata
        for meta_json in dest_dir.glob("*.json"):
            try:
                meta_json.unlink()
            except OSError:
                pass

        if rc != 0 and not downloaded_paths:
            err_text = " ".join(stderr_lines) or f"gallery-dl hata kodu: {rc}"
            if any(k in err_text.lower() for k in ("login", "cookie", "401", "403", "private")):
                raise AuthRequiredError(err_text, reason="login_required", domain=extract_domain(url))
            raise EngineError(err_text)

        files = [str(p) for p in downloaded_paths if p.exists()]
        return {
            "engine": self.name,
            "platform": platform,
            "title": downloaded_paths[0].stem if downloaded_paths else f"{platform} galerisi",
            "uploader": None,
            "files": files,
            "outputPath": files[-1] if files else str(dest_dir),
        }
