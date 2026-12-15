from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from savekit_service.db import Database
from savekit_service.migrations import (
    MIGRATIONS,
    MigrationError,
    get_schema_version,
    latest_schema_version,
    run_migrations,
)


def _create_v1_db(path: Path) -> None:
    """Create a legacy v1 SaveKit SQLite database without meta:schema_version or F13.5 columns."""
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE jobs (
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
        INSERT INTO jobs (id, url, platform, title, status, stage, progress, created_at, updated_at)
        VALUES ('job_legacy_1', 'https://youtube.com/watch?v=abc', 'youtube', 'Eski Video', 'completed', 'completed', 100, '2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z');
        """
    )
    conn.commit()
    conn.close()


def test_v1_database_migrates_preserving_rows_and_creating_backup(tmp_path: Path):
    db_path = tmp_path / "savekit.db"
    _create_v1_db(db_path)

    db = Database(db_path)

    # Pre-migration backup was created
    backups = list((tmp_path / "backups").glob("db-*.sqlite"))
    assert len(backups) == 1

    # Schema version reached latest
    conn = sqlite3.connect(db_path)
    assert get_schema_version(conn) == latest_schema_version()
    cols = {r[1] for r in conn.execute("PRAGMA table_info(jobs)").fetchall()}
    conn.close()

    for expected_col in (
        "priority",
        "attempts",
        "scheduled_at",
        "source",
        "subscription_id",
        "parent_id",
        "media_id",
        "duration",
        "thumbnail_url",
        "file_hash",
        "tags",
    ):
        assert expected_col in cols

    # Legacy row preserved with sensible defaults
    legacy = db.get_job("job_legacy_1")
    assert legacy is not None
    assert legacy["title"] == "Eski Video"
    assert legacy["priority"] == 0
    assert legacy["attempts"] == 0
    assert legacy["source"] == "api"
    assert legacy["tags"] == []

    # Second open is idempotent: no migrations re-run, no extra backup created
    applied_again = run_migrations(db_path)
    assert applied_again == []
    assert len(list((tmp_path / "backups").glob("db-*.sqlite"))) == 1


def test_failed_migration_rolls_back_atomically(tmp_path: Path):
    db_path = tmp_path / "savekit.db"
    _create_v1_db(db_path)
    # First bring DB to latest valid version
    Database(db_path)
    base_version = latest_schema_version()

    def broken_migration(conn: sqlite3.Connection) -> None:
        conn.execute("CREATE TABLE temp_should_rollback (id INTEGER PRIMARY KEY)")
        conn.execute("INSERT INTO temp_should_rollback VALUES (1)")
        raise RuntimeError("Simule edilmis goc hatasi")

    custom_plan = [*MIGRATIONS, (base_version + 1, broken_migration)]
    with pytest.raises(MigrationError):
        run_migrations(db_path, migrations=custom_plan)

    conn = sqlite3.connect(db_path)
    assert get_schema_version(conn) == base_version
    tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    conn.close()
    assert "temp_should_rollback" not in tables


def test_pre_migration_backup_keeps_only_last_five(tmp_path: Path):
    db_path = tmp_path / "savekit.db"
    _create_v1_db(db_path)
    backups_dir = tmp_path / "backups"

    from savekit_service.migrations import backup_database

    for _ in range(7):
        backup_database(db_path, backups_dir=backups_dir, keep=5)

    assert len(list(backups_dir.glob("db-*.sqlite"))) == 5
