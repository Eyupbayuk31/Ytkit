"""Centralized download error classification, backoff calculation, and domain circuit breaker (F14.2)."""

from __future__ import annotations

import errno
import re
from typing import Literal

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
