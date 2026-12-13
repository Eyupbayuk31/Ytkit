from __future__ import annotations

import contextlib
import logging
import os
import secrets
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from .models import CookieItem

logger = logging.getLogger("savekit.cookies")


def _normalize_domain(domain: str) -> str:
    d = (domain or "").strip().lower().lstrip(".")
    if d.startswith("www."):
        d = d[4:]
    return d


def _cookie_matches_domain(cookie_domain: str, target_domain: str) -> bool:
    cd = _normalize_domain(cookie_domain)
    td = _normalize_domain(target_domain)
    if not cd or not td:
        return False
    return cd == td or cd.endswith(f".{td}") or td.endswith(f".{cd}")


@dataclass
class _StoredCookies:
    domain: str
    cookies: list[CookieItem]
    expires_at: float


class EphemeralCookieVault:
    """In-memory short-lived cookie store that materializes a temporary Netscape file
    only for the duration of a single info/download operation and wipes it in `finally`.
    Never logs cookie values and never persists to SQLite.
    """

    def __init__(self, temp_dir: Path, ttl_seconds: int = 300) -> None:
        self.temp_dir = temp_dir
        self.temp_dir.mkdir(parents=True, exist_ok=True)
        self.ttl_seconds = ttl_seconds
        self._lock = threading.RLock()
        self._store: dict[str, _StoredCookies] = {}

    def _purge_expired(self) -> None:
        now = time.time()
        expired = [k for k, v in self._store.items() if v.expires_at <= now]
        for k in expired:
            self._store.pop(k, None)

    def store(self, domain: str, cookies: list[CookieItem]) -> tuple[str, str]:
        target_domain = _normalize_domain(domain)
        if not target_domain:
            raise ValueError("Geçersiz alan adı.")

        # Strict domain scoping: only retain cookies belonging to the requested domain
        scoped = [c for c in cookies if _cookie_matches_domain(c.domain, target_domain)]
        ref = f"ck_{secrets.token_urlsafe(18)}"
        expires_ts = time.time() + self.ttl_seconds
        expires_iso = datetime.fromtimestamp(expires_ts, tz=timezone.utc).isoformat()

        with self._lock:
            self._purge_expired()
            self._store[ref] = _StoredCookies(
                domain=target_domain,
                cookies=scoped,
                expires_at=expires_ts,
            )

        logger.info("Stored ephemeral cookie reference for domain=%s count=%d", target_domain, len(scoped))
        return ref, expires_iso

    def revoke(self, ref: str) -> None:
        with self._lock:
            self._store.pop(ref, None)

    def clear_all(self) -> None:
        with self._lock:
            self._store.clear()

    @staticmethod
    def _format_netscape(cookies: list[CookieItem]) -> str:
        lines = ["# Netscape HTTP Cookie File", "# Ephemeral SaveKit session file"]
        for c in cookies:
            dom = c.domain if c.domain.startswith(".") else f".{_normalize_domain(c.domain)}"
            include_sub = "TRUE" if dom.startswith(".") else "FALSE"
            path = c.path or "/"
            secure = "TRUE" if c.secure else "FALSE"
            exp = str(int(c.expirationDate)) if c.expirationDate else "0"
            name = c.name.replace("\t", "").replace("\n", "").replace("\r", "")
            val = c.value.replace("\t", "").replace("\n", "").replace("\r", "")
            lines.append(f"{dom}\t{include_sub}\t{path}\t{secure}\t{exp}\t{name}\t{val}")
        return "\n".join(lines) + "\n"

    @staticmethod
    def _secure_delete(path: Path) -> None:
        try:
            if path.exists():
                size = path.stat().st_size
                with path.open("r+b") as fh:
                    fh.write(b"\x00" * max(size, 64))
                    fh.flush()
                    os.fsync(fh.fileno())
                path.unlink(missing_ok=True)
        except Exception as exc:
            logger.warning("Failed to securely delete temp cookie file: %s", exc)
            try:
                path.unlink(missing_ok=True)
            except Exception:
                pass

    @contextlib.contextmanager
    def checkout_file(self, ref: str | None, *, consume: bool = False) -> Iterator[Path | None]:
        if not ref:
            yield None
            return

        with self._lock:
            self._purge_expired()
            entry = self._store.pop(ref, None) if consume else self._store.get(ref)

        if entry is None:
            raise KeyError("Çerez referansı bulunamadı veya süresi doldu.")

        tmp_path = self.temp_dir / f"cookies_{secrets.token_hex(12)}.txt"
        try:
            content = self._format_netscape(entry.cookies)
            tmp_path.write_text(content, encoding="utf-8")
            yield tmp_path
        finally:
            self._secure_delete(tmp_path)
