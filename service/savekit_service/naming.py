"""Centralized filename template engine, Windows path sanitization, and conflict resolution (F19.1, F19.2).

Supported tokens:
  {platform}, {uploader}, {title}, {id}, {date}, {year}, {month}, {day}, {time},
  {resolution}, {fps}, {vcodec}, {duration}, {playlist}, {playlist_index},
  {channel_id}, {subscription}, {ext}, {index}

Modifiers:
  {title:40}          -> truncate to 40 chars
  {uploader|unknown}  -> fallback when value is empty/missing
  {date:%Y-%m}        -> custom strftime format on date
"""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from .security import INVALID_FILENAME_CHARS_RE, RESERVED_WINDOWS_NAMES, sanitize_filename_part

ConflictPolicy = Literal["rename", "skip", "overwrite"]

MAX_WINDOWS_PATH_LEN = 240

KNOWN_TOKENS = frozenset(
    {
        "platform",
        "uploader",
        "title",
        "id",
        "date",
        "year",
        "month",
        "day",
        "time",
        "resolution",
        "fps",
        "vcodec",
        "duration",
        "playlist",
        "playlist_index",
        "channel_id",
        "subscription",
        "ext",
        "index",
    }
)

# Token pattern: {name}, {name|fallback}, {name:40}, {date:%Y-%m}, {name:40|fallback}
_TOKEN_RE = re.compile(r"\{([a-zA-Z_][a-zA-Z0-9_]*)(?::([^}|]+))?(?:\|([^}]+))?\}")

# Broad emoji / pictograph range for optional stripEmoji sanitization
_EMOJI_RE = re.compile(
    "["
    "\U0001F300-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0001F1E0-\U0001F1FF"
    "\uFE0F\u200D"
    "]+",
    flags=re.UNICODE,
)


def strip_emojis(text: str) -> str:
    return _EMOJI_RE.sub("", text)


def _clean_segment(value: str, *, fallback: str = "untitled", max_len: int = 120, strip_emoji: bool = False) -> str:
    text = strip_emojis(value) if strip_emoji else value
    text = INVALID_FILENAME_CHARS_RE.sub("_", (text or "").strip())
    text = re.sub(r"\s+", " ", text).strip(" .")
    if not text:
        text = fallback
    if text.upper() in RESERVED_WINDOWS_NAMES:
        text = f"_{text}"
    return text[:max_len].rstrip(" .") or fallback


def _parse_date(meta: dict[str, Any]) -> datetime:
    raw = str(meta.get("uploadDate") or meta.get("upload_date") or meta.get("date") or "").strip()
    for fmt in ("%Y%m%d", "%Y-%m-%d", "%Y/%m/%d"):
        if raw:
            try:
                return datetime.strptime(raw[:10], fmt)
            except ValueError:
                pass
    return datetime.now()


def _resolve_token_value(
    name: str,
    spec: str | None,
    fallback: str | None,
    meta: dict[str, Any],
    dt: datetime,
) -> str:
    raw: Any = None
    if name == "date":
        fmt = spec if (spec and "%" in spec) else "%Y-%m-%d"
        try:
            raw = dt.strftime(fmt)
        except ValueError:
            raw = dt.strftime("%Y-%m-%d")
    elif name == "year":
        raw = dt.strftime("%Y")
    elif name == "month":
        raw = dt.strftime("%m")
    elif name == "day":
        raw = dt.strftime("%d")
    elif name == "time":
        raw = dt.strftime("%H-%M-%S")
    elif name == "platform":
        raw = meta.get("platform") or "generic"
    elif name == "uploader":
        raw = meta.get("uploader") or meta.get("channel") or meta.get("creator")
    elif name == "title":
        raw = meta.get("title")
    elif name == "id":
        raw = meta.get("id") or meta.get("mediaId") or meta.get("media_id")
    elif name == "resolution":
        h = meta.get("height")
        raw = meta.get("resolution") or (f"{int(h)}p" if h else None)
    elif name == "fps":
        fps = meta.get("fps")
        raw = f"{int(round(float(fps)))}fps" if fps else None
    elif name == "vcodec":
        raw = meta.get("vcodec")
    elif name == "duration":
        dur = meta.get("duration")
        raw = f"{int(round(float(dur)))}s" if dur is not None else None
    elif name == "playlist":
        raw = meta.get("playlist") or meta.get("playlist_title")
    elif name == "playlist_index":
        idx = meta.get("playlist_index")
        raw = f"{int(idx):03d}" if idx is not None else None
    elif name == "channel_id":
        raw = meta.get("channel_id")
    elif name == "subscription":
        raw = meta.get("subscription")
    elif name == "ext":
        raw = str(meta.get("ext") or "mp4").lstrip(".")
    elif name == "index":
        idx = meta.get("index")
        raw = f"{int(idx):03d}" if idx is not None else None
    else:
        raw = meta.get(name)

    val = "" if raw is None else str(raw).strip()
    if not val:
        default_fb = fallback if fallback is not None else ("Bilinmeyen" if name == "uploader" else "")
        val = default_fb

    if spec and not (name == "date" and "%" in spec):
        try:
            limit = int(spec)
            if limit > 0:
                val = val[:limit]
        except ValueError:
            pass
    return val


def render_template_path(
    template: str,
    metadata: dict[str, Any],
    download_root: Path,
    *,
    strip_emoji: bool = False,
    subdir: str | None = None,
    max_path_len: int = MAX_WINDOWS_PATH_LEN,
) -> tuple[Path, list[str]]:
    """Render a SaveKit template into a guaranteed-safe Path inside download_root, plus warnings."""
    warnings: list[str] = []
    tmpl = (template or "{platform}/{uploader}/{date}_{title}.{ext}").strip()
    if not tmpl:
        tmpl = "{platform}/{uploader}/{date}_{title}.{ext}"
        warnings.append("Boş şablon varsayılana döndürüldü.")

    # Check unknown tokens
    for match in _TOKEN_RE.finditer(tmpl):
        tok = match.group(1)
        if tok not in KNOWN_TOKENS:
            warnings.append(f"Bilinmeyen belirteç: {{{tok}}}")

    dt = _parse_date(metadata)
    root = download_root.expanduser().resolve()
    base = root
    if subdir:
        safe_sub = [_clean_segment(p, fallback="folder", strip_emoji=strip_emoji) for p in re.split(r"[/\\]+", subdir) if p.strip() and p.strip() not in (".", "..")]
        if safe_sub:
            base = root.joinpath(*safe_sub)

    # Split into path components on / or \
    raw_parts = [p for p in re.split(r"[/\\]+", tmpl) if p.strip()]
    if not raw_parts:
        raw_parts = ["{title}.{ext}"]

    rendered_parts: list[str] = []
    for idx, part in enumerate(raw_parts):
        if part in (".", ".."):
            warnings.append("Şablondaki '..' yol bileşeni güvenlik nedeniyle engellendi.")
            continue
        is_last = idx == len(raw_parts) - 1

        def _repl(m: re.Match[str]) -> str:
            return _resolve_token_value(m.group(1), m.group(2), m.group(3), metadata, dt)

        expanded = _TOKEN_RE.sub(_repl, part)
        if is_last:
            # Preserve extension cleanly
            if "." in expanded:
                stem, ext = expanded.rsplit(".", 1)
                clean_ext = re.sub(r"[^a-zA-Z0-9]", "", ext)[:12] or str(metadata.get("ext") or "mp4").lstrip(".")
                clean_stem = _clean_segment(stem, fallback="untitled", max_len=160, strip_emoji=strip_emoji)
                rendered_parts.append(f"{clean_stem}.{clean_ext}")
            else:
                clean_stem = _clean_segment(expanded, fallback="untitled", max_len=160, strip_emoji=strip_emoji)
                clean_ext = re.sub(r"[^a-zA-Z0-9]", "", str(metadata.get("ext") or "mp4").lstrip(".")) or "mp4"
                rendered_parts.append(f"{clean_stem}.{clean_ext}")
        else:
            rendered_parts.append(_clean_segment(expanded, fallback="folder", max_len=80, strip_emoji=strip_emoji))

    if not rendered_parts:
        rendered_parts = [f"untitled.{str(metadata.get('ext') or 'mp4').lstrip('.')}"]

    candidate = (base.joinpath(*rendered_parts)).resolve()

    # Enforce root boundary
    try:
        candidate.relative_to(root)
    except ValueError:
        warnings.append("Kök dışına çıkan yol güvenli klasöre taşındı.")
        candidate = (root / rendered_parts[-1]).resolve()

    # Enforce Windows 240-char path limit by shortening filename stem while preserving extension
    full_str = str(candidate)
    if len(full_str) > max_path_len:
        suffix = candidate.suffix
        parent_len = len(str(candidate.parent)) + 1
        avail = max_path_len - parent_len - len(suffix)
        if avail < 8:
            # Collapse deep folders if parent itself exceeds limit
            candidate = (root / candidate.name).resolve()
            parent_len = len(str(candidate.parent)) + 1
            avail = max(8, max_path_len - parent_len - len(suffix))
        new_stem = candidate.stem[:avail].rstrip(" .") or "media"
        candidate = candidate.with_name(f"{new_stem}{suffix}")
        warnings.append(f"Dosya yolu {max_path_len} karakter sınırına kısaltıldı.")

    return candidate, warnings


def resolve_conflict(path: Path, policy: ConflictPolicy = "rename") -> tuple[Path | None, bool]:
    """Apply onConflict policy. Returns (target_path_or_None_if_skipped, skipped_flag)."""
    if not path.exists():
        return path, False
    if policy == "overwrite":
        return path, False
    if policy == "skip":
        return None, True
    # rename -> "name (2).ext"
    stem = path.stem
    suffix = path.suffix
    parent = path.parent
    counter = 2
    while True:
        cand = parent / f"{stem} ({counter}){suffix}"
        if not cand.exists():
            return cand, False
        counter += 1


def to_ytdlp_outtmpl(
    template: str,
    *,
    platform: str,
    download_root: Path,
    subdir: str | None = None,
    subscription: str | None = None,
) -> str:
    """Convert SaveKit template tokens into a safe yt-dlp outtmpl string inside download_root."""
    now = datetime.now()
    today = now.strftime("%Y-%m-%d")

    def _convert_token(m: re.Match[str]) -> str:
        name = m.group(1)
        spec = m.group(2)
        fb = m.group(3)

        if name == "platform":
            return sanitize_filename_part(platform)
        if name == "uploader":
            default = fb or "Bilinmeyen"
            return f"%(uploader,channel,creator|{default})s"
        if name == "title":
            width = f".{int(spec)}" if (spec and spec.isdigit()) else ".120"
            return f"%(title|{fb or 'untitled'}){width}s"
        if name == "id":
            return f"%(id|{fb or 'unknown'})s"
        if name == "date":
            fmt = spec if (spec and "%" in spec) else "%Y-%m-%d"
            fallback_val = now.strftime(fmt)
            return f"%(upload_date>{fmt}|{fallback_val})s"
        if name == "year":
            return f"%(upload_date>%Y|{now.strftime('%Y')})s"
        if name == "month":
            return f"%(upload_date>%m|{now.strftime('%m')})s"
        if name == "day":
            return f"%(upload_date>%d|{now.strftime('%d')})s"
        if name == "time":
            return now.strftime("%H-%M-%S")
        if name == "resolution":
            return f"%(height&{{}}p|{fb or 'best'})s".replace("{}", "%(height)s") if False else f"%(resolution|{fb or 'best'})s"
        if name == "fps":
            return f"%(fps|{fb or '0'})s"
        if name == "vcodec":
            return f"%(vcodec|{fb or 'unknown'})s"
        if name == "duration":
            return f"%(duration|{fb or '0'})s"
        if name == "playlist":
            return f"%(playlist_title,playlist|{fb or 'Liste'})s"
        if name == "playlist_index":
            return "%(playlist_index&{:03d}|000)s"
        if name == "channel_id":
            return f"%(channel_id|{fb or 'unknown'})s"
        if name == "subscription":
            return sanitize_filename_part(subscription or fb or "abonelik")
        if name == "index":
            return "%(playlist_index,autonumber)03d"
        if name == "ext":
            return "%(ext)s"
        return sanitize_filename_part(fb or today)

    tmpl = (template or "{platform}/{uploader}/{date}_{title}.{ext}").strip()
    yt_tmpl = _TOKEN_RE.sub(_convert_token, tmpl)
    # Strip any path traversal
    safe_parts = [p for p in re.split(r"[/\\]+", yt_tmpl) if p and p not in (".", "..")]
    base = download_root.expanduser().resolve()
    if subdir:
        sub_parts = [sanitize_filename_part(p) for p in re.split(r"[/\\]+", subdir) if p and p not in (".", "..")]
        if sub_parts:
            base = base.joinpath(*sub_parts)
    if not safe_parts:
        safe_parts = ["%(title).120s.%(ext)s"]
    return str(base.joinpath(*safe_parts))


SAMPLE_METADATA: dict[str, Any] = {
    "platform": "youtube",
    "uploader": "Örnek Kanal",
    "title": "SaveKit Şablon Önizleme Videosu 4K",
    "id": "dQw4w9WgXcQ",
    "uploadDate": "20261215",
    "resolution": "2160p",
    "height": 2160,
    "fps": 60,
    "vcodec": "avc1",
    "duration": 212,
    "playlist": "Favoriler",
    "playlist_index": 3,
    "channel_id": "UC123456",
    "subscription": "Teknoloji",
    "index": 1,
    "ext": "mp4",
}
