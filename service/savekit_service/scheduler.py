"""Queue scheduler for scheduled jobs, quiet hours, active hours, and bandwidth schedules (F14.4)."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, time as dt_time, timezone
from typing import Any, Callable

from .config import UserSettings

logger = logging.getLogger("savekit.scheduler")


def parse_hhmm(value: str) -> dt_time:
    parts = (value or "00:00").strip().split(":")
    if len(parts) != 2:
        raise ValueError(f"Geçersiz saat biçimi: {value}")
    hour, minute = int(parts[0]), int(parts[1])
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError(f"Saat aralığı dışı: {value}")
    return dt_time(hour=hour, minute=minute)


def is_time_in_window(current: dt_time, start_str: str, end_str: str) -> bool:
    """Check if `current` falls in [start, end), supporting overnight windows like 23:00-07:00."""
    start = parse_hhmm(start_str)
    end = parse_hhmm(end_str)
    if start == end:
        return True
    if start < end:
        return start <= current < end
    # Overnight wrap (e.g. 23:00 -> 07:00)
    return current >= start or current < end


def parse_iso_datetime(value: str) -> datetime:
    cleaned = value.strip()
    if cleaned.endswith("Z"):
        cleaned = cleaned[:-1] + "+00:00"
    dt = datetime.fromisoformat(cleaned)
    if dt.tzinfo is None:
        dt = dt.astimezone()
    return dt


@dataclass(frozen=True)
class SchedulePolicy:
    paused: bool
    effective_limit_bps: int | None
    reason: str | None = None


def evaluate_schedule_policy(settings: UserSettings, now: datetime | None = None) -> SchedulePolicy:
    """Evaluate activeHours, quietHours, and bandwidthSchedule against `now` (local time if naive)."""
    dt = now or datetime.now().astimezone()
    local_dt = dt.astimezone() if dt.tzinfo is not None else dt
    cur_time = local_dt.time().replace(second=0, microsecond=0)
    weekday = local_dt.weekday()  # 0=Mon .. 6=Sun

    paused = False
    reason: str | None = None
    limits: list[int] = []
    if settings.rateLimitBps and settings.rateLimitBps > 0:
        limits.append(settings.rateLimitBps)

    # 1. Active hours: only download inside this window when enabled
    if settings.activeHours.enabled:
        if not is_time_in_window(cur_time, settings.activeHours.start, settings.activeHours.end):
            paused = True
            reason = f"Etkin indirme saatleri dışında ({settings.activeHours.start}–{settings.activeHours.end})"

    # 2. Quiet hours: either pause or cap bandwidth
    if settings.quietHours.enabled and is_time_in_window(cur_time, settings.quietHours.start, settings.quietHours.end):
        if settings.quietHours.mode == "pause":
            paused = True
            reason = f"Sessiz saatler etkin ({settings.quietHours.start}–{settings.quietHours.end})"
        elif settings.quietHours.mode == "limit" and settings.quietHours.limitBps:
            limits.append(settings.quietHours.limitBps)
            reason = f"Sessiz saat hız sınırı ({settings.quietHours.start}–{settings.quietHours.end})"

    # 3. Bandwidth schedule rules
    for rule in settings.bandwidthSchedule:
        if not rule.enabled:
            continue
        if rule.days and weekday not in rule.days:
            continue
        if is_time_in_window(cur_time, rule.start, rule.end) and rule.limitBps > 0:
            limits.append(rule.limitBps)

    effective_limit = min(limits) if limits else None
    return SchedulePolicy(paused=paused, effective_limit_bps=effective_limit, reason=reason)


class QueueScheduler:
    """Periodic tick driver for scheduled jobs, retries, and quiet/bandwidth policies.

    Inject `now_fn` in unit tests for deterministic time control.
    """

    def __init__(
        self,
        *,
        get_settings: Callable[[], UserSettings],
        jobs: Any,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._get_settings = get_settings
        self._jobs = jobs
        self._now_fn = now_fn or (lambda: datetime.now(timezone.utc))
        self._last_policy: SchedulePolicy | None = None

    def current_policy(self) -> SchedulePolicy:
        return evaluate_schedule_policy(self._get_settings(), self._now_fn())

    def tick(self) -> dict[str, Any]:
        now = self._now_fn()
        released_scheduled = self._jobs.release_due_scheduled_jobs(now)
        released_retries = self._jobs.release_due_retry_jobs(now)

        policy = evaluate_schedule_policy(self._get_settings(), now)
        policy_changed = policy != self._last_policy
        if policy_changed:
            self._last_policy = policy
            self._jobs.apply_schedule_policy(policy)

        return {
            "releasedScheduled": released_scheduled,
            "releasedRetries": released_retries,
            "policy": {
                "paused": policy.paused,
                "effectiveLimitBps": policy.effective_limit_bps,
                "reason": policy.reason,
            },
            "policyChanged": policy_changed,
        }
