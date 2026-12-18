"""Centralized download error classification, backoff calculation, and domain circuit breaker (F14.2)."""

from __future__ import annotations

import random
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable

from savekit_worker.errors import (
    classify_error as classify_error,
    ErrorCategory as ErrorCategory,
    DEFAULT_RETRYABLE_CATEGORIES as DEFAULT_RETRYABLE_CATEGORIES,
)


def compute_backoff_seconds(
    attempt: int,
    *,
    base_sec: float = 5.0,
    max_sec: float = 300.0,
    rng: Callable[[], float] | None = None,
) -> float:
    """Exponential backoff with bounded jitter in [0.75x, 1.25x], capped at max_sec."""
    exp = max(0, attempt - 1)
    raw = min(max_sec, max(0.1, base_sec) * (2**exp))
    sample = rng() if rng is not None else random.random()
    sample = max(0.0, min(1.0, float(sample)))
    jittered = raw * (0.75 + 0.5 * sample)
    return round(min(max_sec, jittered), 3)


@dataclass
class CooldownState:
    domain: str
    consecutive_hits: int = 0
    cooldown_until: float = 0.0  # epoch seconds


class DomainCircuitBreaker:
    """Trips a temporary per-domain cooldown after N consecutive rate_limited errors."""

    def __init__(
        self,
        *,
        threshold: int = 3,
        cooldown_sec: float = 180.0,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._threshold = max(1, threshold)
        self._cooldown_sec = max(1.0, cooldown_sec)
        self._clock = clock
        self._lock = threading.Lock()
        self._domains: dict[str, CooldownState] = {}

    def configure(self, *, threshold: int | None = None, cooldown_sec: float | None = None) -> None:
        with self._lock:
            if threshold is not None:
                self._threshold = max(1, threshold)
            if cooldown_sec is not None:
                self._cooldown_sec = max(1.0, cooldown_sec)

    def record_success(self, domain: str) -> bool:
        """Reset consecutive counter; returns True if domain was in cooldown."""
        key = (domain or "").lower().strip()
        if not key:
            return False
        with self._lock:
            state = self._domains.pop(key, None)
            return bool(state and state.cooldown_until > self._clock())

    def record_rate_limit(self, domain: str) -> dict[str, Any] | None:
        """Increment counter; if threshold reached, trip cooldown and return event payload."""
        key = (domain or "").lower().strip()
        if not key:
            return None
        now = self._clock()
        with self._lock:
            state = self._domains.get(key)
            if state is None:
                state = CooldownState(domain=key)
                self._domains[key] = state
            state.consecutive_hits += 1
            if state.consecutive_hits >= self._threshold:
                state.cooldown_until = now + self._cooldown_sec
                return {
                    "domain": key,
                    "consecutiveCount": state.consecutive_hits,
                    "until": state.cooldown_until,
                    "remainingSec": round(self._cooldown_sec, 1),
                    "active": True,
                }
            return None

    def remaining_seconds(self, domain: str) -> float:
        key = (domain or "").lower().strip()
        if not key:
            return 0.0
        now = self._clock()
        with self._lock:
            state = self._domains.get(key)
            if not state or state.cooldown_until <= now:
                return 0.0
            return state.cooldown_until - now

    def active_cooldowns(self) -> list[dict[str, Any]]:
        now = self._clock()
        out: list[dict[str, Any]] = []
        with self._lock:
            expired: list[str] = []
            for key, state in self._domains.items():
                rem = state.cooldown_until - now
                if rem > 0:
                    out.append(
                        {
                            "domain": key,
                            "consecutiveCount": state.consecutive_hits,
                            "until": state.cooldown_until,
                            "remainingSec": round(rem, 1),
                            "active": True,
                        }
                    )
                elif state.cooldown_until > 0:
                    expired.append(key)
            for key in expired:
                self._domains.pop(key, None)
        return out

    def clear(self, domain: str | None = None) -> None:
        with self._lock:
            if domain is None:
                self._domains.clear()
            else:
                self._domains.pop(domain.lower().strip(), None)
