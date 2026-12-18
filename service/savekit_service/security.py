from __future__ import annotations

import hashlib
import ipaddress
import re
import secrets
import socket
import time
from pathlib import Path
from urllib.parse import urlparse

from fastapi import Header, HTTPException, Request, status

ALLOWED_ORIGIN_RE = re.compile(
    r"^(chrome-extension://[a-z]{32}|moz-extension://[0-9a-f-]+|http://127\.0\.0\.1(?::\d+)?)$"
)

INVALID_FILENAME_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
RESERVED_WINDOWS_NAMES = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def is_allowed_origin(origin: str | None) -> bool:
    if not origin:
        return True
    return bool(ALLOWED_ORIGIN_RE.match(origin))


def validate_public_url(url: str, *, resolve_dns: bool = True) -> str:
    """Validate URL is http/https and does not target localhost or private/internal IP ranges."""
    if not isinstance(url, str) or not url.strip():
        raise ValueError("URL boş olamaz.")

    cleaned = url.strip()
    if len(cleaned) > 4096:
        raise ValueError("URL çok uzun.")

    parsed = urlparse(cleaned)
    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        raise ValueError(f"Desteklenmeyen protokol: {scheme or 'yok'}. Yalnızca http/https kabul edilir.")

    hostname = (parsed.hostname or "").strip().lower()
    if not hostname:
        raise ValueError("URL içinde geçerli alan adı yok.")

    if hostname in ("localhost", "localhost.localdomain") or hostname.endswith(".localhost") or hostname.endswith(".local"):
        raise ValueError("Yerel ağ veya localhost adresleri engellenmiştir (SSRF koruması).")

    def _check_ip(ip_str: str) -> None:
        ip = ipaddress.ip_address(ip_str)
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise ValueError(f"Özel veya yerel IP adresi reddedildi: {ip_str}")

    # Direct IP literal check
    try:
        _check_ip(hostname)
    except ValueError as exc:
        if "reddedildi" in str(exc):
            raise
        # Not an IP literal; optionally resolve DNS to block DNS rebinding to private IPs
        if resolve_dns:
            try:
                infos = socket.getaddrinfo(hostname, parsed.port or (443 if scheme == "https" else 80), proto=socket.IPPROTO_TCP)
                for info in infos:
                    sockaddr = info[4]
                    if sockaddr:
                        _check_ip(str(sockaddr[0]))
            except socket.gaierror:
                # Allow offline unit tests / unresolvable domains to fail cleanly in engine layer
                pass

    return cleaned


def sanitize_filename_part(name: str, fallback: str = "untitled", max_len: int = 120) -> str:
    cleaned = INVALID_FILENAME_CHARS_RE.sub("_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if not cleaned:
        cleaned = fallback
    if cleaned.upper() in RESERVED_WINDOWS_NAMES:
        cleaned = f"_{cleaned}"
    return cleaned[:max_len].rstrip(" .") or fallback


def resolve_safe_output_path(base_dir: Path, relative_parts: list[str]) -> Path:
    """Resolve a path strictly inside base_dir, rejecting path traversal."""
    root = base_dir.expanduser().resolve()
    safe_parts: list[str] = []
    for part in relative_parts:
        if part in ("..", ".", ""):
            raise ValueError("Geçersiz dosya yolu bileşeni.")
        if "/" in part or "\\" in part:
            raise ValueError("Dosya yolu bileşeni ayırıcı içeremez.")
        safe_parts.append(sanitize_filename_part(part))

    candidate = root.joinpath(*safe_parts).resolve()
    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise ValueError("İndirme klasörü dışına yazma girişimi engellendi.") from exc
    return candidate


class PairRateLimitError(Exception):
    """Raised when too many pairing attempts arrive from the same caller in a short window."""


class PairingManager:
    """Short-lived 6-digit pairing codes with brute-force lockout and rate limiting (F30.2)."""

    def __init__(
        self,
        ttl_seconds: int = 180,
        max_attempts: int = 5,
        rate_window_sec: float = 60.0,
        rate_max_calls: int = 10,
    ) -> None:
        self._ttl = ttl_seconds
        self._max_attempts = max(1, max_attempts)
        self._rate_window = rate_window_sec
        self._rate_max = max(1, rate_max_calls)
        self._code: str | None = None
        self._expires_at: float = 0.0
        self._failed_attempts: int = 0
        self._caller_hits: dict[str, list[float]] = {}

    def create_code(self) -> tuple[str, float]:
        self._code = f"{secrets.randbelow(1_000_000):06d}"
        self._expires_at = time.time() + self._ttl
        self._failed_attempts = 0
        return self._code, self._expires_at

    def _check_rate_limit(self, caller_key: str) -> None:
        now = time.time()
        cutoff = now - self._rate_window
        hits = [t for t in self._caller_hits.get(caller_key, []) if t >= cutoff]
        if len(hits) >= self._rate_max:
            self._caller_hits[caller_key] = hits
            raise PairRateLimitError("Çok fazla eşleştirme denemesi. Bir dakika sonra tekrar dene.")
        hits.append(now)
        self._caller_hits[caller_key] = hits

    def verify_and_consume(self, code: str, *, caller_key: str = "default") -> bool:
        self._check_rate_limit(caller_key)
        if not self._code or time.time() > self._expires_at:
            self._code = None
            return False
        matched = secrets.compare_digest(self._code, (code or "").strip())
        if matched:
            self._code = None
            self._failed_attempts = 0
            return True
        self._failed_attempts += 1
        if self._failed_attempts >= self._max_attempts:
            # Invalidate code after N failed attempts to prevent brute-force
            self._code = None
        return False


class PairRequests:
    """One-click pairing: the extension asks, the user approves in the panel, the extension
    collects the token with a secret only it knows. No code to type.

    The request endpoint is reachable without a token (an unpaired extension has none), so a
    request alone grants nothing: only the panel, which already holds the token, can approve it.
    """

    def __init__(self, ttl_seconds: int = 600, max_pending: int = 5) -> None:
        self._ttl = ttl_seconds
        self._max = max_pending
        self._items: dict[str, dict] = {}

    def _prune(self) -> None:
        now = time.time()
        for rid in [r for r, item in self._items.items() if now - item["createdAt"] > self._ttl]:
            del self._items[rid]

    def create(self, origin: str, browser: str | None) -> tuple[str, str]:
        self._prune()
        # One live request per extension: a reloaded extension replaces its old request.
        for rid in [r for r, item in self._items.items() if item["origin"] == origin and item["status"] == "pending"]:
            del self._items[rid]
        pending = sorted((i for i in self._items.values() if i["status"] == "pending"), key=lambda i: i["createdAt"])
        while len(pending) >= self._max:
            del self._items[pending.pop(0)["id"]]
        rid = secrets.token_urlsafe(9)
        secret = secrets.token_urlsafe(24)
        self._items[rid] = {
            "id": rid,
            "secret": secret,
            "origin": origin,
            "browser": (browser or "")[:40] or None,
            "createdAt": time.time(),
            "status": "pending",
        }
        return rid, secret

    def pending(self) -> list[dict]:
        self._prune()
        return [
            {"id": i["id"], "origin": i["origin"], "browser": i["browser"], "createdAt": i["createdAt"]}
            for i in sorted(self._items.values(), key=lambda i: i["createdAt"])
            if i["status"] == "pending"
        ]

    def decide(self, rid: str, approve: bool) -> bool:
        self._prune()
        item = self._items.get(rid)
        if not item or item["status"] != "pending":
            return False
        item["status"] = "approved" if approve else "denied"
        return True

    def poll(self, rid: str, secret: str) -> str:
        """pending | approved | denied | unknown. An approved request is consumed by this call."""
        self._prune()
        item = self._items.get(rid)
        if not item or not secrets.compare_digest(item["secret"], secret or ""):
            return "unknown"
        status_ = item["status"]
        if status_ != "pending":
            del self._items[rid]
        return status_


def hash_api_token(raw_token: str) -> str:
    return hashlib.sha256((raw_token or "").encode("utf-8")).hexdigest()


def require_token(
    request: Request,
    x_savekit_token: str | None = Header(default=None, alias="X-SaveKit-Token"),
) -> str:
    expected: str = request.app.state.config.token
    provided = x_savekit_token or request.query_params.get("token")
    if provided and secrets.compare_digest(provided, expected):
        return provided
    # Scoped tokens cannot access admin/settings endpoints
    if provided and hasattr(request.app.state, "db"):
        scoped = request.app.state.db.find_active_api_token_by_hash(hash_api_token(provided))
        if scoped is not None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Bu API anahtarının bu işlem için yetkisi yok.",
            )
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Geçersiz veya eksik SaveKit erişim belirteci.",
    )


def require_scoped_token(required_scope: str):
    """Dependency allowing either the master token or an active API token carrying `required_scope` (F32.9)."""

    def _dep(
        request: Request,
        x_savekit_token: str | None = Header(default=None, alias="X-SaveKit-Token"),
    ) -> str:
        expected: str = request.app.state.config.token
        provided = x_savekit_token or request.query_params.get("token")
        if not provided:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Geçersiz veya eksik SaveKit erişim belirteci.",
            )
        if secrets.compare_digest(provided, expected):
            return provided
        if hasattr(request.app.state, "db"):
            rec = request.app.state.db.find_active_api_token_by_hash(hash_api_token(provided))
            if rec is not None:
                scopes = rec.get("scopes") or []
                if required_scope in scopes or "admin" in scopes:
                    request.app.state.db.touch_api_token(rec["id"])
                    return provided
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Bu API anahtarı '{required_scope}' kapsamına sahip değil.",
                )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Geçersiz veya eksik SaveKit erişim belirteci.",
        )

    return _dep
