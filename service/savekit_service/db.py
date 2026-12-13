from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import UserSettings


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Database:
    """Thread-safe SQLite store (WAL mode) for SaveKit state."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._lock = threading.RLock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        return conn

    def _init_schema(self) -> None:
        with self._lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    url TEXT NOT NULL,
                    platform TEXT NOT NULL,
                    title TEXT,
                    uploader TEXT,
                    media_type TEXT,
                    engine TEXT,
                    engine_attempts TEXT,
                    status TEXT NOT NULL,
                    stage TEXT NOT NULL,
                    progress REAL NOT NULL DEFAULT 0,
                    downloaded_bytes INTEGER,
                    total_bytes INTEGER,
                    speed_bps REAL,
                    eta_seconds INTEGER,
                    output_path TEXT,
                    output_files TEXT,
                    options_json TEXT,
                    error TEXT,
                    watermark_warning TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    completed_at TEXT
                );

                CREATE TABLE IF NOT EXISTS site_permissions (
                    domain TEXT PRIMARY KEY,
                    policy TEXT NOT NULL, -- 'always' | 'deny'
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS platform_health (
                    platform TEXT PRIMARY KEY,
                    status TEXT NOT NULL, -- 'green' | 'yellow' | 'red' | 'unknown'
                    checked_at TEXT,
                    latency_ms INTEGER,
                    message TEXT
                );

                CREATE TABLE IF NOT EXISTS adapter_reports (
                    platform TEXT PRIMARY KEY,
                    status TEXT NOT NULL, -- 'ok' | 'degraded'
                    url TEXT,
                    reason TEXT,
                    reported_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS download_archive (
                    platform TEXT NOT NULL,
                    media_id TEXT NOT NULL,
                    url TEXT,
                    file_path TEXT,
                    downloaded_at TEXT NOT NULL,
                    PRIMARY KEY (platform, media_id)
                );
                """
            )

    def get_settings(self) -> UserSettings:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = 'user_settings'").fetchone()
            if not row:
                defaults = UserSettings()
                self.save_settings(defaults)
                return defaults
            data = json.loads(row["value"])
            return UserSettings.model_validate(data)

    def save_settings(self, settings: UserSettings) -> UserSettings:
        payload = settings.model_dump_json()
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('user_settings', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (payload,),
            )
        return settings

    def get_queue_summary(self) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT status, COUNT(*) AS cnt FROM jobs GROUP BY status"
            ).fetchall()
        counts = {r["status"]: r["cnt"] for r in rows}
        return {
            "active": counts.get("downloading", 0) + counts.get("processing", 0),
            "queued": counts.get("queued", 0),
            "paused": counts.get("paused", 0),
            "completed": counts.get("completed", 0),
            "failed": counts.get("failed", 0),
        }

    def get_platform_health(self) -> dict[str, dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT * FROM platform_health").fetchall()
        return {
            r["platform"]: {
                "status": r["status"],
                "checkedAt": r["checked_at"],
                "latencyMs": r["latency_ms"],
                "message": r["message"],
            }
            for r in rows
        }

    def upsert_platform_health(
        self,
        platform: str,
        status: str,
        latency_ms: int | None = None,
        message: str | None = None,
    ) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO platform_health (platform, status, checked_at, latency_ms, message)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(platform) DO UPDATE SET
                    status = excluded.status,
                    checked_at = excluded.checked_at,
                    latency_ms = excluded.latency_ms,
                    message = excluded.message
                """,
                (platform, status, utc_now_iso(), latency_ms, message),
            )

    def list_permissions(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT domain, policy, updated_at FROM site_permissions ORDER BY domain"
            ).fetchall()
        return [
            {"domain": r["domain"], "policy": r["policy"], "updatedAt": r["updated_at"]}
            for r in rows
        ]

    def set_permission(self, domain: str, policy: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO site_permissions (domain, policy, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(domain) DO UPDATE SET
                    policy = excluded.policy,
                    updated_at = excluded.updated_at
                """,
                (domain.lower(), policy, utc_now_iso()),
            )

    def delete_permission(self, domain: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM site_permissions WHERE domain = ?", (domain.lower(),))

    def clear_permissions(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM site_permissions")

    def upsert_adapter_report(self, platform: str, status: str, url: str | None, reason: str | None) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO adapter_reports (platform, status, url, reason, reported_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(platform) DO UPDATE SET
                    status = excluded.status,
                    url = excluded.url,
                    reason = excluded.reason,
                    reported_at = excluded.reported_at
                """,
                (platform, status, url, reason, utc_now_iso()),
            )

    def list_adapter_reports(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT * FROM adapter_reports ORDER BY platform").fetchall()
        return [
            {
                "platform": r["platform"],
                "status": r["status"],
                "url": r["url"],
                "reason": r["reason"],
                "reportedAt": r["reported_at"],
            }
            for r in rows
        ]
