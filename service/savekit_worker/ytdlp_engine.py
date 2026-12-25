from __future__ import annotations

import logging
import re
import shutil
import threading
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlparse

from .paths import to_ytdlp_outtmpl
from .filters import build_audio_postprocess_args, build_square_thumbnail_args

logger = logging.getLogger("savekit.ytdlp")


def _import_yt_dlp() -> Any:
    import yt_dlp  # type: ignore[import-untyped]

    return yt_dlp


class EngineError(Exception):
    pass


class AuthRequiredError(EngineError):
    def __init__(self, message: str, reason: str, domain: str) -> None:
        super().__init__(message)
        self.reason = reason
        self.domain = domain


class ExtractorOutdatedError(EngineError):
    pass


class DownloadCancelledError(EngineError):
    pass


AUTH_ERROR_PATTERNS = [
    ("age_restricted", re.compile(r"(sign in to confirm your age|age[- ]restricted|confirm your age)", re.I)),
    ("login_required", re.compile(r"(login required|must be logged in|sign in|cookies|private video|authentication required|members-only|account required)", re.I)),
    ("forbidden", re.compile(r"(http error 403|403 forbidden|http error 401|401 unauthorized)", re.I)),
]

EXTRACTOR_UPDATE_PATTERNS = re.compile(
    r"(unable to extract|signature extraction failed|nsig|sabr|challenge|403|extractor|unsupported url format changed|jsinterp)",
    re.I,
)


def detect_platform(url: str, extractor_key: str | None = None) -> str:
    host = (urlparse(url).hostname or "").lower()
    mapping = [
        ("youtube", ("youtube.com", "youtu.be", "music.youtube.com")),
        ("tiktok", ("tiktok.com",)),
        ("instagram", ("instagram.com",)),
        ("x", ("x.com", "twitter.com", "t.co")),
        ("facebook", ("facebook.com", "fb.watch", "fb.com")),
        ("reddit", ("reddit.com", "redd.it")),
        ("twitch", ("twitch.tv",)),
        ("vimeo", ("vimeo.com",)),
        ("soundcloud", ("soundcloud.com",)),
        ("pinterest", ("pinterest.com", "pin.it")),
        ("dailymotion", ("dailymotion.com", "dai.ly")),
        ("kick", ("kick.com",)),
        ("bilibili", ("bilibili.com", "b23.tv")),
    ]
    for name, domains in mapping:
        if any(host == d or host.endswith(f".{d}") for d in domains):
            return name
    if extractor_key:
        cleaned = re.sub(r"(tab|ie|user|playlist|reel|story)$", "", extractor_key.lower())
        if cleaned:
            return cleaned
    return host.replace("www.", "").split(".")[0] or "generic"


def extract_domain(url: str) -> str:
    host = (urlparse(url).hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    return host


def classify_ytdlp_error(message: str, url: str) -> EngineError:
    domain = extract_domain(url)
    for reason, pattern in AUTH_ERROR_PATTERNS:
        if pattern.search(message):
            # 403 on YouTube is often an outdated extractor rather than user auth
            if reason == "forbidden" and "youtube" in domain:
                return ExtractorOutdatedError(message)
            return AuthRequiredError(message, reason=reason, domain=domain)
    if EXTRACTOR_UPDATE_PATTERNS.search(message):
        return ExtractorOutdatedError(message)
    return EngineError(message)


class _SilentLogger:
    def debug(self, msg: str) -> None:
        if not msg.startswith("[debug] "):
            logger.debug("yt-dlp: %s", msg)

    def info(self, msg: str) -> None:
        logger.debug("yt-dlp: %s", msg)

    def warning(self, msg: str) -> None:
        logger.warning("yt-dlp: %s", msg)

    def error(self, msg: str) -> None:
        logger.error("yt-dlp: %s", msg)


def _codec_group(vcodec: str | None) -> str:
    vc = (vcodec or "").lower()
    if vc.startswith(("avc", "h264", "mp4v")):
        return "compatible"
    if vc.startswith(("av01", "vp9", "vp09", "hev", "hvc", "h265")):
        return "best"
    return "other"


def _is_hdr(fmt: dict[str, Any]) -> bool:
    dyn = str(fmt.get("dynamic_range") or "").upper()
    if dyn and dyn != "SDR":
        return True
    vcodec = str(fmt.get("vcodec") or "").lower()
    return "vp9.2" in vcodec or "av01.0.09" in vcodec or "av01.0.12" in vcodec


def _split_stream(info: dict[str, Any]) -> str | None:
    """"video" or "audio" when this download is only one half of a file that is merged later.

    None for a format that already carries both, and when yt-dlp does not say what is inside.
    """
    vcodec, acodec = info.get("vcodec"), info.get("acodec")
    if not vcodec or not acodec:
        return None
    if vcodec != "none" and acodec == "none":
        return "video"
    if vcodec == "none" and acodec != "none":
        return "audio"
    return None


def _vimeo_player_fallback_url(url: str) -> str | None:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host in ("vimeo.com", "www.vimeo.com"):
        m = re.match(r"^/(\d+)(?:/|$)", parsed.path or "")
        if m:
            return f"https://player.vimeo.com/video/{m.group(1)}"
    return None


class YtDlpEngine:
    name = "yt-dlp"

    def __init__(self, ffmpeg_location: str | None = None, deno_path: str | None = None) -> None:
        self.ffmpeg_location = ffmpeg_location
        self.deno_path = deno_path

    def _base_opts(self, cookiefile: Path | None = None) -> dict[str, Any]:
        opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "no_color": True,
            "logger": _SilentLogger(),
            "socket_timeout": 25,
            "retries": 3,
            "fragment_retries": 3,
        }
        if self.ffmpeg_location:
            opts["ffmpeg_location"] = self.ffmpeg_location
        if self.deno_path:
            opts["js_runtimes"] = {"deno": {"path": self.deno_path}}
        if cookiefile and cookiefile.exists():
            opts["cookiefile"] = str(cookiefile)
        return opts

    def extract_data(self, url: str, *, cookiefile: Path | None = None) -> dict[str, Any]:
        yt_dlp = _import_yt_dlp()
        opts = self._base_opts(cookiefile)
        opts["extract_flat"] = "in_playlist"
        opts["skip_download"] = True

        try:
            yt_dlp = _import_yt_dlp()
            with yt_dlp.YoutubeDL(opts) as ydl:
                raw = ydl.extract_info(url, download=False)
                info = ydl.sanitize_info(raw)
        except Exception as exc:
            classified = classify_ytdlp_error(str(exc), url)
            if isinstance(classified, AuthRequiredError) and cookiefile is None:
                fallback = _vimeo_player_fallback_url(url)
                if fallback:
                    return self.extract_data(fallback, cookiefile=None)
            raise classified from exc

        if not info:
            raise EngineError("Medya bilgisi alınamadı.")

        platform = detect_platform(url, info.get("extractor_key"))
        entries = info.get("entries")
        is_playlist = info.get("_type") == "playlist" or isinstance(entries, list)

        thumbnails: list[dict[str, Any]] = []
        seen_thumbs: set[str] = set()
        for t in info.get("thumbnails") or []:
            t_url = t.get("url")
            if t_url and t_url not in seen_thumbs:
                seen_thumbs.add(t_url)
                thumbnails.append(
                    dict(
                        url=t_url,
                        width=t.get("width"),
                        height=t.get("height"),
                        id=str(t.get("id")) if t.get("id") is not None else None,
                    )
                )
        if not thumbnails and info.get("thumbnail"):
            thumbnails.append(dict(url=info["thumbnail"]))
        thumbnails.sort(key=lambda t: (t.get("width") or 0) * (t.get("height") or 0), reverse=True)

        formats: list[dict[str, Any]] = []
        audio_formats: list[dict[str, Any]] = []
        raw_formats = info.get("formats") or []
        best_audio_size = 0
        has_watermark_only = False
        has_non_watermark = False

        for f in raw_formats:
            vcodec = f.get("vcodec")
            acodec = f.get("acodec")
            has_video = bool(vcodec and vcodec != "none")
            has_audio = bool(acodec and acodec != "none")
            size = f.get("filesize") or f.get("filesize_approx")
            if not has_video and has_audio:
                if size and size > best_audio_size:
                    best_audio_size = int(size)
                audio_formats.append(
                    dict(
                        formatId=str(f.get("format_id", "")),
                        ext=str(f.get("ext") or "m4a"),
                        abr=f.get("abr"),
                        acodec=acodec,
                        filesizeApprox=int(size) if size else None,
                    )
                )
                continue

            if not has_video:
                continue

            fmt_note = str(f.get("format_note") or "").lower()
            fmt_id = str(f.get("format_id") or "")
            watermarked = "watermark" in fmt_note or "watermark" in fmt_id.lower()
            if watermarked:
                has_watermark_only = True
            else:
                has_non_watermark = True

            height = f.get("height")
            width = f.get("width")
            label = f"{height}p" if height else (f.get("format_note") or fmt_id)
            est_size = int(size) + (0 if has_audio else best_audio_size) if size else None
            formats.append(
                dict(
                    formatId=fmt_id,
                    label=str(label),
                    ext=str(f.get("ext") or "mp4"),
                    width=width,
                    height=height,
                    fps=f.get("fps"),
                    hdr=_is_hdr(f),
                    vcodec=vcodec,
                    acodec=acodec if has_audio else None,
                    codecGroup=_codec_group(vcodec),  # type: ignore[arg-type]
                    filesizeApprox=est_size,
                    hasVideo=True,
                    hasAudio=has_audio,
                    watermarked=watermarked,
                )
            )

        # Deduplicate formats per (height, fps>=50, hdr, codecGroup), keeping highest quality/non-watermarked
        dedup: dict[tuple[Any, ...], dict[str, Any]] = {}
        for fmt in formats:
            key = (fmt["height"] or fmt["label"], bool(fmt["fps"] and fmt["fps"] >= 50), fmt["hdr"], fmt["codecGroup"])
            existing = dedup.get(key)
            if existing is None or (existing["watermarked"] and not fmt["watermarked"]) or (
                (fmt["filesizeApprox"] or 0) > (existing["filesizeApprox"] or 0)
            ):
                dedup[key] = fmt
        sorted_formats = sorted(
            dedup.values(),
            key=lambda f: (f["height"] or 0, f["fps"] or 0, 1 if f["hdr"] else 0, 0 if f["watermarked"] else 1),
            reverse=True,
        )
        audio_formats.sort(key=lambda a: (a["abr"] or 0), reverse=True)

        # Subtitles (manual + auto)
        subtitles: list[dict[str, Any]] = []
        for auto_flag, sub_dict in ((False, info.get("subtitles") or {}), (True, info.get("automatic_captions") or {})):
            for lang, tracks in sub_dict.items():
                if not tracks:
                    continue
                name = tracks[0].get("name") or lang
                subtitles.append(
                    dict(lang=lang, name=str(name), auto=auto_flag, formats=["srt", "vtt", "ass"])
                )

        chapters = [
            dict(
                title=str(ch.get("title") or "Bölüm"),
                startTime=float(ch.get("start_time") or 0),
                endTime=float(ch.get("end_time") or 0),
            )
            for ch in (info.get("chapters") or [])
        ]

        items: list[dict[str, Any]] = []
        if is_playlist and isinstance(entries, list):
            for idx, entry in enumerate(entries, start=1):
                if not isinstance(entry, dict):
                    continue
                entry_url = entry.get("webpage_url") or entry.get("url") or url
                items.append(
                    dict(
                        index=idx,
                        id=str(entry.get("id")) if entry.get("id") is not None else None,
                        title=str(entry.get("title") or f"Öğe {idx}"),
                        url=str(entry_url),
                        mediaType="video",
                        thumbnail=entry.get("thumbnail"),
                        duration=entry.get("duration"),
                    )
                )

        if is_playlist:
            media_type = "playlist"
        elif sorted_formats:
            media_type = "video"
        elif audio_formats or info.get("vcodec") == "none":
            media_type = "audio"
        else:
            media_type = "video"

        watermark_warning = None
        if platform == "tiktok" and has_watermark_only and not has_non_watermark:
            watermark_warning = "Filigransız kaynak bulunamadı; video filigranlı indirilecek."

        raw_live = str(info.get("live_status") or "").lower()
        if raw_live in ("is_live", "is_upcoming", "post_live", "was_live"):
            live_status = raw_live
        elif info.get("is_live"):
            live_status = "is_live"
        else:
            live_status = "none"
        release_ts = info.get("release_timestamp")

        return dict(
            url=info.get("webpage_url") or url,
            platform=platform,
            engine=self.name,
            mediaType=media_type,  # type: ignore[arg-type]
            id=str(info.get("id")) if info.get("id") is not None else None,
            title=str(info.get("title") or "Adsız Medya"),
            uploader=info.get("uploader") or info.get("channel") or info.get("creator"),
            uploadDate=info.get("upload_date"),
            duration=info.get("duration"),
            thumbnails=thumbnails[:6],
            formats=sorted_formats,
            audioFormats=audio_formats[:8],
            subtitles=subtitles[:30],
            chapters=chapters,
            items=items,
            watermarkWarning=watermark_warning,
            liveStatus=live_status,  # type: ignore[arg-type]
            releaseTimestamp=int(release_ts) if release_ts is not None else None,
        )

    def extract_items_page(
        self,
        url: str,
        *,
        offset: int = 0,
        limit: int = 50,
        cookiefile: Path | None = None,
    ) -> dict[str, Any]:
        """Paged flat extraction for large playlists/channels (F15.3)."""
        opts = self._base_opts(cookiefile)
        opts.update(
            {
                "extract_flat": "in_playlist",
                "playliststart": offset + 1,
                "playlistend": offset + limit,
                "skip_download": True,
            }
        )
        try:
            yt_dlp = _import_yt_dlp()
            with yt_dlp.YoutubeDL(opts) as ydl:
                raw = ydl.extract_info(url, download=False)
        except Exception as exc:
            raise classify_ytdlp_error(str(exc), url) from exc

        if not raw:
            raise EngineError("Liste öğeleri alınamadı.")
        platform = detect_platform(url, raw.get("extractor_key"))
        entries = list(raw.get("entries") or [])
        items: list[dict[str, Any]] = []
        for idx, entry in enumerate(entries, start=offset + 1):
            if not entry:
                continue
            e_url = entry.get("webpage_url") or entry.get("url") or url
            items.append(
                {
                    "index": idx,
                    "id": str(entry.get("id")) if entry.get("id") else None,
                    "title": str(entry.get("title") or f"Öğe #{idx}"),
                    "url": str(e_url),
                    "mediaType": "video",
                    "thumbnail": entry.get("thumbnail"),
                    "duration": float(entry["duration"]) if entry.get("duration") is not None else None,
                    "uploadDate": entry.get("upload_date"),
                    "liveStatus": entry.get("live_status"),
                    "isLive": bool(entry.get("is_live")),
                }
            )
        total = raw.get("playlist_count")
        return {
            "url": url,
            "platform": platform,
            "title": str(raw.get("title") or url),
            "offset": offset,
            "limit": limit,
            "total": int(total) if total is not None else None,
            "hasMore": (total is not None and offset + len(items) < int(total)) or len(items) == limit,
            "items": items,
        }

    def _build_format_selector(self, options: Any, platform: str) -> str:
        if options.formatId:
            # Sites without a separate sound track (TikTok, Instagram …) must still give the picked
            # quality, so the format itself comes before "best".
            return f"{options.formatId}+bestaudio/{options.formatId}/best"

        if options.mode == "audio":
            return "bestaudio/best"

        height_match = re.match(r"^(\d+)p$", (options.quality or "").lower())
        height_filter = f"[height<={height_match.group(1)}]" if height_match else ""
        wm_filter = "[format_note!*=?watermark]" if (platform == "tiktok" and options.preferNoWatermark) else ""

        # "compatible" used to demand H.264 (bestvideo[vcodec^=avc1]); YouTube serves H.264 only up
        # to 1080p, so 1440p/4K videos came down as 1080p. Resolution is now chosen first and H.264
        # only wins between formats of the same resolution (see _format_sort).
        return (
            f"bestvideo{height_filter}{wm_filter}+bestaudio/"
            f"best{height_filter}{wm_filter}/best"
        )

    @staticmethod
    def _format_sort(options: Any) -> list[str]:
        """yt-dlp -S order: highest resolution and frame rate first, then codec. "compatible"
        prefers H.264 + AAC when that costs nothing in resolution; "best" prefers AV1/VP9."""
        if options.mode == "audio":
            return []
        if options.codecPreference == "compatible":
            return ["res", "fps", "vcodec:h264", "acodec:aac", "ext:mp4:m4a"]
        return ["res", "fps", "hdr:12", "vcodec", "acodec"]

    def build_download_opts(
        self,
        url: str,
        *,
        options: Any,
        download_root: Path,
        filename_template: str,
        cookiefile: Path | None = None,
        archive_path: Path | None = None,
        items: list[int] | None = None,
        rate_limit_bps: int | None = None,
        profile_delay_sec: float = 0.0,
        fragment_concurrency: int = 4,
        external_downloader: str = "none",
    ) -> dict[str, Any]:
        """Build yt-dlp options dictionary (extracted for direct unit testability)."""
        platform = detect_platform(url)
        effective_template = options.filenameTemplate or filename_template
        outtmpl = to_ytdlp_outtmpl(
            effective_template,
            platform=platform,
            download_root=download_root,
            subdir=options.targetFolder,
        )

        opts = self._base_opts(cookiefile)
        opts.update(
            {
                "outtmpl": outtmpl,
                "continuedl": True,
                "restrictfilenames": False,
                "windowsfilenames": True,
                "format": self._build_format_selector(options, platform),
                "format_sort": self._format_sort(options),
                "concurrent_fragment_downloads": max(1, min(16, int(fragment_concurrency))),
                "postprocessors": [],
            }
        )
        if external_downloader == "aria2c" and options.mode != "live" and shutil.which("aria2c"):
            opts["external_downloader"] = "aria2c"
            opts["external_downloader_args"] = {"aria2c": ["-x", "8", "-s", "8", "-k", "1M"]}
        pp_args: dict[str, list[str]] = {}

        effective_limit = options.rateLimitBps or rate_limit_bps
        if effective_limit and effective_limit > 0:
            opts["ratelimit"] = int(effective_limit)
            # yt-dlp applies the limit to each parallel fragment on its own, so four of them would
            # download at four times the limit the user set.
            opts["concurrent_fragment_downloads"] = 1

        if options.useArchive and archive_path is not None:
            archive_path.parent.mkdir(parents=True, exist_ok=True)
            opts["download_archive"] = str(archive_path)

        if items:
            opts["playlist_items"] = ",".join(str(i) for i in items)
        elif options.playlistRange:
            opts["playlist_items"] = options.playlistRange

        if profile_delay_sec > 0 and (items or options.playlistRange):
            opts["sleep_interval"] = profile_delay_sec

        # Container & Audio/Thumbnail/Subtitle modes
        if options.mode == "audio":
            opts["postprocessors"].append(
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": options.audioFormat,
                    "preferredquality": str(options.audioBitrate),
                }
            )
            audio_args = build_audio_postprocess_args(
                normalize=options.audioNormalize,
                trim_silence=options.trimSilence,
            )
            if audio_args:
                pp_args["extractaudio"] = audio_args
            if options.embedMetadata:
                opts["postprocessors"].append({"key": "FFmpegMetadata"})
            if options.embedThumbnail and options.audioFormat in ("mp3", "m4a", "opus", "flac"):
                opts["writethumbnail"] = True
                if options.squareThumbnail:
                    opts["postprocessors"].append({"key": "FFmpegThumbnailsConvertor", "format": "jpg"})
                    pp_args["thumbnailsconvertor"] = build_square_thumbnail_args()
                opts["postprocessors"].append({"key": "EmbedThumbnail"})
        elif options.mode == "thumbnail":
            opts["skip_download"] = True
            opts["writethumbnail"] = True
            if options.squareThumbnail:
                opts["postprocessors"].append({"key": "FFmpegThumbnailsConvertor", "format": "jpg"})
                pp_args["thumbnailsconvertor"] = build_square_thumbnail_args()
        elif options.mode == "subtitle":
            opts["skip_download"] = True
            opts["writesubtitles"] = True
            opts["writeautomaticsub"] = options.autoSubtitles
            opts["subtitleslangs"] = options.subtitles or ["tr", "en"]
            opts["subtitlesformat"] = options.subtitleFormat
            opts["postprocessors"].append(
                {"key": "FFmpegSubtitlesConvertor", "format": options.subtitleFormat}
            )
        elif options.mode == "live":
            # F20: Live stream recording (DVR) with crash-safe MPEG-TS framing
            opts["hls_use_mpegts"] = True
            opts["merge_output_format"] = options.container
            if options.liveFromStart:
                opts["live_from_start"] = True
            if options.waitForStart:
                opts["wait_for_video"] = (5, 30)
            if options.maxDurationSec:
                opts["external_downloader_args"] = {"ffmpeg_i": ["-t", str(int(options.maxDurationSec))]}
            if options.splitEveryMin:
                opts["external_downloader_args"] = {
                    **(opts.get("external_downloader_args") or {}),
                    "ffmpeg": ["-f", "segment", "-segment_time", str(int(options.splitEveryMin) * 60), "-reset_timestamps", "1"],
                }
        else:
            opts["merge_output_format"] = options.container
            audio_args = build_audio_postprocess_args(
                normalize=options.audioNormalize,
                trim_silence=options.trimSilence,
            )
            if audio_args:
                pp_args["merger"] = audio_args
            if options.embedMetadata:
                opts["postprocessors"].append({"key": "FFmpegMetadata"})
            if options.subtitles:
                opts["writesubtitles"] = True
                opts["writeautomaticsub"] = options.autoSubtitles
                opts["subtitleslangs"] = options.subtitles
                opts["subtitlesformat"] = options.subtitleFormat
                opts["postprocessors"].append(
                    {"key": "FFmpegSubtitlesConvertor", "format": options.subtitleFormat}
                )
                if options.embedSubtitles:
                    opts["postprocessors"].append({"key": "FFmpegEmbedSubtitle"})

        # Clip download range or selected chapters (F32.3)
        if options.clipStart is not None or options.clipEnd is not None:
            start_t = float(options.clipStart or 0.0)
            end_t = float(options.clipEnd) if options.clipEnd is not None else float("inf")
            opts["download_ranges"] = lambda info_dict, ydl: [{"start_time": start_t, "end_time": end_t}]
            opts["force_keyframes_at_cuts"] = True
        elif options.selectedChapters:
            wanted = {int(idx) for idx in options.selectedChapters if int(idx) >= 0}

            def _chapter_ranges(info_dict: dict[str, Any], _ydl: Any) -> list[dict[str, Any]]:
                chapters = info_dict.get("chapters") or []
                ranges: list[dict[str, Any]] = []
                for idx, ch in enumerate(chapters):
                    if idx in wanted:
                        ranges.append(
                            {
                                "start_time": float(ch.get("start_time") or 0.0),
                                "end_time": float(ch.get("end_time") or 0.0),
                                "title": str(ch.get("title") or f"Bölüm {idx + 1}"),
                            }
                        )
                return ranges

            opts["download_ranges"] = _chapter_ranges
            opts["force_keyframes_at_cuts"] = True

        # Split chapters into separate files (F32.3)
        if options.splitChapters and options.mode in ("video", "audio"):
            opts["postprocessors"].append({"key": "FFmpegSplitChapters", "force_keyframes": False})

        # YouTube SponsorBlock postprocessor (F32.4)
        if platform == "youtube" and options.sponsorblockAction != "none":
            cats = options.sponsorblockCategories or ["sponsor"]
            opts["postprocessors"].append({"key": "SponsorBlock", "categories": cats})
            if options.sponsorblockAction == "remove":
                opts["postprocessors"].append({"key": "ModifyChapters", "remove_sponsor_segments": cats})
            elif options.sponsorblockAction == "mark":
                opts["postprocessors"].append(
                    {"key": "ModifyChapters", "sponsorblock_chapter_title": "[SponsorBlock]: %(category_names)l"}
                )

        if pp_args:
            opts["postprocessor_args"] = pp_args

        return opts

    def download(
        self,
        url: str,
        *,
        options: Any,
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
        download_root.mkdir(parents=True, exist_ok=True)
        final_files: list[str] = []
        metadata_capture: dict[str, Any] = {}

        def _check_control() -> None:
            if cancel_event.is_set():
                raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
            while pause_event.is_set():
                if cancel_event.is_set():
                    raise DownloadCancelledError("İndirme kullanıcı tarafından iptal edildi.")
                threading.Event().wait(0.25)

        def _progress_hook(d: dict[str, Any]) -> None:
            _check_control()
            status = d.get("status")
            info = d.get("info_dict") or {}
            if info.get("title"):
                metadata_capture["title"] = info.get("title")
            if info.get("uploader") or info.get("channel"):
                metadata_capture["uploader"] = info.get("uploader") or info.get("channel")
            if info.get("thumbnail"):
                metadata_capture["thumbnail"] = info.get("thumbnail")
            stream = _split_stream(info)

            if status == "downloading":
                downloaded = d.get("downloaded_bytes") or 0
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                pct = round((downloaded / total) * 100.0, 2) if total > 0 else 0.0
                progress_cb(
                    {
                        "stage": "downloading",
                        "progress": min(pct, 99.5),
                        "downloadedBytes": int(downloaded),
                        "totalBytes": int(total) if total else None,
                        "speedBps": d.get("speed"),
                        "etaSeconds": int(d["eta"]) if d.get("eta") is not None else None,
                        "title": metadata_capture.get("title"),
                        "uploader": metadata_capture.get("uploader"),
                        "thumbnail": metadata_capture.get("thumbnail"),
                        "stream": stream,
                    }
                )
            elif status == "finished":
                fname = d.get("filename")
                if fname and fname not in final_files:
                    final_files.append(fname)
                # The picture half is done but the sound half still has to come down: not "processing" yet.
                progress_cb(
                    {
                        "stage": "downloading" if stream == "video" else "processing",
                        "progress": 99.0,
                        "title": metadata_capture.get("title"),
                        "uploader": metadata_capture.get("uploader"),
                        "thumbnail": metadata_capture.get("thumbnail"),
                        "stream": stream,
                    }
                )

        def _pp_hook(d: dict[str, Any]) -> None:
            _check_control()
            info = d.get("info_dict") or {}
            filepath = info.get("filepath") or info.get("_filename")
            if filepath and Path(filepath).exists():
                if filepath not in final_files:
                    final_files.append(filepath)
            if d.get("status") == "started":
                progress_cb({"stage": "processing", "progress": 99.2})

        opts = self.build_download_opts(
            url,
            options=options,
            download_root=download_root,
            filename_template=filename_template,
            cookiefile=cookiefile,
            archive_path=archive_path,
            items=items,
            rate_limit_bps=rate_limit_bps,
            profile_delay_sec=profile_delay_sec,
        )
        opts["progress_hooks"] = [_progress_hook]
        opts["postprocessor_hooks"] = [_pp_hook]

        try:
            yt_dlp = _import_yt_dlp()
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(url, download=True)
                sanitized = ydl.sanitize_info(info) if info else {}
                if sanitized:
                    metadata_capture.setdefault("title", sanitized.get("title"))
                    metadata_capture.setdefault("uploader", sanitized.get("uploader") or sanitized.get("channel"))
                    metadata_capture.setdefault("thumbnail", sanitized.get("thumbnail"))
                    metadata_capture.setdefault("duration", sanitized.get("duration"))
                    # Gather actual final files
                    requested = sanitized.get("requested_downloads") or []
                    for req in requested:
                        fp = req.get("filepath")
                        if fp and Path(fp).exists() and fp not in final_files:
                            final_files.append(fp)
                    entries = sanitized.get("entries") or []
                    for ent in entries:
                        if not isinstance(ent, dict):
                            continue
                        for req in ent.get("requested_downloads") or []:
                            fp = req.get("filepath")
                            if fp and Path(fp).exists() and fp not in final_files:
                                final_files.append(fp)
        except DownloadCancelledError:
            raise
        except Exception as exc:
            classified = classify_ytdlp_error(str(exc), url)
            if isinstance(classified, AuthRequiredError) and cookiefile is None:
                fallback = _vimeo_player_fallback_url(url)
                if fallback:
                    return self.download(
                        fallback,
                        options=options,
                        download_root=download_root,
                        filename_template=filename_template,
                        progress_cb=progress_cb,
                        cancel_event=cancel_event,
                        pause_event=pause_event,
                        cookiefile=None,
                        archive_path=archive_path,
                        items=items,
                        rate_limit_bps=rate_limit_bps,
                        profile_delay_sec=profile_delay_sec,
                    )
            raise classified from exc

        existing_files = [f for f in final_files if Path(f).exists()]
        return {
            "engine": self.name,
            "platform": platform,
            "title": metadata_capture.get("title") or "İndirilen Medya",
            "uploader": metadata_capture.get("uploader"),
            "thumbnail": metadata_capture.get("thumbnail"),
            "duration": metadata_capture.get("duration"),
            "files": existing_files,
            "outputPath": existing_files[-1] if existing_files else str(download_root),
        }
