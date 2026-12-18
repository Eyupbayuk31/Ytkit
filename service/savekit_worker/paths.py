import re
from datetime import datetime
from pathlib import Path

INVALID_FILENAME_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
RESERVED_WINDOWS_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


_TOKEN_RE = re.compile(r"\{([a-zA-Z_][a-zA-Z0-9_]*)(?::([^}|]+))?(?:\|([^}]+))?\}")


def sanitize_filename_part(name: str, fallback: str = "untitled", max_len: int = 120) -> str:
    cleaned = INVALID_FILENAME_CHARS_RE.sub("_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if not cleaned:
        cleaned = fallback
    if cleaned.upper() in RESERVED_WINDOWS_NAMES:
        cleaned = f"_{cleaned}"
    return cleaned[:max_len].rstrip(" .") or fallback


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
