"""Sequential SQLite schema migrations with pre-migration backup and atomic rollback."""

from __future__ import annotations

import logging
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

logger = logging.getLogger("savekit.migrations")

MigrationFn = Callable[[sqlite3.Connection], None]

MAX_PRE_MIGRATION_BACKUPS = 5


class MigrationError(RuntimeError):
    """Raised when a schema migration fails and has been rolled back."""


def _existing_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    return {row[1] for row in rows}


def _add_column_if_missing(conn: sqlite3.Connection, table: str, column: str, ddl: str) -> None:
    if column not in _existing_columns(conn, table):
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")


def migrate_v2_job_fields(conn: sqlite3.Connection) -> None:
    """F13.5: Extend jobs table with queue priority, retry, scheduling, source, hierarchy, and metadata columns."""
    columns: list[tuple[str, str]] = [
        ("priority", "INTEGER NOT NULL DEFAULT 0"),
        ("attempts", "INTEGER NOT NULL DEFAULT 0"),
        ("scheduled_at", "TEXT"),
        ("source", "TEXT DEFAULT 'api'"),
        ("subscription_id", "TEXT"),
        ("parent_id", "TEXT"),
        ("media_id", "TEXT"),
        ("duration", "REAL"),
        ("thumbnail_url", "TEXT"),
        ("file_hash", "TEXT"),
        ("tags", "TEXT"),
    ]
    for col, ddl in columns:
        _add_column_if_missing(conn, "jobs", col, ddl)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs (status, created_at)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_jobs_platform ON jobs (platform)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_jobs_parent ON jobs (parent_id)")


def migrate_v3_queue_engine_v2(conn: sqlite3.Connection) -> None:
    """F14: Add retry_at, error_category, queue_order, and requires_cookies columns to jobs."""
    columns: list[tuple[str, str]] = [
        ("retry_at", "TEXT"),
        ("error_category", "TEXT"),
        ("queue_order", "INTEGER NOT NULL DEFAULT 0"),
        ("requires_cookies", "INTEGER NOT NULL DEFAULT 0"),
    ]
    for col, ddl in columns:
        _add_column_if_missing(conn, "jobs", col, ddl)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_jobs_scheduled ON jobs (status, scheduled_at)")


def migrate_v4_rules_and_reorganize(conn: sqlite3.Connection) -> None:
    """F19: Add applied_rule column to jobs and reorganize_log table for undoable bulk moves."""
    _add_column_if_missing(conn, "jobs", "applied_rule", "TEXT")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS reorganize_log (
            op_id TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            entries_json TEXT NOT NULL,
            undone_at TEXT
        )
        """
    )


def migrate_v5_subscriptions_fts_and_tokens(conn: sqlite3.Connection) -> None:
    """F32: Add subscriptions, FTS5 job search index, and scoped local API tokens."""
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS subscriptions (
            id TEXT PRIMARY KEY,
            url TEXT NOT NULL,
            platform TEXT NOT NULL,
            title TEXT,
            interval_min INTEGER NOT NULL DEFAULT 360,
            last_checked_at TEXT,
            last_item_id TEXT,
            filters_json TEXT,
            preset TEXT,
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS subscription_seen (
            subscription_id TEXT NOT NULL,
            media_id TEXT NOT NULL,
            seen_at TEXT NOT NULL,
            PRIMARY KEY (subscription_id, media_id),
            FOREIGN KEY (subscription_id) REFERENCES subscriptions(id) ON DELETE CASCADE
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS api_tokens (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            token_hash TEXT NOT NULL UNIQUE,
            scopes_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            last_used_at TEXT,
            revoked_at TEXT
        )
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(
            job_id UNINDEXED,
            title,
            uploader,
            tags
        )
        """
    )
    # Backfill existing jobs into FTS5 index once
    conn.execute("DELETE FROM jobs_fts")
    conn.execute(
        """
        INSERT INTO jobs_fts (job_id, title, uploader, tags)
        SELECT id, COALESCE(title, ''), COALESCE(uploader, ''), COALESCE(tags, '') FROM jobs
        """
    )


def migrate_v6_library_and_perf(conn: sqlite3.Connection) -> None:
    """Create library_items + library_fts, job_speed_samples, sponsorblock_stats, and perf indexes (F17/F24)."""
    # Add F16/F20 subscription columns if missing
    sub_cols = {row[1] for row in conn.execute("PRAGMA table_info(subscriptions)").fetchall()}
    if "record_live" not in sub_cols:
        conn.execute("ALTER TABLE subscriptions ADD COLUMN record_live INTEGER NOT NULL DEFAULT 0")
    if "keep_last" not in sub_cols:
        conn.execute("ALTER TABLE subscriptions ADD COLUMN keep_last INTEGER")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS library_items (
            id TEXT PRIMARY KEY,
            job_id TEXT,
            path TEXT NOT NULL UNIQUE,
            platform TEXT,
            media_id TEXT,
            url TEXT,
            title TEXT,
            uploader TEXT,
            upload_date TEXT,
            media_type TEXT,
            ext TEXT,
            size INTEGER,
            duration REAL,
            width INTEGER,
            height INTEGER,
            vcodec TEXT,
            acodec TEXT,
            hash_quick TEXT,
            hash_full TEXT,
            tags TEXT,
            favorite INTEGER NOT NULL DEFAULT 0,
            rating INTEGER,
            added_at TEXT NOT NULL,
            last_seen_at TEXT NOT NULL,
            missing INTEGER NOT NULL DEFAULT 0
        )
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS library_fts USING fts5(
            item_id UNINDEXED,
            title,
            uploader,
            tags
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS job_speed_samples (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            job_id TEXT NOT NULL,
            sampled_at TEXT NOT NULL,
            speed_bps REAL NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS sponsorblock_stats (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            skipped_count INTEGER NOT NULL DEFAULT 0,
            skipped_seconds REAL NOT NULL DEFAULT 0.0,
            updated_at TEXT
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_jobs_status_created ON jobs(status, created_at)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_jobs_platform ON jobs(platform)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_library_platform_media ON library_items(platform, media_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_library_hash_quick ON library_items(hash_quick)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_speed_samples_job ON job_speed_samples(job_id, sampled_at)")


MIGRATIONS: list[tuple[int, MigrationFn]] = [
    (2, migrate_v2_job_fields),
    (3, migrate_v3_queue_engine_v2),
    (4, migrate_v4_rules_and_reorganize),
    (5, migrate_v5_subscriptions_fts_and_tokens),
    (6, migrate_v6_library_and_perf),
]


def latest_schema_version(migrations: list[tuple[int, MigrationFn]] | None = None) -> int:
    items = migrations if migrations is not None else MIGRATIONS
    return max((ver for ver, _ in items), default=1)


def get_schema_version(conn: sqlite3.Connection) -> int:
    """Read schema version from settings('meta:schema_version'), falling back to PRAGMA user_version (min 1)."""
    row = conn.execute("SELECT value FROM settings WHERE key = 'meta:schema_version'").fetchone()
    if row is not None:
        try:
            return max(1, int(row[0]))
        except (TypeError, ValueError):
            pass
    user_ver = conn.execute("PRAGMA user_version").fetchone()[0]
    return max(1, int(user_ver or 0))


def _set_schema_version(conn: sqlite3.Connection, version: int) -> None:
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('meta:schema_version', ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (str(version),),
    )
    conn.execute(f"PRAGMA user_version = {int(version)}")


def backup_database(db_path: Path, backups_dir: Path | None = None, keep: int = MAX_PRE_MIGRATION_BACKUPS) -> Path | None:
    """Create a consistent SQLite snapshot in backups/db-<timestamp>.sqlite and prune old snapshots."""
    if not db_path.exists() or db_path.stat().st_size == 0:
        return None
    target_dir = backups_dir or (db_path.parent / "backups")
    target_dir.mkdir(parents=True, exist_ok=True)

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
    dest = target_dir / f"db-{stamp}.sqlite"
    src = sqlite3.connect(db_path)
    dst = sqlite3.connect(dest)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()

    existing = sorted(target_dir.glob("db-*.sqlite"), key=lambda p: p.name, reverse=True)
    for old in existing[keep:]:
        try:
            old.unlink(missing_ok=True)
        except OSError:
            pass
    logger.info("Pre-migration DB backup saved to %s", dest)
    return dest


def run_migrations(
    db_path: Path,
    *,
    migrations: list[tuple[int, MigrationFn]] | None = None,
    backups_dir: Path | None = None,
) -> list[int]:
    """Apply pending migrations in order. Returns list of applied version numbers."""
    plan = sorted(migrations if migrations is not None else MIGRATIONS, key=lambda pair: pair[0])
    conn = sqlite3.connect(db_path, isolation_level=None, check_same_thread=False)
    try:
        conn.execute("PRAGMA foreign_keys=ON;")
        current = get_schema_version(conn)
        pending = [(ver, fn) for ver, fn in plan if ver > current]
        if not pending:
            # Ensure meta:schema_version is persisted even on fresh v1-only runs.
            row = conn.execute("SELECT value FROM settings WHERE key = 'meta:schema_version'").fetchone()
            if row is None:
                conn.execute("BEGIN IMMEDIATE")
                try:
                    _set_schema_version(conn, current)
                    conn.execute("COMMIT")
                except Exception:
                    conn.execute("ROLLBACK")
                    raise
            return []
    finally:
        conn.close()

    # Take backup before altering the schema.
    backup_database(db_path, backups_dir=backups_dir)

    applied: list[int] = []
    conn = sqlite3.connect(db_path, isolation_level=None, check_same_thread=False)
    try:
        conn.execute("PRAGMA foreign_keys=ON;")
        for version, fn in pending:
            logger.info("Applying database migration v%d (%s)", version, getattr(fn, "__name__", "migration"))
            conn.execute("BEGIN IMMEDIATE")
            try:
                fn(conn)
                _set_schema_version(conn, version)
                conn.execute("COMMIT")
                applied.append(version)
            except Exception as exc:
                try:
                    conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                logger.critical(
                    "Database migration v%d failed and was rolled back: %s",
                    version,
                    exc,
                    exc_info=True,
                )
                raise MigrationError(f"Veritabanı göçü v{version} başarısız oldu: {exc}") from exc
    finally:
        conn.close()
    return applied
