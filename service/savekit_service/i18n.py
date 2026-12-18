"""Structured localized messages and error codes for SaveKit service (tr/en)."""

from __future__ import annotations

from typing import Any

MESSAGES: dict[str, dict[str, str]] = {
    "tr": {
        "disk_full": "Disk dolu: yeterli boş alan yok.",
        "network_error": "Ağ bağlantısı kesildi veya zaman aşımına uğradı.",
        "auth_required": "{domain} için oturum (çerez) gereklidir.",
        "rate_limited": "Hız sınırı (429) aşıldı, {seconds} sn sonra yeniden denenecek.",
        "not_found": "İçerik bulunamadı veya erişime kapalı.",
        "geo_blocked": "Bu içerik bulunduğunuz bölgede kısıtlı.",
        "download_completed": "İndirme tamamlandı: {title}",
        "download_failed": "İndirme başarısız: {title}",
    },
    "en": {
        "disk_full": "Disk full: not enough free space.",
        "network_error": "Network connection dropped or timed out.",
        "auth_required": "Sign-in cookies are required for {domain}.",
        "rate_limited": "Rate limited (429), retrying in {seconds}s.",
        "not_found": "Content not found or private.",
        "geo_blocked": "This content is geo-restricted in your region.",
        "download_completed": "Download completed: {title}",
        "download_failed": "Download failed: {title}",
    },
}


def resolve_service_locale(pref: str | None) -> str:
    cleaned = (pref or "tr").lower().strip()
    return "en" if cleaned.startswith("en") else "tr"


def format_localized_error(code: str, *, lang: str = "tr", **params: Any) -> dict[str, Any]:
    loc = resolve_service_locale(lang)
    tmpl = MESSAGES.get(loc, MESSAGES["tr"]).get(code) or MESSAGES["tr"].get(code, code)
    try:
        msg = tmpl.format(**params)
    except Exception:
        msg = tmpl
    return {"code": code, "params": params, "message": msg}
