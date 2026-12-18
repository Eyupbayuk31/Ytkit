from __future__ import annotations

import json
import os
import secrets
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationError

CURRENT_SETTINGS_VERSION = 3

# The first YouTube quick-download preset capped downloads at 1080p H.264. Stored copies of exactly
# that default are upgraded to "best"; a preset the user changed is left alone.
_OLD_YOUTUBE_PRESET = {
    "mode": "video",
    "quality": "1080p",
    "container": "mp4",
    "codecPreference": "compatible",
    "embedMetadata": True,
    "embedThumbnail": True,
}


def default_data_dir() -> Path:
    env_dir = os.environ.get("SAVEKIT_DATA_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    local_app_data = os.environ.get("LOCALAPPDATA")
    if local_app_data:
        return Path(local_app_data) / "SaveKit"
    return Path.home() / ".savekit"


def default_download_dir() -> Path:
    env_dir = os.environ.get("SAVEKIT_DOWNLOAD_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    return Path.home() / "Downloads" / "SaveKit"


DEFAULT_PRESETS: dict[str, dict[str, Any]] = {
    "youtube": {
        "mode": "video",
        "quality": "best",
        "container": "mp4",
        "codecPreference": "compatible",
        "embedMetadata": True,
        "embedThumbnail": True,
    },
    "soundcloud": {
        "mode": "audio",
        "audioFormat": "mp3",
        "audioBitrate": 320,
        "embedMetadata": True,
        "embedThumbnail": True,
    },
    "instagram": {
        "mode": "best",
        "imageFormat": "original",
        "carouselMode": "all",
    },
    "tiktok": {
        "mode": "video",
        "quality": "best",
        "container": "mp4",
        "preferNoWatermark": True,
    },
    "x": {
        "mode": "best",
        "container": "mp4",
        "imageFormat": "original",
    },
}


DEFAULT_RETRY_CATEGORIES: dict[str, bool] = {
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

DEFAULT_PER_DOMAIN_CONCURRENCY: dict[str, int] = {
    "default": 2,
    "instagram.com": 1,
    "tiktok.com": 1,
}


class RetrySettings(BaseModel):
    maxAttempts: int = Field(default=3, ge=0, le=10)
    backoffBaseSec: float = Field(default=5.0, ge=0.1, le=300.0)
    backoffMaxSec: float = Field(default=300.0, ge=1.0, le=3600.0)
    rateLimitThreshold: int = Field(default=3, ge=1, le=20)
    rateLimitCooldownSec: int = Field(default=180, ge=10, le=3600)
    categories: dict[str, bool] = Field(default_factory=lambda: dict(DEFAULT_RETRY_CATEGORIES))


class QuietHoursSettings(BaseModel):
    enabled: bool = False
    start: str = Field(default="01:00", pattern=r"^\d{2}:\d{2}$")
    end: str = Field(default="07:00", pattern=r"^\d{2}:\d{2}$")
    mode: Literal["pause", "limit"] = "pause"
    limitBps: int | None = Field(default=None, ge=0)


class ActiveHoursSettings(BaseModel):
    enabled: bool = False
    start: str = Field(default="00:00", pattern=r"^\d{2}:\d{2}$")
    end: str = Field(default="23:59", pattern=r"^\d{2}:\d{2}$")


class BandwidthRule(BaseModel):
    id: str | None = None
    name: str | None = None
    enabled: bool = True
    days: list[int] = Field(default_factory=list)  # 0=Pzt .. 6=Paz; boş = her gün
    start: str = Field(default="09:00", pattern=r"^\d{2}:\d{2}$")
    end: str = Field(default="18:00", pattern=r"^\d{2}:\d{2}$")
    limitBps: int = Field(default=2 * 1024 * 1024, ge=1024)


class RuleCondition(BaseModel):
    platform: str | None = None
    mediaType: str | None = None
    uploader: str | None = None
    durationGt: float | None = Field(default=None, ge=0.0)
    durationLt: float | None = Field(default=None, ge=0.0)
    titleMatches: str | None = Field(default=None, max_length=200)
    source: str | None = None


class RuleAction(BaseModel):
    folder: str | None = None
    template: str | None = None
    preset: str | None = None
    postProcess: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)


class DownloadRule(BaseModel):
    id: str | None = None
    name: str = ""
    enabled: bool = True
    condition: RuleCondition = Field(default_factory=RuleCondition)
    action: RuleAction = Field(default_factory=RuleAction)


class HooksSettings(BaseModel):
    onCompleteWebhookUrl: str | None = None
    onFailedWebhookUrl: str | None = None
    onCompleteProgram: str | None = None
    onCompleteArgs: list[str] = Field(default_factory=list)


class UserSettings(BaseModel):
    settingsVersion: int = Field(default=CURRENT_SETTINGS_VERSION, ge=1)
    downloadDir: str = Field(default_factory=lambda: str(default_download_dir()))
    filenameTemplate: str = "{platform}/{uploader}/{date}_{title}.{ext}"
    onConflict: Literal["rename", "skip", "overwrite"] = "rename"
    stripEmoji: bool = False
    rules: list[DownloadRule] = Field(default_factory=list)
    maxConcurrent: int = Field(default=3, ge=1, le=8)
    rateLimitBps: int | None = Field(default=None, ge=0)
    autoStart: bool = True
    clipboardWatch: bool = False
    clipboardAction: Literal["notify", "queue", "panel"] = "notify"
    hoverButtonEnabled: bool = True
    # Desktop toasts: "all" (also failures) | "completed" | "off"
    notifications: str = Field(default="completed", pattern="^(all|completed|off)$")
    hoverButtonDisabledDomains: list[str] = Field(default_factory=list)
    useArchive: bool = True
    playlistAsChildJobs: bool = True
    appUpdates: Literal["notify", "auto", "off"] = "notify"
    engineUpdates: Literal["auto", "notify", "off"] = "auto"
    engineChannel: Literal["stable", "nightly"] = "stable"
    skipAutoUpdateOnMetered: bool = True
    storageQuotaGb: float | None = Field(default=None, ge=0.0)
    autoCleanupDays: int | None = Field(default=None, ge=1, le=3650)
    historyRetentionDays: int | None = Field(default=None, ge=1, le=3650)
    hooks: HooksSettings = Field(default_factory=HooksSettings)
    hwaccel: Literal["auto", "off"] = "off"
    fragmentConcurrency: int = Field(default=4, ge=1, le=16)
    externalDownloader: Literal["none", "aria2c"] = "none"
    language: Literal["auto", "tr", "en"] = "auto"
    customRecipes: list[dict[str, Any]] = Field(default_factory=list)
    experimentalTranscription: bool = False
    # Panel/extension show advanced menus and settings only when this is on.
    # Turning it off hides them again; it never resets any value.
    developerMode: bool = False
    profileRateLimitDelaySec: float = Field(default=1.5, ge=0.0, le=30.0)
    resumeInterruptedOnStart: bool = True
    retry: RetrySettings = Field(default_factory=RetrySettings)
    quietHours: QuietHoursSettings = Field(default_factory=QuietHoursSettings)
    activeHours: ActiveHoursSettings = Field(default_factory=ActiveHoursSettings)
    bandwidthSchedule: list[BandwidthRule] = Field(default_factory=list)
    perDomainConcurrency: dict[str, int] = Field(
        default_factory=lambda: dict(DEFAULT_PER_DOMAIN_CONCURRENCY)
    )
    presets: dict[str, dict[str, Any]] = Field(
        default_factory=lambda: json.loads(json.dumps(DEFAULT_PRESETS))
    )
    sponsorblock: dict[str, str] = Field(
        default_factory=lambda: {
            "sponsor": "auto",
            "selfpromo": "button",
            "interaction": "button",
            "intro": "off",
            "outro": "off",
            "preview": "off",
            "filler": "off",
            "music_offtopic": "off",
        }
    )


def upgrade_settings_dict(raw: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Upgrade stored settings dictionaries from older schema versions to CURRENT_SETTINGS_VERSION."""
    data = json.loads(json.dumps(raw))
    changed = False

    version = int(data.get("settingsVersion") or 1)
    if version < 2:
        presets = data.get("presets")
        if isinstance(presets, dict) and presets.get("youtube") == _OLD_YOUTUBE_PRESET:
            presets["youtube"] = {**presets["youtube"], "quality": "best"}
            changed = True
        if "clipboardAction" not in data:
            data["clipboardAction"] = "notify"
            changed = True
        data["settingsVersion"] = 2
        changed = True
    else:
        # Still upgrade exact legacy YouTube default if it somehow survived
        presets = data.get("presets")
        if isinstance(presets, dict) and presets.get("youtube") == _OLD_YOUTUBE_PRESET:
            presets["youtube"] = {**presets["youtube"], "quality": "best"}
            changed = True

    if data.get("settingsVersion") != CURRENT_SETTINGS_VERSION:
        data["settingsVersion"] = CURRENT_SETTINGS_VERSION
        changed = True

    return data, changed


# Settings the simple interface shows, or that hold the user's own content (rules, recipes,
# per-site choices). "Reset advanced settings" never touches these.
SIMPLE_SETTINGS_KEYS: frozenset[str] = frozenset(
    {
        "settingsVersion",
        "downloadDir",
        "presets",
        "sponsorblock",
        "notifications",
        "autoStart",
        "language",
        "developerMode",
        "rules",
        "customRecipes",
        "hoverButtonDisabledDomains",
    }
)


def advanced_settings_changed(current: UserSettings) -> list[str]:
    """Names of advanced (hidden in simple mode) settings that differ from their defaults."""
    defaults = UserSettings().model_dump()
    values = current.model_dump()
    return sorted(k for k, v in defaults.items() if k not in SIMPLE_SETTINGS_KEYS and values.get(k) != v)


def reset_advanced_settings(current: UserSettings) -> UserSettings:
    """Return ``current`` with every advanced setting set back to its default (no merging)."""
    defaults = UserSettings().model_dump()
    values = current.model_dump()
    for key in advanced_settings_changed(current):
        values[key] = defaults[key]
    return UserSettings.model_validate(values)


def merge_settings_patch(current: UserSettings, patch: dict[str, Any]) -> dict[str, Any]:
    """Merge a partial settings payload onto current settings without clobbering unrelated keys."""
    merged = current.model_dump()
    for key, value in patch.items():
        if key == "presets" and isinstance(value, dict) and isinstance(merged.get("presets"), dict):
            next_presets = {**merged["presets"]}
            for plat, pval in value.items():
                if isinstance(pval, dict) and isinstance(next_presets.get(plat), dict):
                    next_presets[plat] = {**next_presets[plat], **pval}
                else:
                    next_presets[plat] = pval
            merged["presets"] = next_presets
        elif key == "sponsorblock" and isinstance(value, dict) and isinstance(merged.get("sponsorblock"), dict):
            merged["sponsorblock"] = {**merged["sponsorblock"], **value}
        elif key == "retry" and isinstance(value, dict) and isinstance(merged.get("retry"), dict):
            next_retry = {**merged["retry"], **value}
            if isinstance(value.get("categories"), dict) and isinstance(merged["retry"].get("categories"), dict):
                next_retry["categories"] = {**merged["retry"]["categories"], **value["categories"]}
            merged["retry"] = next_retry
        elif key in ("quietHours", "activeHours") and isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = {**merged[key], **value}
        elif key == "perDomainConcurrency" and isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = {**merged[key], **value}
        else:
            merged[key] = value
    return merged


_FIELD_LABELS_TR: dict[str, str] = {
    "settingsVersion": "Ayar sürümü",
    "downloadDir": "İndirme klasörü",
    "filenameTemplate": "Dosya adı şablonu",
    "maxConcurrent": "Eş zamanlı indirme sayısı",
    "rateLimitBps": "Hız sınırı",
    "autoStart": "Otomatik başlatma",
    "clipboardWatch": "Pano izleme",
    "clipboardAction": "Pano eylemi",
    "hoverButtonEnabled": "Video üzeri indir düğmesi",
    "notifications": "Masaüstü bildirimleri",
    "hoverButtonDisabledDomains": "Devre dışı alan adları",
    "useArchive": "İndirme arşivi",
    "profileRateLimitDelaySec": "Profil bekleme süresi",
    "presets": "Platform hazır ayarları",
    "sponsorblock": "SponsorBlock ayarları",
}


def format_settings_validation_errors(exc: ValidationError) -> tuple[str, dict[str, str]]:
    """Convert Pydantic ValidationError into field-keyed Turkish messages."""
    fields: dict[str, str] = {}
    parts: list[str] = []
    for err in exc.errors():
        loc = ".".join(str(p) for p in err.get("loc", ())) or "settings"
        root_field = str(err["loc"][0]) if err.get("loc") else loc
        label = _FIELD_LABELS_TR.get(root_field, loc)
        err_type = err.get("type", "")
        ctx = err.get("ctx") or {}
        if err_type == "greater_than_equal":
            msg = f"{label} en az {ctx.get('ge')} olmalıdır."
        elif err_type == "less_than_equal":
            msg = f"{label} en fazla {ctx.get('le')} olmalıdır."
        elif err_type in ("literal_error", "string_pattern_mismatch"):
            expected = ctx.get("expected") or ctx.get("pattern")
            msg = f"{label} için geçersiz değer{f' ({expected})' if expected else ''}."
        elif err_type in ("int_parsing", "int_type"):
            msg = f"{label} geçerli bir tam sayı olmalıdır."
        elif err_type in ("float_parsing", "float_type"):
            msg = f"{label} geçerli bir sayı olmalıdır."
        elif err_type in ("bool_parsing", "bool_type"):
            msg = f"{label} yalnızca açık veya kapalı (bool) olabilir."
        elif err_type in ("string_type",):
            msg = f"{label} metin olmalıdır."
        elif err_type in ("list_type",):
            msg = f"{label} liste olmalıdır."
        elif err_type in ("dict_type",):
            msg = f"{label} nesne olmalıdır."
        else:
            msg = f"{label}: geçersiz değer ({err.get('msg', 'doğrulama hatası')})."
        fields[loc] = msg
        parts.append(msg)
    summary = " · ".join(parts) if parts else "Ayar doğrulaması başarısız."
    return summary, fields


class ServiceConfig:
    """Manages runtime paths, loopback bind, and authentication token."""

    def __init__(self, data_dir: Path | None = None, port: int | None = None) -> None:
        self.data_dir: Path = (data_dir or default_data_dir()).resolve()
        self.host: str = "127.0.0.1"  # Always loopback-only
        self.engines_dir: Path = self.data_dir / "engines"
        self.logs_dir: Path = self.data_dir / "logs"
        self.temp_dir: Path = self.data_dir / "tmp"
        self.backups_dir: Path = self.data_dir / "backups"
        self.db_path: Path = self.data_dir / "savekit.db"
        self.config_path: Path = self.data_dir / "config.json"
        self.archive_path: Path = self.data_dir / "archive.txt"
        self.port: int = self._resolve_initial_port(port)

        for directory in (
            self.data_dir,
            self.engines_dir,
            self.logs_dir,
            self.temp_dir,
            self.backups_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)

        self._token = self._load_or_create_token()

    def _resolve_initial_port(self, explicit_port: int | None) -> int:
        if explicit_port is not None:
            return int(explicit_port)
        env_port = os.environ.get("SAVEKIT_PORT")
        if env_port:
            return int(env_port)
        if self.config_path.exists():
            try:
                data = json.loads(self.config_path.read_text(encoding="utf-8"))
                saved_port = data.get("port")
                if isinstance(saved_port, int) and 1024 <= saved_port <= 65535:
                    return saved_port
            except Exception:
                pass
        return 48721

    def save_port(self, port: int) -> None:
        self.port = int(port)
        self.config_path.write_text(
            json.dumps({"token": self._token, "port": self.port}, indent=2),
            encoding="utf-8",
        )

    def _load_or_create_token(self) -> str:
        env_token = os.environ.get("SAVEKIT_TOKEN")
        if env_token:
            return env_token.strip()

        if self.config_path.exists():
            try:
                data = json.loads(self.config_path.read_text(encoding="utf-8"))
                token = data.get("token")
                if isinstance(token, str) and len(token) >= 24:
                    return token
            except Exception:
                pass

        token = secrets.token_urlsafe(32)
        self.config_path.write_text(
            json.dumps({"token": token, "port": self.port}, indent=2),
            encoding="utf-8",
        )
        return token

    @property
    def token(self) -> str:
        return self._token

    def rotate_token(self) -> str:
        self._token = secrets.token_urlsafe(32)
        self.config_path.write_text(
            json.dumps({"token": self._token, "port": self.port}, indent=2),
            encoding="utf-8",
        )
        return self._token
