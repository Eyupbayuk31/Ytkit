from __future__ import annotations

import logging
import re
from logging.handlers import RotatingFileHandler
from pathlib import Path

SENSITIVE_PATTERNS = [
    re.compile(r"(X-SaveKit-Token['\"]?\s*[:=]\s*['\"]?)([^\s'\",;]+)", re.IGNORECASE),
    re.compile(r"(Authorization['\"]?\s*[:=]\s*['\"]?(?:Bearer\s+)?)([^\s'\",;]+)", re.IGNORECASE),
    re.compile(r"([?&]token=)([^&\s'\"\\]+)", re.IGNORECASE),
    re.compile(r"(\btoken=)([^&\s'\"\\]+)", re.IGNORECASE),
    re.compile(r"(\bsecret['\"]?\s*[:=]\s*['\"]?)([^\s'\",;}]+)", re.IGNORECASE),
    re.compile(r"(sessionid|csrftoken|auth_token|SAPISID|SID|__Secure-[^=]+)=([^;\s'\"]+)", re.IGNORECASE),
]


def redact_sensitive_text(text: str) -> str:
    """Scrub auth tokens, secrets, and cookie values from arbitrary log or traceback text (F30.3)."""
    if not text:
        return text
    redacted = text
    for pattern in SENSITIVE_PATTERNS:
        redacted = pattern.sub(r"\1[REDACTED]", redacted)
    return redacted


class RedactingFilter(logging.Filter):
    """Ensures auth tokens and cookie values are never written to logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        redacted = redact_sensitive_text(msg)
        if redacted != msg:
            record.msg = redacted
            record.args = ()
        return True


class RedactingFormatter(logging.Formatter):
    """Formatter that also redacts exc_info / tracebacks and formatted output (F30.3)."""

    def format(self, record: logging.LogRecord) -> str:
        return redact_sensitive_text(super().format(record))


def attach_redaction_to_uvicorn_loggers() -> None:
    """Attach RedactingFilter to uvicorn access/error loggers so ?token= query params never leak."""
    flt = RedactingFilter()
    for name in ("uvicorn", "uvicorn.access", "uvicorn.error"):
        uv_logger = logging.getLogger(name)
        if not any(isinstance(f, RedactingFilter) for f in uv_logger.filters):
            uv_logger.addFilter(flt)
        for handler in uv_logger.handlers:
            if not any(isinstance(f, RedactingFilter) for f in handler.filters):
                handler.addFilter(flt)


def setup_logging(logs_dir: Path) -> Path:
    logs_dir.mkdir(parents=True, exist_ok=True)
    log_file = logs_dir / "savekit.log"

    logger = logging.getLogger("savekit")
    logger.setLevel(logging.INFO)
    logger.propagate = False

    if not logger.handlers:
        file_handler = RotatingFileHandler(
            log_file,
            maxBytes=5 * 1024 * 1024,
            backupCount=3,
            encoding="utf-8",
        )
        formatter = RedactingFormatter(
            "%(asctime)s | %(levelname)-7s | %(name)s | %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
        )
        file_handler.setFormatter(formatter)
        file_handler.addFilter(RedactingFilter())
        logger.addHandler(file_handler)

        stream_handler = logging.StreamHandler()
        stream_handler.setFormatter(formatter)
        stream_handler.addFilter(RedactingFilter())
        logger.addHandler(stream_handler)

    attach_redaction_to_uvicorn_loggers()
    return log_file
