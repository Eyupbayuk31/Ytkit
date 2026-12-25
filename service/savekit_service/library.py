"""Media library indexer, ffprobe metadata, quick-hash deduplication, tags editor, and stats (F17/F18.4)."""

from __future__ import annotations

import hashlib
import json
import logging
import shutil
import subprocess
import threading
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .db import Database
from .engines.ffmpeg_manager import FFmpegManager
from .trash import ensure_inside_root, send_to_trash
from .ws import ConnectionManager

logger = logging.getLogger("savekit.library")

VIDEO_EXTS = {".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".ts", ".flv"}
AUDIO_EXTS = {".mp3", ".m4a", ".opus", ".flac", ".wav", ".ogg", ".aac"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".avif"}
MEDIA_EXTS = VIDEO_EXTS | AUDIO_EXTS | IMAGE_EXTS


def infer_media_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext in VIDEO_EXTS:
        return "video"
    if ext in AUDIO_EXTS:
        return "audio"
    if ext in IMAGE_EXTS:
        return "image"
    return "other"


def compute_quick_hash(path: Path, chunk_size: int = 1024 * 1024) -> str | None:
    """Fast content fingerprint: sha256(size + first 1MB + last 1MB)."""
    try:
        st = path.stat()
    except OSError:
        return None
    h = hashlib.sha256()
    h.update(str(st.st_size).encode("ascii"))
    try:
        with path.open("rb") as fh:
            h.update(fh.read(chunk_size))
            if st.st_size > chunk_size:
                fh.seek(max(0, st.st_size - chunk_size))
                h.update(fh.read(chunk_size))
    except OSError:
        return None
    return h.hexdigest()[:32]


def probe_media_metadata(path: Path, ffprobe_path: Path | None) -> dict[str, Any]:
    """Probe duration, resolution, and codecs via ffprobe when available."""
    if not ffprobe_path or not ffprobe_path.exists() or not path.exists():
        return {}
    try:
        proc = subprocess.run(
            [
                str(ffprobe_path),
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                str(path),
            ],
            capture_output=True,
            encoding="utf-8", errors="replace",
            timeout=15,
            check=False,
        )
        if proc.returncode != 0 or not proc.stdout:
            return {}
        data = json.loads(proc.stdout)
        fmt = data.get("format") or {}
        streams = data.get("streams") or []
        vstream = next((s for s in streams if s.get("codec_type") == "video"), None)
        astream = next((s for s in streams if s.get("codec_type") == "audio"), None)
        dur = fmt.get("duration")
        return {
            "duration": float(dur) if dur is not None else None,
            "width": int(vstream["width"]) if vstream and vstream.get("width") else None,
            "height": int(vstream["height"]) if vstream and vstream.get("height") else None,
            "vcodec": str(vstream["codec_name"]) if vstream and vstream.get("codec_name") else None,
            "acodec": str(astream["codec_name"]) if astream and astream.get("codec_name") else None,
        }
    except Exception as exc:
        logger.debug("ffprobe failed for %s: %s", path, exc)
        return {}


def read_audio_tags(path: Path, allowed_root: Path) -> dict[str, Any]:
    """Read audio metadata tags via mutagen (F18.4)."""
    target = ensure_inside_root(path, allowed_root)
    if not target.exists():
        raise FileNotFoundError("Dosya bulunamadı.")
    import mutagen  # type: ignore[import-untyped]

    mf = mutagen.File(str(target), easy=True)
    if mf is None:
        return {"supported": False, "title": target.stem, "artist": "", "album": "", "year": "", "genre": ""}

    def _first(key: str) -> str:
        val = mf.get(key)
        if isinstance(val, list) and val:
            return str(val[0])
        return str(val) if val else ""

    return {
        "supported": True,
        "title": _first("title"),
        "artist": _first("artist"),
        "album": _first("album"),
        "year": _first("date") or _first("year"),
        "genre": _first("genre"),
    }


def write_audio_tags(path: Path, allowed_root: Path, tags: dict[str, Any]) -> dict[str, Any]:
    """Update audio metadata tags via mutagen (F18.4)."""
    target = ensure_inside_root(path, allowed_root)
    if not target.exists():
        raise FileNotFoundError("Dosya bulunamadı.")
    import mutagen  # type: ignore[import-untyped]

    mf = mutagen.File(str(target), easy=True)
    if mf is None:
        raise ValueError("Bu dosya biçimi etiket düzenlemeyi desteklemiyor.")
    if mf.tags is None:
        mf.add_tags()
    mapping = {"title": "title", "artist": "artist", "album": "album", "year": "date", "genre": "genre"}
    for key, tag_name in mapping.items():
        if key in tags and tags[key] is not None:
            val = str(tags[key]).strip()
            if val:
                mf[tag_name] = [val]
            elif tag_name in mf:
                del mf[tag_name]
    mf.save()
    return read_audio_tags(target, allowed_root)


class LibraryManager:
    def __init__(self, *, db: Database, ffmpeg: FFmpegManager, ws: ConnectionManager, thumbs_dir: Path) -> None:
        self.db = db
        self.ffmpeg = ffmpeg
        self.ws = ws
        self.thumbs_dir = thumbs_dir
        self.thumbs_dir.mkdir(parents=True, exist_ok=True)
        # Opening a full library asks for dozens of covers at once: two ffmpeg at a time are enough.
        self._render_slots = threading.BoundedSemaphore(2)

    def index_file(
        self,
        path: Path,
        *,
        job: dict[str, Any] | None = None,
        probe: bool = True,
    ) -> dict[str, Any] | None:
        if not path.exists() or not path.is_file():
            return None
        ext = path.suffix.lower()
        if ext not in MEDIA_EXTS:
            return None
        resolved = str(path.resolve())
        existing = self.db.get_library_item_by_path(resolved)
        item_id = existing["id"] if existing else f"lib_{uuid.uuid4().hex[:12]}"
        st = path.stat()
        meta = probe_media_metadata(path, self.ffmpeg.ffprobe_path()) if probe else {}
        qhash = compute_quick_hash(path)
        mtype = infer_media_type(path)
        return self.db.upsert_library_item(
            item_id=item_id,
            job_id=job["id"] if job else (existing.get("jobId") if existing else None),
            path=resolved,
            platform=job.get("platform") if job else (existing.get("platform") if existing else "local"),
            media_id=job.get("mediaId") if job else (existing.get("mediaId") if existing else None),
            url=job.get("url") if job else (existing.get("url") if existing else None),
            title=(job.get("title") if job and job.get("title") else None)
            or (existing.get("title") if existing else None)
            or path.stem,
            uploader=(job.get("uploader") if job else None) or (existing.get("uploader") if existing else None),
            upload_date=existing.get("uploadDate") if existing else None,
            media_type=mtype,
            ext=ext.lstrip("."),
            size=st.st_size,
            # ffprobe reports one frame's length for a picture; it would show up as "0:00".
            duration=None if mtype == "image" else meta.get("duration") or (job.get("duration") if job else None),
            width=meta.get("width"),
            height=meta.get("height"),
            vcodec=meta.get("vcodec"),
            acodec=meta.get("acodec"),
            hash_quick=qhash,
            tags=(job.get("tags") if job and job.get("tags") else (existing.get("tags") if existing else [])),
        )

    def index_job(self, job: dict[str, Any]) -> list[dict[str, Any]]:
        files = list(job.get("outputFiles") or [])
        if not files and job.get("outputPath"):
            files = [job["outputPath"]]
        indexed: list[dict[str, Any]] = []
        for fp_str in files:
            p = Path(fp_str)
            item = self.index_file(p, job=job)
            if item:
                indexed.append(item)
        return indexed

    def rescan(self, download_root: Path) -> dict[str, Any]:
        root = download_root.expanduser().resolve()
        added = 0
        updated = 0
        seen_paths: set[str] = set()
        # Index completed jobs first so URL/platform/title metadata attaches cleanly
        jobs_by_path: dict[str, dict[str, Any]] = {}
        for j in self.db.list_jobs(status="completed", limit=500):
            for fp in j.get("outputFiles") or ([j["outputPath"]] if j.get("outputPath") else []):
                try:
                    jobs_by_path[str(Path(fp).resolve())] = j
                except OSError:
                    pass

        if root.exists():
            for p in root.rglob("*"):
                if not p.is_file() or p.suffix.lower() not in MEDIA_EXTS:
                    continue
                resolved = str(p.resolve())
                seen_paths.add(resolved)
                existed = self.db.get_library_item_by_path(resolved) is not None
                item = self.index_file(p, job=jobs_by_path.get(resolved), probe=not existed)
                if item:
                    if existed:
                        updated += 1
                    else:
                        added += 1

        missing = self.db.mark_unseen_library_missing(seen_paths)
        summary = {"added": added, "updated": updated, "missing": missing, "total": len(seen_paths)}
        self.ws.broadcast_threadsafe({"type": "library.rescan", **summary})
        return summary

    def find_duplicates(self) -> list[dict[str, Any]]:
        items = self.db.list_library_items(limit=2000, include_missing=False)
        by_media: dict[str, list[dict[str, Any]]] = defaultdict(list)
        by_hash: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for it in items:
            if it.get("platform") and it.get("mediaId") and it.get("mediaType") in ("video", "audio"):
                by_media[f"{it['platform']}:{it['mediaId']}:{it['mediaType']}"].append(it)
            if it.get("hashQuick"):
                by_hash[it["hashQuick"]].append(it)

        buckets = [("same_media_id", b) for same in by_media.values() if len(same) > 1 for b in self._same_recording(same)]
        buckets += [("same_content_hash", b) for b in by_hash.values()]
        groups: list[dict[str, Any]] = []
        seen_signatures: set[tuple[str, ...]] = set()
        for reason, bucket in buckets:
            if len(bucket) < 2:
                continue
            sig = tuple(sorted(x["id"] for x in bucket))
            if sig in seen_signatures:
                continue
            seen_signatures.add(sig)
            ranked = sorted(
                bucket,
                # Between equals, the one that still knows where it came from.
                key=lambda x: ((x.get("height") or 0) * (x.get("width") or 0), x.get("size") or 0, bool(x.get("url"))),
                reverse=True,
            )
            groups.append(
                {
                    "reason": reason,
                    "recommendedKeepId": ranked[0]["id"],
                    "items": ranked,
                }
            )
        return groups

    def _same_recording(self, items: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
        """Split files of one media id into groups that really hold the same recording.

        A job gives its media id to every file it wrote: the pictures of an album, the chapters or
        parts of a video, a whole playlist. Those are different files, and so are two cuts of one
        video. Only a job's single, uncut file counts, next to others of the same length.
        """
        whole = []
        for it in items:
            job = self.db.get_job(it["jobId"]) if it.get("jobId") else None
            if not job or not it.get("duration") or len(job.get("outputFiles") or []) > 1:
                continue
            opts = job.get("options") or {}
            if opts.get("mode") == "clip" or opts.get("clipStart") is not None or opts.get("clipEnd") is not None:
                continue
            whole.append(it)
        groups: list[list[dict[str, Any]]] = []
        for it in sorted(whole, key=lambda x: float(x["duration"])):
            if groups and float(it["duration"]) - float(groups[-1][0]["duration"]) <= 2.0:
                groups[-1].append(it)
            else:
                groups.append([it])
        return groups

    def resolve_duplicates(self, keep_id: str, remove_ids: list[str], allowed_root: Path) -> dict[str, Any]:
        removed = 0
        errors: list[dict[str, str]] = []
        for rid in remove_ids:
            if rid == keep_id:
                continue
            item = self.db.get_library_item(rid)
            if not item:
                continue
            try:
                p = Path(item["path"])
                if p.exists():
                    send_to_trash(p, allowed_root)
                self.db.delete_library_item(rid)
                self.forget_renders(rid)
                removed += 1
            except Exception as exc:
                errors.append({"id": rid, "error": str(exc)})
        return {"keepId": keep_id, "removedCount": removed, "errors": errors}

    def generate_thumbnail(self, item: dict[str, Any]) -> Path | None:
        """Cover for a library card: a frame of the video, the picture itself, or the art inside a song."""
        src = Path(item["path"])
        dest = self.thumbs_dir / f"{item['id']}.jpg"
        if dest.exists():
            return dest
        if not src.exists():
            return None
        mtype = item.get("mediaType")
        if mtype == "image":
            with self._render_slots:
                return self._image_thumbnail(src, dest)
        if mtype == "video":
            # Past the opening black frame or logo, but still inside short clips.
            at = min(30.0, float(item.get("duration") or 10.0) * 0.1)
            return self._render(["-ss", f"{at:.2f}", "-i", str(src), "-frames:v", "1", "-vf", "scale=480:-2"], dest)
        if mtype == "audio":
            return self._render(["-i", str(src), "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=480:-2"], dest)
        return None

    def generate_preview(self, item: dict[str, Any]) -> Path | None:
        """Three silent seconds from the middle of a video, small enough to send whole."""
        src = Path(item["path"])
        dest = self.thumbs_dir / f"{item['id']}.preview.mp4"
        if dest.exists():
            return dest
        if item.get("mediaType") != "video" or not src.exists():
            return None
        at = float(item.get("duration") or 0.0) * 0.35
        return self._render(
            [
                "-ss", f"{at:.2f}", "-i", str(src), "-t", "3", "-an", "-sn", "-dn",
                "-vf", "scale='min(480,iw)':-2,fps=24", "-c:v", "libx264", "-preset", "veryfast",
                "-crf", "30", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
            ],
            dest,
        )  # fmt: skip

    def forget_renders(self, item_id: str) -> None:
        for name in (f"{item_id}.jpg", f"{item_id}.preview.mp4"):
            (self.thumbs_dir / name).unlink(missing_ok=True)

    @staticmethod
    def _image_thumbnail(src: Path, dest: Path) -> Path | None:
        try:
            from PIL import Image

            with Image.open(src) as img:
                rgb = img.convert("RGB")
                rgb.thumbnail((640, 640))
                rgb.save(dest, "JPEG", quality=82)
            return dest
        except Exception:
            return None

    def _render(self, args: list[str], dest: Path) -> Path | None:
        ffmpeg = self.ffmpeg.ffmpeg_path()
        if not ffmpeg:
            return None
        # Written under another name first: a half-finished file must never be taken for the cover.
        part = dest.with_name(f"{dest.stem}.{uuid.uuid4().hex[:8]}.part{dest.suffix}")
        with self._render_slots:
            if dest.exists():
                return dest
            try:
                proc = subprocess.run(
                    [str(ffmpeg), "-y", "-v", "error", *args, str(part)], capture_output=True, timeout=20, check=False
                )
                if proc.returncode == 0 and part.exists() and part.stat().st_size > 0:
                    part.replace(dest)
                    return dest
            except (OSError, subprocess.SubprocessError) as exc:
                logger.debug("Library render failed for %s: %s", dest.name, exc)
            finally:
                part.unlink(missing_ok=True)
        return None

    def storage_stats(self, download_root: Path) -> dict[str, Any]:
        items = self.db.list_library_items(limit=5000, include_missing=False)
        by_platform: dict[str, int] = defaultdict(int)
        by_type: dict[str, int] = defaultdict(int)
        by_uploader: dict[str, int] = defaultdict(int)
        total_bytes = 0
        for it in items:
            sz = int(it.get("size") or 0)
            total_bytes += sz
            by_platform[str(it.get("platform") or "local")] += sz
            by_type[str(it.get("mediaType") or "other")] += sz
            by_uploader[str(it.get("uploader") or "Bilinmeyen")] += sz

        largest = sorted(items, key=lambda x: int(x.get("size") or 0), reverse=True)[:20]
        free_disk = None
        try:
            probe = download_root if download_root.exists() else download_root.parent
            if probe.exists():
                free_disk = shutil.disk_usage(probe).free
        except OSError:
            pass
        return {
            "totalBytes": total_bytes,
            "itemCount": len(items),
            "byPlatform": dict(sorted(by_platform.items(), key=lambda kv: kv[1], reverse=True)),
            "byType": dict(sorted(by_type.items(), key=lambda kv: kv[1], reverse=True)),
            "byUploader": dict(sorted(by_uploader.items(), key=lambda kv: kv[1], reverse=True)[:20]),
            "largestFiles": [
                {k: x.get(k) for k in ("id", "title", "path", "size", "platform", "mediaType", "url")}
                for x in largest
            ],
            "freeDiskBytes": free_disk,
        }

    def activity_stats(self, range_key: str = "30d") -> dict[str, Any]:
        days_map = {"7d": 7, "30d": 30, "1y": 365}
        days = days_map.get(range_key, 30)
        # Whole days on the user's own calendar, today included.
        today = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0)
        since = (today - timedelta(days=days - 1)).astimezone(timezone.utc).isoformat()
        rows = self.db.list_activity_since(since)
        by_day: dict[str, dict[str, int]] = {}
        for r in rows:
            day = str(r["day"])
            by_day[day] = {"count": int(r["cnt"]), "bytes": int(r["total_bytes"] or 0)}
        series = [{"day": d, "count": v["count"], "bytes": v["bytes"]} for d, v in sorted(by_day.items())]
        return {
            "range": range_key if range_key in days_map else "30d",
            "days": series,
            "totalCount": sum(x["count"] for x in series),
            "totalBytes": sum(x["bytes"] for x in series),
        }
