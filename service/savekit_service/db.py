from __future__ import annotations

import json
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from .config import UserSettings, upgrade_settings_dict
from .migrations import run_migrations


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class Database:
    """Thread-safe SQLite store (WAL mode) for SaveKit state."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self._lock = threading.RLock()
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA foreign_keys=ON;")
            with conn:
                yield conn
        finally:
            conn.close()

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
        run_migrations(self.db_path)

    def get_settings(self) -> UserSettings:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = 'user_settings'").fetchone()
            if not row:
                defaults = UserSettings()
                self.save_settings(defaults)
                return defaults
            raw = json.loads(row["value"])
            upgraded, changed = upgrade_settings_dict(raw)
            settings = UserSettings.model_validate(upgraded)
            if changed:
                self.save_settings(settings)
            return settings

    def save_settings(self, settings: UserSettings) -> UserSettings:
        payload = settings.model_dump_json()
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO settings (key, value) VALUES ('user_settings', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (payload,),
            )
        return settings

    def get_meta(self, key: str) -> str | None:
        """Small internal key/value store (shares the settings table; 'user_settings' is reserved)."""
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (f"meta:{key}",)).fetchone()
            return row["value"] if row else None

    def set_meta(self, key: str, value: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (f"meta:{key}", value),
            )

    def get_queue_summary(self) -> dict[str, Any]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT status, COUNT(*) AS cnt FROM jobs GROUP BY status"
            ).fetchall()
        counts = {r["status"]: r["cnt"] for r in rows}
        return {
            "active": counts.get("downloading", 0) + counts.get("processing", 0),
            "queued": counts.get("queued", 0) + counts.get("waiting_retry", 0),
            "scheduled": counts.get("scheduled", 0),
            "paused": counts.get("paused", 0),
            "needsAuth": counts.get("needs_auth", 0),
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

    def _row_to_job(self, row: sqlite3.Row) -> dict[str, Any]:
        keys = set(row.keys())
        output_path = row["output_path"]
        output_files = json.loads(row["output_files"]) if row["output_files"] else []
        file_exists: bool | None = None
        if row["status"] == "completed":
            if output_path:
                file_exists = Path(output_path).exists()
            elif output_files:
                file_exists = any(Path(f).exists() for f in output_files)
        raw_tags = row["tags"] if "tags" in keys else None
        tags = json.loads(raw_tags) if raw_tags else []
        return {
            "id": row["id"],
            "url": row["url"],
            "platform": row["platform"],
            "title": row["title"],
            "uploader": row["uploader"],
            "mediaType": row["media_type"],
            "engine": row["engine"],
            "engineAttempts": json.loads(row["engine_attempts"]) if row["engine_attempts"] else [],
            "status": row["status"],
            "stage": row["stage"],
            "progress": row["progress"],
            "downloadedBytes": row["downloaded_bytes"],
            "totalBytes": row["total_bytes"],
            "speedBps": row["speed_bps"],
            "etaSeconds": row["eta_seconds"],
            "outputPath": output_path,
            "outputFiles": output_files,
            "fileExists": file_exists,
            "options": json.loads(row["options_json"]) if row["options_json"] else {},
            "error": row["error"],
            "watermarkWarning": row["watermark_warning"],
            "priority": int(row["priority"]) if "priority" in keys and row["priority"] is not None else 0,
            "attempts": int(row["attempts"]) if "attempts" in keys and row["attempts"] is not None else 0,
            "scheduledAt": row["scheduled_at"] if "scheduled_at" in keys else None,
            "retryAt": row["retry_at"] if "retry_at" in keys else None,
            "errorCategory": row["error_category"] if "error_category" in keys else None,
            "queueOrder": int(row["queue_order"]) if "queue_order" in keys and row["queue_order"] is not None else 0,
            "requiresCookies": bool(row["requires_cookies"]) if "requires_cookies" in keys and row["requires_cookies"] is not None else False,
            "source": (row["source"] or "api") if "source" in keys else "api",
            "subscriptionId": row["subscription_id"] if "subscription_id" in keys else None,
            "parentId": row["parent_id"] if "parent_id" in keys else None,
            "mediaId": row["media_id"] if "media_id" in keys else None,
            "duration": row["duration"] if "duration" in keys else None,
            "thumbnailUrl": row["thumbnail_url"] if "thumbnail_url" in keys else None,
            "fileHash": row["file_hash"] if "file_hash" in keys else None,
            "tags": tags,
            "appliedRule": row["applied_rule"] if "applied_rule" in keys else None,
            "createdAt": row["created_at"],
            "updatedAt": row["updated_at"],
            "completedAt": row["completed_at"],
        }

    def create_job(
        self,
        *,
        job_id: str,
        url: str,
        platform: str,
        title: str | None,
        options: dict[str, Any],
        priority: int = 0,
        scheduled_at: str | None = None,
        source: str = "api",
        subscription_id: str | None = None,
        parent_id: str | None = None,
        media_id: str | None = None,
        duration: float | None = None,
        thumbnail_url: str | None = None,
        tags: list[str] | None = None,
        status: str = "queued",
        stage: str = "queued",
        queue_order: int | None = None,
        requires_cookies: bool = False,
        applied_rule: str | None = None,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        tags_json = json.dumps(tags, ensure_ascii=False) if tags else None
        with self._lock, self._connect() as conn:
            if queue_order is None:
                row_max = conn.execute("SELECT COALESCE(MAX(queue_order), 0) FROM jobs").fetchone()
                queue_order = int(row_max[0]) + 1
            conn.execute(
                """
                INSERT INTO jobs (
                    id, url, platform, title, status, stage, progress,
                    options_json, priority, attempts, scheduled_at, source,
                    subscription_id, parent_id, media_id, duration, thumbnail_url,
                    tags, queue_order, requires_cookies, applied_rule, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    url,
                    platform,
                    title,
                    status,
                    stage,
                    json.dumps(options, ensure_ascii=False),
                    int(priority),
                    scheduled_at,
                    source or "api",
                    subscription_id,
                    parent_id,
                    media_id,
                    duration,
                    thumbnail_url,
                    tags_json,
                    int(queue_order),
                    1 if requires_cookies else 0,
                    applied_rule,
                    now,
                    now,
                ),
            )
            conn.execute(
                "INSERT INTO jobs_fts (job_id, title, uploader, tags) VALUES (?, ?, ?, ?)",
                (job_id, title or "", "", tags_json or ""),
            )
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        return self._row_to_job(row)

    def list_interrupted_jobs(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM jobs
                WHERE status IN ('queued', 'downloading', 'processing', 'paused', 'waiting_retry', 'scheduled')
                ORDER BY priority DESC, queue_order ASC, created_at ASC
                """
            ).fetchall()
        return [self._row_to_job(r) for r in rows]

    def clear_jobs_by_status(self, status_val: str) -> int:
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM jobs WHERE status = ?", (status_val,))
            return cur.rowcount

    def fail_interrupted_jobs(self, message: str) -> int:
        """Jobs left active by a previous run (crash, quit mid-download) can never finish:
        mark them failed so they stop counting as active and can be retried."""
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                """
                UPDATE jobs SET status = 'failed', stage = 'interrupted', error = ?, speed_bps = NULL,
                       eta_seconds = NULL, updated_at = ?
                WHERE status IN ('queued', 'downloading', 'processing', 'paused')
                """,
                (message, now),
            )
            return cur.rowcount

    def update_job(self, job_id: str, **fields: Any) -> dict[str, Any] | None:
        column_map = {
            "title": "title",
            "uploader": "uploader",
            "mediaType": "media_type",
            "engine": "engine",
            "engineAttempts": "engine_attempts",
            "status": "status",
            "stage": "stage",
            "progress": "progress",
            "downloadedBytes": "downloaded_bytes",
            "totalBytes": "total_bytes",
            "speedBps": "speed_bps",
            "etaSeconds": "eta_seconds",
            "outputPath": "output_path",
            "outputFiles": "output_files",
            "error": "error",
            "watermarkWarning": "watermark_warning",
            "priority": "priority",
            "attempts": "attempts",
            "scheduledAt": "scheduled_at",
            "retryAt": "retry_at",
            "errorCategory": "error_category",
            "queueOrder": "queue_order",
            "requiresCookies": "requires_cookies",
            "source": "source",
            "subscriptionId": "subscription_id",
            "parentId": "parent_id",
            "mediaId": "media_id",
            "duration": "duration",
            "thumbnailUrl": "thumbnail_url",
            "fileHash": "file_hash",
            "tags": "tags",
            "appliedRule": "applied_rule",
            "options": "options_json",
            "completedAt": "completed_at",
        }
        sets: list[str] = ["updated_at = ?"]
        vals: list[Any] = [utc_now_iso()]
        for key, value in fields.items():
            col = column_map.get(key)
            if not col:
                continue
            if key in ("engineAttempts", "outputFiles", "tags", "options") and value is not None and not isinstance(value, str):
                value = json.dumps(value, ensure_ascii=False)
            elif key == "requiresCookies":
                value = 1 if value else 0
            sets.append(f"{col} = ?")
            vals.append(value)
        vals.append(job_id)

        with self._lock, self._connect() as conn:
            conn.execute(f"UPDATE jobs SET {', '.join(sets)} WHERE id = ?", vals)
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if row is not None and any(k in fields for k in ("title", "uploader", "tags")):
                conn.execute("DELETE FROM jobs_fts WHERE job_id = ?", (job_id,))
                conn.execute(
                    "INSERT INTO jobs_fts (job_id, title, uploader, tags) VALUES (?, ?, ?, ?)",
                    (job_id, row["title"] or "", row["uploader"] or "", row["tags"] or ""),
                )
        return self._row_to_job(row) if row else None

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        return self._row_to_job(row) if row else None

    def list_jobs(
        self,
        *,
        status: str | None = None,
        platform: str | None = None,
        query: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if status and status != "all":
            if status == "active":
                clauses.append("status IN ('queued', 'downloading', 'processing', 'paused', 'waiting_retry', 'scheduled', 'needs_auth')")
            else:
                clauses.append("status = ?")
                params.append(status)
        if platform and platform != "all":
            clauses.append("platform = ?")
            params.append(platform)
        if query:
            clauses.append("(title LIKE ? OR url LIKE ? OR uploader LIKE ?)")
            like = f"%{query}%"
            params.extend([like, like, like])
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM jobs {where} ORDER BY created_at DESC LIMIT ?"
        params.append(limit)
        with self._lock, self._connect() as conn:
            rows = conn.execute(sql, params).fetchall()
        return [self._row_to_job(r) for r in rows]

    def delete_job(self, job_id: str) -> bool:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM jobs_fts WHERE job_id = ?", (job_id,))
            cur = conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
        return cur.rowcount > 0

    def record_archive(self, platform: str, media_id: str, url: str, file_path: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO download_archive (platform, media_id, url, file_path, downloaded_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (platform, media_id, url, file_path, utc_now_iso()),
            )

    def find_archive_entry(self, platform: str, media_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM download_archive WHERE platform = ? AND media_id = ?",
                (platform, media_id),
            ).fetchone()
        if not row:
            return None
        return {
            "platform": row["platform"],
            "mediaId": row["media_id"],
            "url": row["url"],
            "filePath": row["file_path"],
            "downloadedAt": row["downloaded_at"],
        }

    def list_archived_media_ids(self, platform: str | None = None) -> set[str]:
        with self._lock, self._connect() as conn:
            if platform:
                rows = conn.execute(
                    "SELECT media_id FROM download_archive WHERE platform = ?", (platform,)
                ).fetchall()
            else:
                rows = conn.execute("SELECT media_id FROM download_archive").fetchall()
        return {str(r["media_id"]) for r in rows if r["media_id"]}

    def find_completed_job_by_media(self, platform: str, media_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM jobs WHERE platform = ? AND media_id = ? AND status = 'completed' ORDER BY completed_at DESC LIMIT 1",
                (platform, media_id),
            ).fetchone()
        return self._row_to_job(row) if row else None

    def list_child_jobs(self, parent_id: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM jobs WHERE parent_id = ? ORDER BY queue_order ASC, created_at ASC",
                (parent_id,),
            ).fetchall()
        return [self._row_to_job(r) for r in rows]

    def list_completed_jobs_older_than(self, cutoff_iso: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM jobs
                WHERE status = 'completed'
                  AND COALESCE(completed_at, updated_at, created_at) < ?
                ORDER BY COALESCE(completed_at, updated_at, created_at) ASC
                """,
                (cutoff_iso,),
            ).fetchall()
        return [self._row_to_job(r) for r in rows]

    def save_reorganize_op(self, op_id: str, entries: list[dict[str, Any]]) -> None:
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO reorganize_log (op_id, created_at, entries_json) VALUES (?, ?, ?)",
                (op_id, utc_now_iso(), json.dumps(entries, ensure_ascii=False)),
            )

    def get_reorganize_op(self, op_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM reorganize_log WHERE op_id = ?", (op_id,)).fetchone()
        if not row:
            return None
        return {
            "opId": row["op_id"],
            "createdAt": row["created_at"],
            "entries": json.loads(row["entries_json"]),
            "undoneAt": row["undone_at"],
        }

    def wal_checkpoint(self) -> None:
        """Flush WAL frames to the main database file before graceful exit (F27.7)."""
        with self._lock, self._connect() as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE);")

    def mark_reorganize_undone(self, op_id: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("UPDATE reorganize_log SET undone_at = ? WHERE op_id = ?", (utc_now_iso(), op_id))

    # ── F32.6: Full-text library search (SQLite FTS5) ──────────────────────

    def search_library(
        self,
        *,
        query: str | None = None,
        tag: str | None = None,
        platform: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        q = (query or "").strip()
        with self._lock, self._connect() as conn:
            params: list[Any] = []
            clauses: list[str] = []
            if q:
                # Escape FTS5 tokens safely as quoted prefix queries
                tokens = [tok.replace('"', "") for tok in q.split() if tok.strip()]
                fts_expr = " ".join(f'"{t}"*' for t in tokens if t)
                if fts_expr:
                    clauses.append("j.id IN (SELECT job_id FROM jobs_fts WHERE jobs_fts MATCH ?)")
                    params.append(fts_expr)
            if platform and platform != "all":
                clauses.append("j.platform = ?")
                params.append(platform)
            if tag and tag.strip():
                clauses.append("j.tags LIKE ?")
                params.append(f'%"{tag.strip()}"%')
            where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
            params.append(limit)
            rows = conn.execute(
                f"SELECT j.* FROM jobs j {where} ORDER BY COALESCE(j.completed_at, j.created_at) DESC LIMIT ?",
                params,
            ).fetchall()
        return [self._row_to_job(r) for r in rows]

    # ── F32.1: Subscriptions ───────────────────────────────────────────────

    def _row_to_subscription(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "url": row["url"],
            "platform": row["platform"],
            "title": row["title"],
            "intervalMin": int(row["interval_min"]),
            "lastCheckedAt": row["last_checked_at"],
            "lastItemId": row["last_item_id"],
            "filters": json.loads(row["filters_json"]) if row["filters_json"] else {},
            "preset": row["preset"],
            "enabled": bool(row["enabled"]),
            "createdAt": row["created_at"],
        }

    def create_subscription(
        self,
        *,
        sub_id: str,
        url: str,
        platform: str,
        title: str | None,
        interval_min: int = 360,
        filters: dict[str, Any] | None = None,
        preset: str | None = None,
        enabled: bool = True,
    ) -> dict[str, Any]:
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO subscriptions (
                    id, url, platform, title, interval_min, filters_json, preset, enabled, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    sub_id,
                    url,
                    platform,
                    title or url,
                    int(interval_min),
                    json.dumps(filters or {}, ensure_ascii=False),
                    preset,
                    1 if enabled else 0,
                    now,
                ),
            )
            row = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        return self._row_to_subscription(row)

    def get_subscription(self, sub_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        return self._row_to_subscription(row) if row else None

    def list_subscriptions(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT * FROM subscriptions ORDER BY created_at DESC").fetchall()
        return [self._row_to_subscription(r) for r in rows]

    def update_subscription(self, sub_id: str, **fields: Any) -> dict[str, Any] | None:
        col_map = {
            "title": "title",
            "intervalMin": "interval_min",
            "lastCheckedAt": "last_checked_at",
            "lastItemId": "last_item_id",
            "filters": "filters_json",
            "preset": "preset",
            "enabled": "enabled",
        }
        sets: list[str] = []
        vals: list[Any] = []
        for key, value in fields.items():
            col = col_map.get(key)
            if not col:
                continue
            if key == "filters" and not isinstance(value, str):
                value = json.dumps(value or {}, ensure_ascii=False)
            elif key == "enabled":
                value = 1 if value else 0
            sets.append(f"{col} = ?")
            vals.append(value)
        if not sets:
            return self.get_subscription(sub_id)
        vals.append(sub_id)
        with self._lock, self._connect() as conn:
            conn.execute(f"UPDATE subscriptions SET {', '.join(sets)} WHERE id = ?", vals)
            row = conn.execute("SELECT * FROM subscriptions WHERE id = ?", (sub_id,)).fetchone()
        return self._row_to_subscription(row) if row else None

    def delete_subscription(self, sub_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM subscriptions WHERE id = ?", (sub_id,))
        return cur.rowcount > 0

    def mark_subscription_seen(self, sub_id: str, media_ids: list[str]) -> None:
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            conn.executemany(
                "INSERT OR IGNORE INTO subscription_seen (subscription_id, media_id, seen_at) VALUES (?, ?, ?)",
                [(sub_id, mid, now) for mid in media_ids if mid],
            )

    def list_subscription_seen(self, sub_id: str) -> set[str]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT media_id FROM subscription_seen WHERE subscription_id = ?", (sub_id,)
            ).fetchall()
        return {str(r["media_id"]) for r in rows}

    # ── F32.9: Scoped local API tokens ─────────────────────────────────────

    def create_api_token(self, *, token_id: str, name: str, token_hash: str, scopes: list[str]) -> dict[str, Any]:
        now = utc_now_iso()
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO api_tokens (id, name, token_hash, scopes_json, created_at) VALUES (?, ?, ?, ?, ?)",
                (token_id, name, token_hash, json.dumps(scopes), now),
            )
            row = conn.execute("SELECT * FROM api_tokens WHERE id = ?", (token_id,)).fetchone()
        return {
            "id": row["id"],
            "name": row["name"],
            "scopes": json.loads(row["scopes_json"]),
            "createdAt": row["created_at"],
            "lastUsedAt": row["last_used_at"],
            "revokedAt": row["revoked_at"],
        }

    def list_api_tokens(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute("SELECT * FROM api_tokens ORDER BY created_at DESC").fetchall()
        return [
            {
                "id": r["id"],
                "name": r["name"],
                "scopes": json.loads(r["scopes_json"]),
                "createdAt": r["created_at"],
                "lastUsedAt": r["last_used_at"],
                "revokedAt": r["revoked_at"],
            }
            for r in rows
        ]

    def find_active_api_token_by_hash(self, token_hash: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL",
                (token_hash,),
            ).fetchone()
        if not row:
            return None
        return {
            "id": row["id"],
            "name": row["name"],
            "scopes": json.loads(row["scopes_json"]),
        }

    def touch_api_token(self, token_id: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("UPDATE api_tokens SET last_used_at = ? WHERE id = ?", (utc_now_iso(), token_id))

    def revoke_api_token(self, token_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                "UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
                (utc_now_iso(), token_id),
            )
        return cur.rowcount > 0
