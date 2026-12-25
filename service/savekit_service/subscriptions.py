"""Channel / playlist / profile subscription watcher (F32.1)."""

from __future__ import annotations

import logging
import threading
import uuid
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any
from xml.sax.saxutils import escape as xml_escape

from .db import Database
from .engines.router import EngineRouter
from .engines.ytdlp_engine import detect_platform
from .jobs import JobManager
from .models import DownloadOptions, DownloadRequest, web_image_url
from .security import validate_public_url
from .url_utils import filter_media_items
from .ws import ConnectionManager

logger = logging.getLogger("savekit.subscriptions")


class SubscriptionManager:
    """Periodically polls subscribed channels/playlists and queues unseen items."""

    def __init__(
        self,
        *,
        db: Database,
        router: EngineRouter,
        jobs: JobManager,
        ws: ConnectionManager,
    ) -> None:
        self.db = db
        self.router = router
        self.jobs = jobs
        self.ws = ws
        self._sem = threading.Semaphore(2)

    def create(
        self,
        *,
        url: str,
        title: str | None = None,
        interval_min: int = 360,
        filters: dict[str, Any] | None = None,
        preset: str | None = None,
        enabled: bool = True,
        seed_existing: bool = False,
    ) -> dict[str, Any]:
        clean = validate_public_url(url)
        platform = detect_platform(clean)
        sub_id = f"sub_{uuid.uuid4().hex[:10]}"
        sub = self.db.create_subscription(
            sub_id=sub_id,
            url=clean,
            platform=platform,
            title=title or clean,
            interval_min=max(5, int(interval_min)),
            filters=filters,
            preset=preset,
            enabled=enabled,
        )
        if seed_existing:
            try:
                page = self.router.extract_items_page(clean, offset=0, limit=30)
                media_ids = [str(it.get("id") or it.get("url")) for it in (page.get("items") or []) if it.get("id") or it.get("url")]
                if media_ids:
                    self.db.mark_subscription_seen(sub_id, media_ids)
                    self.db.update_subscription(sub_id, lastItemId=media_ids[0], title=page.get("title") or sub["title"])
            except Exception as exc:
                logger.debug("Initial subscription seed skipped for %s: %s", sub_id, exc)
        return self.db.get_subscription(sub_id) or sub

    def check_one(self, sub_id: str, *, max_items: int = 20) -> dict[str, Any]:
        sub = self.db.get_subscription(sub_id)
        if not sub:
            raise FileNotFoundError("Abonelik bulunamadı.")

        with self._sem:
            try:
                page = self.router.extract_items_page(sub["url"], offset=0, limit=max_items)
                raw_items = list(page.get("items") or [])
                flt = sub.get("filters") or {}
                archived = self.db.list_archived_media_ids(sub["platform"])
                filtered = filter_media_items(
                    raw_items,
                    min_duration=flt.get("minDuration"),
                    max_duration=flt.get("maxDuration"),
                    date_after=flt.get("dateAfter"),
                    date_before=flt.get("dateBefore"),
                    title_includes=flt.get("titleIncludes"),
                    title_excludes=flt.get("titleExcludes"),
                    exclude_shorts=bool(flt.get("excludeShorts")),
                    exclude_live=bool(flt.get("excludeLive")),
                    archived_ids=archived,
                    only_not_in_archive=True,
                )

                seen_ids = self.db.list_subscription_seen(sub_id)
                queued_jobs: list[dict[str, Any]] = []
                newly_seen: list[str] = []

                for item in filtered:
                    mid = str(item.get("id") or item.get("url") or "")
                    item_url = str(item.get("url") or "").strip()
                    if not mid or not item_url or mid in seen_ids:
                        continue
                    try:
                        clean_item_url = validate_public_url(item_url)
                    except ValueError:
                        continue
                    req = DownloadRequest(
                        url=clean_item_url,
                        preset=sub.get("preset") or (sub["platform"] if sub["platform"] in self.db.get_settings().presets else None),
                        options=DownloadOptions(mode="best"),
                        title=item.get("title"),
                        duration=item.get("duration"),
                        thumbnailUrl=web_image_url(item.get("thumbnail")),
                        source="subscription",
                        subscriptionId=sub_id,
                    )
                    queued_jobs.append(self.jobs.enqueue(req))
                    newly_seen.append(mid)

                if newly_seen:
                    self.db.mark_subscription_seen(sub_id, newly_seen)

                now_iso = datetime.now(timezone.utc).isoformat()
                last_id = newly_seen[0] if newly_seen else sub.get("lastItemId")
                updated_title = sub.get("title")
                if (not updated_title or updated_title == sub["url"]) and page.get("title"):
                    updated_title = page["title"]
                self.db.update_subscription(
                    sub_id,
                    lastCheckedAt=now_iso,
                    lastItemId=last_id,
                    title=updated_title,
                )
                self.ws.broadcast_threadsafe(
                    {"type": "subscription.checked", "id": sub_id, "newCount": len(queued_jobs), "error": None}
                )
                return {"id": sub_id, "newCount": len(queued_jobs), "jobs": queued_jobs, "error": None}
            except Exception as exc:
                self.db.update_subscription(sub_id, lastCheckedAt=datetime.now(timezone.utc).isoformat())
                self.ws.broadcast_threadsafe(
                    {"type": "subscription.checked", "id": sub_id, "newCount": 0, "error": str(exc)}
                )
                return {"id": sub_id, "newCount": 0, "jobs": [], "error": str(exc)}

    def check_due(self, *, now: datetime | None = None) -> list[dict[str, Any]]:
        ref = now or datetime.now(timezone.utc)
        results: list[dict[str, Any]] = []
        for sub in self.db.list_subscriptions():
            if not sub.get("enabled"):
                continue
            last = sub.get("lastCheckedAt")
            due = True
            if last:
                try:
                    dt = datetime.fromisoformat(str(last))
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    elapsed_min = (ref - dt).total_seconds() / 60.0
                    due = elapsed_min >= float(sub.get("intervalMin") or 360)
                except Exception:
                    due = True
            if due:
                results.append(self.check_one(sub["id"]))
        return results

    def mark_all_seen(self, sub_id: str, *, max_items: int = 50) -> dict[str, Any]:
        sub = self.db.get_subscription(sub_id)
        if not sub:
            raise FileNotFoundError("Abonelik bulunamadı.")
        page = self.router.extract_items_page(sub["url"], offset=0, limit=max_items)
        ids = [
            str(it.get("id") or it.get("url"))
            for it in (page.get("items") or [])
            if it.get("id") or it.get("url")
        ]
        if ids:
            self.db.mark_subscription_seen(sub_id, ids)
            self.db.update_subscription(sub_id, lastItemId=ids[0], lastCheckedAt=datetime.now(timezone.utc).isoformat())
        return {"id": sub_id, "markedCount": len(ids)}


def export_subscriptions_opml(subs: list[dict[str, Any]]) -> str:
    """Export subscriptions as YouTube-compatible OPML 2.0 XML (F16.3)."""
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<opml version="2.0">',
        "  <head><title>SaveKit Abonelikleri</title></head>",
        "  <body>",
        '    <outline text="SaveKit" title="SaveKit">',
    ]
    for s in subs:
        title = xml_escape(str(s.get("title") or s.get("url") or ""))
        url = xml_escape(str(s.get("url") or ""))
        lines.append(f'      <outline type="rss" text="{title}" title="{title}" xmlUrl="{url}" htmlUrl="{url}" />')
    lines.extend(["    </outline>", "  </body>", "</opml>"])
    return "\n".join(lines) + "\n"


def parse_subscriptions_opml(xml_text: str) -> list[dict[str, str]]:
    """Parse outline entries from an OPML XML file (YouTube Takeout compatible)."""
    entries: list[dict[str, str]] = []
    root = ET.fromstring(xml_text.strip())
    for node in root.iter("outline"):
        url = (node.attrib.get("htmlUrl") or node.attrib.get("xmlUrl") or "").strip()
        if not url:
            continue
        title = (node.attrib.get("title") or node.attrib.get("text") or url).strip()
        entries.append({"url": url, "title": title})
    return entries
