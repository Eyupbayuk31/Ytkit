from __future__ import annotations

import json
import os
import secrets
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field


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


class UserSettings(BaseModel):
    downloadDir: str = Field(default_factory=lambda: str(default_download_dir()))
    filenameTemplate: str = "{platform}/{uploader}/{date}_{title}.{ext}"
    maxConcurrent: int = Field(default=3, ge=1, le=8)
    rateLimitBps: int | None = None
    autoStart: bool = True
    clipboardWatch: bool = False
    hoverButtonEnabled: bool = True
    # Desktop toasts: "all" (also failures) | "completed" | "off"
    notifications: str = Field(default="completed", pattern="^(all|completed|off)$")
    hoverButtonDisabledDomains: list[str] = Field(default_factory=list)
    useArchive: bool = True
    profileRateLimitDelaySec: float = Field(default=1.5, ge=0.0, le=30.0)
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


class ServiceConfig:
    """Manages runtime paths, loopback bind, and authentication token."""

    def __init__(self, data_dir: Path | None = None, port: int | None = None) -> None:
        self.data_dir: Path = (data_dir or default_data_dir()).resolve()
        self.host: str = "127.0.0.1"  # Always loopback-only
        self.port: int = port or int(os.environ.get("SAVEKIT_PORT", "48721"))
        self.engines_dir: Path = self.data_dir / "engines"
        self.logs_dir: Path = self.data_dir / "logs"
        self.temp_dir: Path = self.data_dir / "tmp"
        self.backups_dir: Path = self.data_dir / "backups"
        self.db_path: Path = self.data_dir / "savekit.db"
        self.config_path: Path = self.data_dir / "config.json"
        self.archive_path: Path = self.data_dir / "archive.txt"

        for directory in (
            self.data_dir,
            self.engines_dir,
            self.logs_dir,
            self.temp_dir,
            self.backups_dir,
        ):
            directory.mkdir(parents=True, exist_ok=True)

        self._token = self._load_or_create_token()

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
