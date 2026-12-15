"""URL normalization, media-id extraction, text URL extraction, and batch import/export parsers (F15)."""

from __future__ import annotations

import csv
import io
import re
from html.parser import HTMLParser
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from .engines.ytdlp_engine import detect_platform

TRACKING_PARAM_PREFIXES = ("utm_",)
TRACKING_PARAMS = frozenset(
    {
        "si",
        "feature",
        "igsh",
        "igshid",
        "fbclid",
        "gclid",
        "s",
        "t",
        "pp",
        "ref",
        "ref_src",
        "ref_url",
        "sender_device",
        "is_from_webapp",
        "is_copy_url",
        "ab_channel",
    }
)

_URL_IN_TEXT_RE = re.compile(r"https?://[^\s<>\"'\]\)]+", re.I)


def normalize_url(url: str) -> str:
    """Canonicalize URLs so equivalent links compare equal (youtu.be == youtube.com/watch, strip tracking params)."""
    cleaned = (url or "").strip()
    if not cleaned:
        return ""
    parsed = urlparse(cleaned)
    scheme = (parsed.scheme or "https").lower()
    host = (parsed.hostname or "").lower()
    for prefix in ("www.", "m.", "mobile."):
        if host.startswith(prefix):
            host = host[len(prefix) :]
    port = f":{parsed.port}" if parsed.port and parsed.port not in (80, 443) else ""
    path = parsed.path or "/"
    query_pairs = parse_qsl(parsed.query, keep_blank_values=False)

    # Canonicalize YouTube short & Shorts links -> youtube.com/watch?v=<id>
    if host == "youtu.be":
        vid = path.strip("/").split("/")[0]
        if vid:
            host = "youtube.com"
            path = "/watch"
            query_pairs = [("v", vid)] + [(k, v) for k, v in query_pairs if k.lower() != "v"]
    elif host in ("youtube.com", "music.youtube.com"):
        m_shorts = re.match(r"^/(?:shorts|embed|live)/([A-Za-z0-9_-]{6,})/?$", path)
        if m_shorts:
            host = "youtube.com"
            path = "/watch"
            query_pairs = [("v", m_shorts.group(1))] + [(k, v) for k, v in query_pairs if k.lower() != "v"]
    elif host == "twitter.com":
        host = "x.com"

    # Strip tracking query parameters
    filtered_query = [
        (k, v)
        for k, v in query_pairs
        if k.lower() not in TRACKING_PARAMS
        and not any(k.lower().startswith(pref) for pref in TRACKING_PARAM_PREFIXES)
    ]
    filtered_query.sort(key=lambda pair: pair[0].lower())
    norm_path = path.rstrip("/") or "/"
    return urlunparse((scheme, f"{host}{port}", norm_path, "", urlencode(filtered_query), ""))


def extract_media_key(url: str) -> tuple[str, str] | None:
    """Best-effort (platform, media_id) extraction for archive/duplicate lookup before calling yt-dlp."""
    norm = normalize_url(url)
    if not norm:
        return None
    parsed = urlparse(norm)
    platform = detect_platform(norm)
    query = dict(parse_qsl(parsed.query))
    path = parsed.path

    if platform == "youtube":
        vid = query.get("v")
        if vid:
            return ("youtube", vid)
    elif platform == "tiktok":
        m = re.search(r"/(?:video|photo)/(\d+)", path)
        if m:
            return ("tiktok", m.group(1))
    elif platform == "instagram":
        m = re.search(r"/(?:p|reel|reels|tv)/([A-Za-z0-9_-]+)", path)
        if m:
            return ("instagram", m.group(1))
    elif platform == "x":
        m = re.search(r"/status/(\d+)", path)
        if m:
            return ("x", m.group(1))
    elif platform == "vimeo":
        m = re.search(r"/(?:video/)?(\d+)", path)
        if m:
            return ("vimeo", m.group(1))
    elif platform == "reddit":
        m = re.search(r"/comments/([a-z0-9]+)", path, re.I)
        if m:
            return ("reddit", m.group(1))
    elif platform == "dailymotion":
        m = re.search(r"/video/([a-z0-9]+)", path, re.I)
        if m:
            return ("dailymotion", m.group(1))
    return None


def extract_urls_from_text(text: str) -> list[str]:
    """Extract all http(s) URLs from arbitrary pasted text, preserving order and removing exact duplicates."""
    seen: set[str] = set()
    out: list[str] = []
    for match in _URL_IN_TEXT_RE.finditer(text or ""):
        u = match.group(0).rstrip(".,;:!?)")
        if u and u not in seen:
            seen.add(u)
            out.append(u)
    return out


class _BookmarkLinkParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.urls: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() != "a":
            return
        for k, v in attrs:
            if k.lower() == "href" and v and v.strip().lower().startswith(("http://", "https://")):
                self.urls.append(v.strip())


def parse_import_content(filename: str, content: str) -> list[dict[str, Any]]:
    """Parse .txt (yt-dlp batch-file), .csv (url,mode,quality,folder), or browser bookmark .html."""
    ext = ("." + filename.rsplit(".", 1)[-1]).lower() if "." in (filename or "") else ".txt"
    items: list[dict[str, Any]] = []

    if ext in (".html", ".htm") or "<a " in content.lower()[:2048]:
        parser = _BookmarkLinkParser()
        parser.feed(content)
        for u in parser.urls:
            items.append({"url": u})
        return items

    if ext == ".csv":
        reader = csv.DictReader(io.StringIO(content))
        if reader.fieldnames and any((f or "").strip().lower() == "url" for f in reader.fieldnames):
            for row in reader:
                norm_row = {(k or "").strip().lower(): (v or "").strip() for k, v in row.items()}
                u = norm_row.get("url", "")
                if not u or u.startswith("#"):
                    continue
                entry: dict[str, Any] = {"url": u}
                if norm_row.get("mode"):
                    entry["mode"] = norm_row["mode"]
                if norm_row.get("quality"):
                    entry["quality"] = norm_row["quality"]
                if norm_row.get("folder"):
                    entry["folder"] = norm_row["folder"]
                items.append(entry)
            return items
        # Headerless CSV: take first column
        for raw_row in csv.reader(io.StringIO(content)):
            if not raw_row:
                continue
            u = raw_row[0].strip()
            if u and not u.startswith("#"):
                items.append({"url": u})
        return items

    # Default: plain text / yt-dlp --batch-file (# comments ignored)
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        found = extract_urls_from_text(stripped)
        if found:
            for u in found:
                items.append({"url": u})
        else:
            # Keep invalid token so caller reports it under `invalid`
            items.append({"url": stripped})
    return items


def format_queue_export(jobs: list[dict[str, Any]], fmt: str = "txt") -> tuple[str, str]:
    """Serialize jobs to txt, csv, or json. Returns (content, media_type)."""
    fmt_l = (fmt or "txt").lower()
    if fmt_l == "json":
        import json

        return json.dumps(jobs, ensure_ascii=False, indent=2), "application/json; charset=utf-8"
    if fmt_l == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["id", "url", "platform", "status", "title", "mode", "quality", "folder"])
        for j in jobs:
            opts = j.get("options") or {}
            writer.writerow(
                [
                    j.get("id", ""),
                    j.get("url", ""),
                    j.get("platform", ""),
                    j.get("status", ""),
                    j.get("title", ""),
                    opts.get("mode", ""),
                    opts.get("quality", ""),
                    opts.get("targetFolder", ""),
                ]
            )
        return buf.getvalue(), "text/csv; charset=utf-8"
    lines = [str(j.get("url") or "") for j in jobs if j.get("url")]
    return "\n".join(lines) + ("\n" if lines else ""), "text/plain; charset=utf-8"


def filter_media_items(
    items: list[dict[str, Any]],
    *,
    min_duration: float | None = None,
    max_duration: float | None = None,
    date_after: str | None = None,
    date_before: str | None = None,
    title_includes: str | None = None,
    title_excludes: str | None = None,
    exclude_shorts: bool = False,
    exclude_live: bool = False,
    archived_ids: set[str] | None = None,
    only_not_in_archive: bool = False,
) -> list[dict[str, Any]]:
    """Apply F15.3 playlist/channel item filters server-side."""
    out: list[dict[str, Any]] = []
    inc_l = (title_includes or "").strip().lower()
    exc_l = (title_excludes or "").strip().lower()
    d_after = (date_after or "").replace("-", "").strip()
    d_before = (date_before or "").replace("-", "").strip()

    for it in items:
        dur = it.get("duration")
        if min_duration is not None and (dur is None or float(dur) < min_duration):
            continue
        if max_duration is not None and dur is not None and float(dur) > max_duration:
            continue
        if exclude_shorts:
            url_l = str(it.get("url") or "").lower()
            if "/shorts/" in url_l or (dur is not None and float(dur) <= 60.0 and "youtube" in url_l):
                continue
        if exclude_live and (it.get("isLive") or it.get("liveStatus") in ("is_live", "is_upcoming")):
            continue
        title_l = str(it.get("title") or "").lower()
        if inc_l and inc_l not in title_l:
            continue
        if exc_l and exc_l in title_l:
            continue
        up_date = str(it.get("uploadDate") or it.get("upload_date") or "").replace("-", "").strip()
        if d_after and up_date and up_date < d_after:
            continue
        if d_before and up_date and up_date > d_before:
            continue
        if only_not_in_archive and archived_ids is not None:
            mid = str(it.get("id") or "")
            if mid and mid in archived_ids:
                continue
        out.append(it)
    return out
