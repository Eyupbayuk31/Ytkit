"""Centralized download error classification, backoff calculation, and domain circuit breaker (F14.2)."""

from __future__ import annotations

import errno
import random
import re
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Literal

from .ytdlp_engine import (
    AuthRequiredError,
    DownloadCancelledError,
    ExtractorOutdatedError,
    extract_domain,
)

ErrorCategory = Literal[
    "network",
    "rate_limited",
    "server",
    "auth",
    "not_found",
    "geo",
    "extractor_outdated",
    "disk_full",
    "cancelled",
    "unknown",
]

DEFAULT_RETRYABLE_CATEGORIES: dict[str, bool] = {
    "network": True,
    "rate_limited": True,
    "server": True,
    "extractor_outdated": True,
    "auth": False,
    "not_found": False,
    "geo": False,
    "disk_full": False,
    "cancelled": False,
    "unknown": False,
}

_RATE_LIMIT_RE = re.compile(
    r"(http error 429|\b429\b|too many requests|rate[- ]?limit|sign in to confirm you['’]re not a bot|confirm you are not a bot|throttled|try again later)",
    re.I,
)
_SERVER_RE = re.compile(
    r"(http error 5\d\d|\b50[0234]\b|internal server error|bad gateway|service unavailable|gateway timeout|server error|upstream error)",
    re.I,
)
_NETWORK_RE = re.compile(
    r"(timed out|timeout|connection reset|connection refused|connection aborted|remote end closed|remotedisconnected|eof occurred|ssl[: ]|name or service not known|temporary failure in name resolution|getaddrinfo failed|unable to download webpage|network is unreachable|broken pipe|incomplete read|chunkedencodingerror|read timed out)",
    re.I,
)
_GEO_RE = re.compile(
    r"(not available in your country|geo[- ]?restricted|geo[- ]?blocked|not made this video available in your country|blocked it in your country|region[- ]?locked|unavailable in your region)",
    re.I,
)
_NOT_FOUND_RE = re.compile(
    r"(http error 404|\b404\b|not found|video unavailable|has been removed|this video is unavailable|this video was deleted|account associated with this video has been terminated|does not exist|no longer available|copyright claim|this tweet was deleted|post unavailable)",
    re.I,
)
_AUTH_RE = re.compile(
    r"(sign in to confirm your age|age[- ]restricted|login required|must be logged in|private video|authentication required|members-only|account required|cookies|http error 401|401 unauthorized|http error 403|403 forbidden)",
    re.I,
)
_EXTRACTOR_RE = re.compile(
    r"(unable to extract|signature extraction failed|nsig|sabr|jsinterp|unsupported url format changed|extractor error)",
    re.I,
)
_DISK_FULL_RE = re.compile(r"(no space left on device|disk full|disk alanı yetersiz|disk dolu|enospc)", re.I)


def classify_error(exc: BaseException, url: str = "") -> tuple[ErrorCategory, str]:
    """Classify an exception into a normalized ErrorCategory and concise message."""
    message = str(exc) or exc.__class__.__name__

    if isinstance(exc, DownloadCancelledError):
        return "cancelled", message

    if isinstance(exc, OSError) and exc.errno == errno.ENOSPC:
        return "disk_full", "Disk dolu: yeterli boş alan yok."
    if _DISK_FULL_RE.search(message):
        return "disk_full", message

    # Rate limit / bot challenge takes precedence over generic "sign in" auth detection
    if _RATE_LIMIT_RE.search(message):
        return "rate_limited", message

    if isinstance(exc, ExtractorOutdatedError):
        return "extractor_outdated", message

    if isinstance(exc, AuthRequiredError):
        return "auth", message

    if isinstance(exc, (ConnectionError, TimeoutError)):
        return "network", message

    if _GEO_RE.search(message):
        return "geo", message

    if _NOT_FOUND_RE.search(message):
        return "not_found", message

    if _SERVER_RE.search(message):
        return "server", message

    if _NETWORK_RE.search(message):
        return "network", message

    domain = extract_domain(url) if url else ""
    if _AUTH_RE.search(message):
        if "youtube" in domain and re.search(r"(403|forbidden)", message, re.I) and not re.search(r"age|private|members", message, re.I):
            return "extractor_outdated", message
        return "auth", message

    if _EXTRACTOR_RE.search(message):
        return "extractor_outdated", message

    return "unknown", message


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
