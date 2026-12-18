from __future__ import annotations

import logging
import threading
import time
from typing import Any

from .db import Database
from .engines.router import EngineRouter
from .engines.ytdlp_engine import AuthRequiredError
from .ws import ConnectionManager

logger = logging.getLogger("savekit.health")

# Well-known public probe URLs per major platform (metadata-only, never downloads media)
PLATFORM_PROBES: dict[str, str] = {
    "youtube": "https://www.youtube.com/watch?v=jNQXAC9IVRw",
    "tiktok": "https://www.tiktok.com/@tiktok/video/7106594312292453675",
    "x": "https://x.com/SpaceX/status/1845442658397049011",
    "vimeo": "https://vimeo.com/1084537",
    "soundcloud": "https://soundcloud.com/forss/flickermood",
    "pinterest": "https://www.pinterest.com/pin/10907224088627219/",
    "dailymotion": "https://www.dailymotion.com/video/x2jvvep",
    "twitch": "https://www.twitch.tv/twitch",
    "reddit": "https://www.reddit.com/r/videos/",
    "instagram": "https://www.instagram.com/instagram/",
}


class PlatformHealthMonitor:
    """Runs lightweight metadata-only probes against major platforms (daily or on demand)."""

    def __init__(self, *, router: EngineRouter, db: Database, ws: ConnectionManager) -> None:
        self.router = router
        self.db = db
        self.ws = ws
        self._lock = threading.Lock()
        self._running = False

    @property
    def running(self) -> bool:
        return self._running

    def probe_one(self, platform: str, url: str) -> dict[str, Any]:
        started = time.perf_counter()
        try:
            info = self.router.extract_info(url)
            latency_ms = int((time.perf_counter() - started) * 1000)
            status = "green" if latency_ms < 8000 else "yellow"
            msg = f"{info.engine} · {info.title[:48]}"
            # F28.4: Verify YouTube returns formats above 720p (catches missing/broken JS runtime)
            if platform == "youtube" and info.formats:
                max_h = max((f.height or 0 for f in info.formats if f.hasVideo), default=0)
                if max_h <= 720:
                    status = "yellow"
                    msg = f"720p üstü biçim bulunamadı (en yüksek {max_h}p · JS runtime/deno kontrol et)"
            self.db.upsert_platform_health(platform, status, latency_ms=latency_ms, message=msg)
            return {"platform": platform, "status": status, "latencyMs": latency_ms, "message": msg}
        except AuthRequiredError as exc:
            latency_ms = int((time.perf_counter() - started) * 1000)
            msg = f"Oturum gerekli ({exc.reason})"
            self.db.upsert_platform_health(platform, "yellow", latency_ms=latency_ms, message=msg)
            return {"platform": platform, "status": "yellow", "latencyMs": latency_ms, "message": msg}
        except Exception as exc:
            latency_ms = int((time.perf_counter() - started) * 1000)
            msg = str(exc)[:140]
            self.db.upsert_platform_health(platform, "red", latency_ms=latency_ms, message=msg)
            return {"platform": platform, "status": "red", "latencyMs": latency_ms, "message": msg}

    def run_all(self, platforms: list[str] | None = None) -> dict[str, Any]:
        if not self._lock.acquire(blocking=False):
            return {"running": True, "results": self.db.get_platform_health()}
        self._running = True
        try:
            targets = platforms or list(PLATFORM_PROBES.keys())
            results: dict[str, Any] = {}
            for plat in targets:
                url = PLATFORM_PROBES.get(plat)
                if not url:
                    continue
                results[plat] = self.probe_one(plat, url)
            self.ws.broadcast_threadsafe(
                {"type": "health.updated", "platforms": self.db.get_platform_health()}
            )
            return {"running": False, "results": results}
        finally:
            self._running = False
            self._lock.release()
