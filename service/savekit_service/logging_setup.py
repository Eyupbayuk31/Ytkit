from __future__ import annotations

import logging
import re
from logging.handlers import RotatingFileHandler
from pathlib import Path

SENSITIVE_PATTERNS = [
    re.compile(r"(X-SaveKit-Token['\"]?\s*[:=]\s*['\"]?)([^\s'\",;]+)", re.IGNORECASE),
    re.compile(r"(token=)([^&\s'\"]+)", re.IGNORECASE),
    re.compile(r"(sessionid|csrftoken|auth_token|SAPISID|SID|__Secure-[^=]+)=([^;\s]+)", re.IGNORECASE),
]


class RedactingFilter(logging.Filter):
    """Ensures auth tokens and cookie values are never written to logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        redacted = msg
        for pattern in SENSITIVE_PATTERNS:
            redacted = pattern.sub(r"\1[REDACTED]", redacted)
        if redacted != msg:
            record.msg = redacted
            record.args = ()
        return True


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
        formatter = logging.Formatter(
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

    return log_file
