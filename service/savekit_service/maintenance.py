"""Full backup/restore (token-free & cookie-free) and database/filesystem maintenance (F23)."""

from __future__ import annotations

import io
import json
import logging
import time
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from .config import ServiceConfig, UserSettings, merge_settings_patch
from .db import Database

logger = logging.getLogger("savekit.maintenance")

BACKUP_SCHEMA_VERSION = 1
SECRET_KEYS = {"token", "cookies", "secret", "tokenHash", "apiTokens"}


def build_backup_zip(db: Database, *, include_jobs: bool = True) -> bytes:
    """Create a ZIP archive containing settings, subscriptions, permissions, and optionally jobs/library (NO tokens/cookies)."""
    settings = {k: v for k, v in db.get_settings().model_dump().items() if k not in SECRET_KEYS}
    manifest = {
        "schemaVersion": BACKUP_SCHEMA_VERSION,
        "exportedAt": datetime.now(timezone.utc).isoformat(),
        "includeJobs": include_jobs,
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        zf.writestr("settings.json", json.dumps(settings, ensure_ascii=False, indent=2))
        zf.writestr("subscriptions.json", json.dumps(db.list_subscriptions(), ensure_ascii=False, indent=2))
        zf.writestr("permissions.json", json.dumps(db.list_permissions(), ensure_ascii=False, indent=2))
        if include_jobs:
            zf.writestr("jobs.json", json.dumps(db.list_jobs(limit=500), ensure_ascii=False, indent=2))
            zf.writestr(
                "library_items.json",
                json.dumps(db.list_library_items(limit=2000, include_missing=True), ensure_ascii=False, indent=2),
            )
    return buf.getvalue()


def restore_backup_zip(
    db: Database,
    raw_bytes: bytes,
    *,
    mode: str = "merge",
    dry_run: bool = True,
) -> dict[str, Any]:
    """Validate and optionally apply a SaveKit backup ZIP."""
    if mode not in ("merge", "overwrite"):
        raise ValueError("Geri yükleme modu 'merge' veya 'overwrite' olmalıdır.")
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw_bytes), "r")
    except zipfile.BadZipFile as exc:
        raise ValueError("Geçersiz yedek ZIP dosyası.") from exc

    with zf:
        names = set(zf.namelist())
        if "settings.json" not in names:
            raise ValueError("Yedek dosyasında settings.json bulunamadı.")

        raw_settings = json.loads(zf.read("settings.json").decode("utf-8"))
        clean_settings = {k: v for k, v in raw_settings.items() if k not in SECRET_KEYS}
        clean_settings["hooks"] = db.get_settings().hooks.model_dump()
        merged_settings = (
            merge_settings_patch(db.get_settings(), clean_settings) if mode == "merge" else clean_settings
        )
        validated_settings = UserSettings.model_validate(merged_settings)

        subs_data = json.loads(zf.read("subscriptions.json").decode("utf-8")) if "subscriptions.json" in names else []
        perms_data = json.loads(zf.read("permissions.json").decode("utf-8")) if "permissions.json" in names else []

    existing_sub_urls = {s["url"] for s in db.list_subscriptions()}
    new_subs = [s for s in subs_data if isinstance(s, dict) and s.get("url") and s["url"] not in existing_sub_urls]

    summary = {
        "dryRun": dry_run,
        "mode": mode,
        "settingsValid": True,
        "subscriptionsTotal": len(subs_data),
        "subscriptionsToAdd": len(new_subs),
        "permissionsTotal": len(perms_data),
    }
    if dry_run:
        return summary

    db.save_settings(validated_settings)
    for perm in perms_data:
        if isinstance(perm, dict) and perm.get("domain") and perm.get("policy") in ("always", "deny"):
            db.set_permission(str(perm["domain"]), str(perm["policy"]))
    for s in new_subs:
        try:
            db.create_subscription(
                sub_id=str(s.get("id") or f"sub_{int(time.time())}"),
                url=str(s["url"]),
                platform=str(s.get("platform") or "generic"),
                title=s.get("title"),
                interval_min=int(s.get("intervalMin") or 360),
                filters=s.get("filters") if isinstance(s.get("filters"), dict) else {},
                preset=s.get("preset"),
                enabled=bool(s.get("enabled", True)),
            )
        except Exception:
            pass
    return summary


def run_maintenance(db: Database, config: ServiceConfig, download_root: Path) -> dict[str, Any]:
    """Run routine cleanup: history retention, orphan .part/.ytdl >7d, speed samples >7d, VACUUM + optimize (F23.2)."""
    settings = db.get_settings()
    now = datetime.now(timezone.utc)
    cutoff_7d_epoch = time.time() - (7 * 86400)
    cutoff_7d_iso = (now - timedelta(days=7)).isoformat()

    pruned_jobs = 0
    if settings.historyRetentionDays and settings.historyRetentionDays > 0:
        ret_cutoff = (now - timedelta(days=int(settings.historyRetentionDays))).isoformat()
        for old_job in db.list_completed_jobs_older_than(ret_cutoff):
            if db.delete_job(old_job["id"]):
                pruned_jobs += 1

    # Prune orphan .part / .ytdl files older than 7 days in download_root and tmp/
    orphan_files_removed = 0
    for scan_dir in (download_root.expanduser(), config.temp_dir):
        if not scan_dir.exists():
            continue
        for p in scan_dir.rglob("*"):
            if not p.is_file():
                continue
            if p.suffix.lower() not in (".part", ".ytdl", ".tmp"):
                continue
            try:
                if p.stat().st_mtime < cutoff_7d_epoch:
                    p.unlink(missing_ok=True)
                    orphan_files_removed += 1
            except OSError:
                pass

    pruned_samples = db.prune_speed_samples(cutoff_7d_iso)

    vacuum_ok = False
    try:
        with db._lock, db._connect() as conn:
            conn.execute("PRAGMA optimize;")
            conn.execute("VACUUM;")
        vacuum_ok = True
    except Exception as exc:
        logger.warning("SQLite VACUUM skipped: %s", exc)

    return {
        "ranAt": now.isoformat(),
        "prunedJobs": pruned_jobs,
        "orphanFilesRemoved": orphan_files_removed,
        "prunedSpeedSamples": pruned_samples,
        "vacuumOk": vacuum_ok,
    }
