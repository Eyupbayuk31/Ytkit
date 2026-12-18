"""SaveKit self-updater via GitHub Releases with mandatory SHA-256 verification (F30.5, F30.6)."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import threading
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from . import __version__
from .config import ServiceConfig

logger = logging.getLogger("savekit.app_updater")

GITHUB_LATEST_RELEASE_URL = "https://api.github.com/repos/Eyupbayuk31/Ytkit/releases/latest"
_SHA256_RE = re.compile(r"\b([0-9a-fA-F]{64})\b")


def parse_semver(version: str) -> tuple[int, int, int]:
    cleaned = (version or "").strip().lstrip("vV")
    nums = [int(x) for x in re.findall(r"\d+", cleaned)[:3]]
    while len(nums) < 3:
        nums.append(0)
    return (nums[0], nums[1], nums[2])


def is_newer_version(latest: str, current: str) -> bool:
    return parse_semver(latest) > parse_semver(current)


def extract_sha256_from_notes(notes: str | None, asset_name: str | None = None) -> str | None:
    if not notes:
        return None
    if asset_name:
        for line in notes.splitlines():
            if asset_name.lower() in line.lower():
                m = _SHA256_RE.search(line)
                if m:
                    return m.group(1).lower()
    m = _SHA256_RE.search(notes)
    return m.group(1).lower() if m else None


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest().lower()


def verify_sha256(path: Path, expected_hex: str) -> bool:
    expected = (expected_hex or "").strip().lower()
    if len(expected) != 64 or not re.fullmatch(r"[0-9a-f]{64}", expected):
        return False
    return compute_sha256(path) == expected


def is_metered_connection() -> bool:
    """Detect Windows metered network via WinRT NetworkCostType when available; safe False fallback."""
    if sys.platform != "win32":
        return False
    try:
        proc = subprocess.run(
            [
                "powershell.exe",
                "-NoProfile",
                "-NonInteractive",
                "-WindowStyle",
                "Hidden",
                "-Command",
                (
                    "$p = [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType = WindowsRuntime]::GetInternetConnectionProfile(); "
                    "if ($p) { $c = $p.GetConnectionCost().NetworkCostType; if ($c -eq 'Fixed' -or $c -eq 'Variable') { 'METERED' } else { 'UNRESTRICTED' } }"
                ),
            ],
            capture_output=True,
            encoding=("oem" if os.name == "nt" else "utf-8"), errors="replace",
            timeout=4,
            check=False,
        )
        return "METERED" in (proc.stdout or "").upper()
    except Exception:
        return False


def verify_update_publisher(installer: Path) -> None:
    """Signed installations must update from the same trusted signing certificate."""
    if sys.platform != "win32" or not getattr(sys, "frozen", False):
        return
    command = """
$ErrorActionPreference = 'Stop'
$current = Get-AuthenticodeSignature -LiteralPath $env:SAVEKIT_CURRENT_EXE
$next = Get-AuthenticodeSignature -LiteralPath $env:SAVEKIT_UPDATE_EXE
if ($current.Status -eq 'NotSigned' -and $next.Status -eq 'NotSigned') { exit 2 }
if ($current.Status -ne 'Valid' -or $next.Status -ne 'Valid') { exit 1 }
if ($current.SignerCertificate.Thumbprint -ne $next.SignerCertificate.Thumbprint) { exit 1 }
exit 0
"""
    shell = Path(os.environ["SystemRoot"]) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    proc = subprocess.run(
        [str(shell), "-NoProfile", "-NonInteractive", "-Command", command],
        env={**os.environ, "SAVEKIT_CURRENT_EXE": sys.executable, "SAVEKIT_UPDATE_EXE": str(installer)},
        capture_output=True, timeout=30, check=False,
    )
    if proc.returncode == 2:
        logger.warning("Unsigned installation and update. Only SHA-256 verified.")
    elif proc.returncode != 0:
        raise ValueError("Kurulum dosyasının yayıncı imzası doğrulanamadı.")


class AppUpdater:
    """Checks GitHub Releases for SaveKit updates, verifies SHA-256, and triggers silent Inno Setup upgrade."""

    def __init__(
        self,
        *,
        config: ServiceConfig,
        current_version: str = __version__,
        fetch_json: Callable[[str], dict[str, Any]] | None = None,
        download_file: Callable[[str, Path], None] | None = None,
    ) -> None:
        self.config = config
        self.current_version = current_version
        self._fetch_json = fetch_json or self._default_fetch_json
        self._download_file = download_file or self._default_download_file
        self._lock = threading.Lock()
        self._state: dict[str, Any] = {
            "currentVersion": current_version,
            "latestVersion": None,
            "updateAvailable": False,
            "releaseUrl": None,
            "notes": None,
            "assetUrl": None,
            "assetName": None,
            "expectedSha256": None,
            "checkedAt": None,
            "lastError": None,
        }

    @staticmethod
    def _default_fetch_json(url: str) -> dict[str, Any]:
        req = urllib.request.Request(url, headers={"User-Agent": f"SaveKit/{__version__}"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))

    @staticmethod
    def _default_download_file(url: str, dest: Path) -> None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(url, headers={"User-Agent": f"SaveKit/{__version__}"})
        with urllib.request.urlopen(req, timeout=120) as resp, dest.open("wb") as fh:
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                fh.write(chunk)

    def get_status(self) -> dict[str, Any]:
        with self._lock:
            return dict(self._state)

    def is_check_due(self, hours: int = 24) -> bool:
        with self._lock:
            ts = self._state.get("checkedAt")
        if not ts:
            return True
        try:
            dt = datetime.fromisoformat(str(ts))
            return (datetime.now(timezone.utc) - dt).total_seconds() >= hours * 3600
        except Exception:
            return True

    def check_for_updates(self) -> dict[str, Any]:
        try:
            release = self._fetch_json(GITHUB_LATEST_RELEASE_URL)
            tag = str(release.get("tag_name") or "").strip()
            latest = tag.lstrip("vV") or None
            notes = str(release.get("body") or "")
            assets = release.get("assets") or []

            installer_asset = None
            sha_asset = None
            for asset in assets:
                name = str(asset.get("name") or "")
                lower = name.lower()
                if lower.endswith(".exe") and "setup" in lower:
                    installer_asset = asset
                elif lower.endswith(".sha256") or lower.endswith("sha256sums.txt"):
                    sha_asset = asset

            asset_name = str(installer_asset.get("name")) if installer_asset else None
            asset_url = str(installer_asset.get("browser_download_url")) if installer_asset else None
            expected_sha = extract_sha256_from_notes(notes, asset_name)

            if not expected_sha and sha_asset and sha_asset.get("browser_download_url"):
                try:
                    tmp_sha = self.config.temp_dir / "latest.sha256"
                    self._download_file(str(sha_asset["browser_download_url"]), tmp_sha)
                    expected_sha = extract_sha256_from_notes(tmp_sha.read_text(encoding="utf-8", errors="replace"), asset_name)
                    tmp_sha.unlink(missing_ok=True)
                except Exception:
                    pass

            available = bool(latest and is_newer_version(latest, self.current_version))
            with self._lock:
                self._state.update(
                    {
                        "latestVersion": latest,
                        "updateAvailable": available,
                        "releaseUrl": release.get("html_url"),
                        "notes": notes[:4000] if notes else None,
                        "assetUrl": asset_url,
                        "assetName": asset_name,
                        "expectedSha256": expected_sha,
                        "checkedAt": datetime.now(timezone.utc).isoformat(),
                        "lastError": None,
                    }
                )
                return dict(self._state)
        except Exception as exc:
            with self._lock:
                self._state["checkedAt"] = datetime.now(timezone.utc).isoformat()
                self._state["lastError"] = str(exc)
                return dict(self._state)

    def download_and_verify_installer(self) -> Path:
        status = self.get_status()
        asset_url = status.get("assetUrl")
        expected_sha = status.get("expectedSha256")
        asset_name = status.get("assetName") or "SaveKit-Setup.exe"
        if not asset_url:
            raise ValueError("İndirilebilir kurulum dosyası bulunamadı. Önce güncelleme kontrolü yap.")
        if not expected_sha:
            raise ValueError("SHA-256 doğrulama özeti eksik; güvenlik nedeniyle kurulum çalıştırılmaz.")

        safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", asset_name)
        dest = self.config.temp_dir / safe_name
        self._download_file(str(asset_url), dest)
        if not verify_sha256(dest, str(expected_sha)):
            dest.unlink(missing_ok=True)
            raise ValueError("Kurulum dosyası SHA-256 doğrulamasından geçemedi; dosya silindi.")
        verify_update_publisher(dest)
        return dest

    def launch_silent_installer(self, installer_path: Path) -> None:
        if sys.platform != "win32":
            raise RuntimeError("Otomatik kurulum yalnızca Windows'ta desteklenir.")
        subprocess.Popen(
            [str(installer_path), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
