"""Isolated Python runtime manager for media engines (yt-dlp, gallery-dl, deno) (F28.1, F28.4).

In frozen (PyInstaller) builds, `sys.executable` is `SaveKitService.exe` and cannot run
`-m pip` or `-m gallery_dl`. This module manages a standalone Python runtime under
`%LOCALAPPDATA%\\SaveKit\\engines\\runtime\\` (using the official Windows embeddable Python
zip + pip) while letting dev runs reuse the active `.venv` or `SAVEKIT_ENGINE_PYTHON`.
"""

from __future__ import annotations

import hashlib
import logging
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

logger = logging.getLogger("savekit.runtime")

EMBED_PYTHON_VERSION = "3.13.12"
EMBED_PYTHON_URL = f"https://www.python.org/ftp/python/{EMBED_PYTHON_VERSION}/python-{EMBED_PYTHON_VERSION}-embed-amd64.zip"
EMBED_SHA256 = "76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0"
PIP_URL = "https://files.pythonhosted.org/packages/de/f0/c81e05b613866b76d2d1066490adf1a3dbc4ee9d9c839961c3fc8a6997af/pip-26.0.1-py3-none-any.whl"
PIP_SHA256 = "bdb1b08f4274833d62c1aa29e20907365a2ceb950410df15fc9521bad440122b"


def _verified_download(url: str, path: Path, digest: str) -> None:
    urllib.request.urlretrieve(url, path)
    with path.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != digest:
        path.unlink(missing_ok=True)
        raise RuntimeError(f"SHA-256 doğrulaması başarısız: {path.name}")


BASE_ENGINE_PACKAGES = [
    "yt-dlp-ejs",
    "deno",
    "gallery-dl",
]


class EngineRuntimeManager:
    """Resolves and installs the isolated Python + Deno runtime used by savekit_worker."""

    def __init__(self, engines_dir: Path) -> None:
        self.engines_dir = engines_dir.resolve()
        self.runtime_dir = self.engines_dir / "runtime"
        self._js_probe_cache: tuple[str, float, dict[str, Any]] | None = None

    def _runtime_python_candidate(self) -> Path | None:
        candidates = [
            self.runtime_dir / "python.exe",
            self.runtime_dir / "Scripts" / "python.exe",
            self.runtime_dir / "bin" / "python3",
            self.runtime_dir / "bin" / "python",
        ]
        for c in candidates:
            if c.exists():
                return c
        return None

    def resolve_python(self) -> Path | None:
        env_py = os.environ.get("SAVEKIT_ENGINE_PYTHON")
        if env_py:
            p = Path(env_py).expanduser()
            if p.exists():
                return p
        isolated = self._runtime_python_candidate()
        if isolated is not None:
            return isolated
        if not getattr(sys, "frozen", False):
            return Path(sys.executable)
        return None

    def is_ready(self) -> bool:
        return self.resolve_python() is not None

    def resolve_deno_path(self) -> Path | None:
        candidates: list[Path] = [
            self.engines_dir / "deno" / "deno.exe",
            self.engines_dir / "deno" / "deno",
            self.runtime_dir / "Scripts" / "deno.exe",
            self.runtime_dir / "bin" / "deno",
        ]
        py = self.resolve_python()
        if py is not None:
            candidates.append(py.parent / "deno.exe")
            candidates.append(py.parent / "deno")
            candidates.append(py.parent / "Scripts" / "deno.exe")
        for c in candidates:
            if c.exists():
                return c.resolve()
        which = shutil.which("deno")
        return Path(which).resolve() if which else None

    def probe_js_runtime(self) -> dict[str, Any]:
        """Verify that deno actually runs (`deno --version`); cached by (path, mtime)."""
        deno = self.resolve_deno_path()
        if deno is None or not deno.exists():
            return {"name": "deno", "path": None, "version": None, "usable": False}
        try:
            mtime = deno.stat().st_mtime
        except OSError:
            return {"name": "deno", "path": str(deno), "version": None, "usable": False}

        if (
            self._js_probe_cache is not None
            and self._js_probe_cache[0] == str(deno)
            and self._js_probe_cache[1] == mtime
        ):
            return dict(self._js_probe_cache[2])

        usable = False
        version: str | None = None
        try:
            proc = subprocess.run(
                [str(deno), "--version"],
                capture_output=True,
                encoding="utf-8", errors="replace",
                timeout=8,
                check=False,
            )
            if proc.returncode == 0:
                first_line = (proc.stdout or "").splitlines()[0].strip() if proc.stdout else ""
                version = first_line.replace("deno ", "").strip() or first_line or None
                usable = True
        except Exception as exc:
            logger.debug("deno probe failed: %s", exc)

        result = {"name": "deno", "path": str(deno), "version": version, "usable": usable}
        self._js_probe_cache = (str(deno), mtime, result)
        return dict(result)

    def worker_env(self, *, ffmpeg_dir: Path | None = None) -> dict[str, str]:
        """Keep service DLLs and extensions out of the worker interpreter."""
        env = dict(os.environ)
        if getattr(sys, "_MEIPASS", None):
            env.pop("PYTHONPATH", None)
            env.pop("PYTHONHOME", None)

        path_entries: list[str] = []
        deno = self.resolve_deno_path()
        if deno is not None:
            path_entries.append(str(deno.parent))
        if ffmpeg_dir is not None and ffmpeg_dir.exists():
            path_entries.append(str(ffmpeg_dir))
        if path_entries:
            env["PATH"] = os.pathsep.join(path_entries + [env.get("PATH", "")])
        env.setdefault("PYTHONUTF8", "1")
        return env

    def ensure_installed(self, *, channel: str = "stable") -> Path:
        """Install isolated embeddable Python + pip + engines under engines/runtime (Windows frozen builds)."""
        existing = self.resolve_python()
        if existing is not None:
            return existing

        if sys.platform != "win32":
            raise RuntimeError("Otomatik taşınabilir Python kurulumu yalnızca Windows'ta desteklenir.")

        self.runtime_dir.mkdir(parents=True, exist_ok=True)
        zip_path = self.engines_dir / "python-embed.zip"
        pip_path = self.engines_dir / PIP_URL.split("/")[-1]

        logger.info("Downloading embeddable Python %s for isolated engine runtime...", EMBED_PYTHON_VERSION)
        _verified_download(EMBED_PYTHON_URL, zip_path, EMBED_SHA256)
        _verified_download(PIP_URL, pip_path, PIP_SHA256)
        with zipfile.ZipFile(zip_path, "r") as zf:
            zf.extractall(self.runtime_dir)
        zip_path.unlink(missing_ok=True)

        # Enable site-packages in python3XX._pth so pip and installed packages work
        for pth in self.runtime_dir.glob("python*._pth"):
            content = pth.read_text(encoding="utf-8")
            content = content.replace("#import site", "import site")
            if "Lib\\site-packages" not in content:
                content = content.rstrip() + "\nLib\\site-packages\n"
            pth.write_text(content, encoding="utf-8")

        py_exe = self.runtime_dir / "python.exe"
        # The verified wheel contains the complete pure-Python pip package.
        with zipfile.ZipFile(pip_path) as wheel:
            wheel.extractall(self.runtime_dir / "Lib" / "site-packages")
        pip_path.unlink()

        # Install base engine packages (stable) and yt-dlp (stable or nightly)
        base_cmd = [str(py_exe), "-m", "pip", "install", "--quiet", "--no-warn-script-location", *BASE_ENGINE_PACKAGES]
        p1 = subprocess.run(base_cmd, capture_output=True, encoding="utf-8", errors="replace", timeout=300, check=False)
        if p1.returncode != 0:
            raise RuntimeError(f"Motor paket kurulumu başarısız: {(p1.stderr or p1.stdout)[-300:]}")

        yt_cmd = [str(py_exe), "-m", "pip", "install", "--quiet", "--no-warn-script-location"]
        if channel == "nightly":
            yt_cmd.append("--pre")
        yt_cmd.append("yt-dlp[default,curl-cffi]")
        p2 = subprocess.run(yt_cmd, capture_output=True, encoding="utf-8", errors="replace", timeout=300, check=False)
        if p2.returncode != 0:
            raise RuntimeError(f"yt-dlp kurulumu başarısız: {(p2.stderr or p2.stdout)[-300:]}")

        logger.info("Isolated engine runtime ready at %s", py_exe)
        return py_exe
