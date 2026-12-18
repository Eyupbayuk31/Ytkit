from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

import httpx

logger = logging.getLogger("savekit.ffmpeg")

FFMPEG_RELEASE_URLS = [
    "https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip",
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
]


def build_audio_postprocess_args(*, normalize: bool = False, trim_silence: bool = False) -> list[str]:
    """Return safe, whitelisted FFmpeg audio filter arguments (F32.5)."""
    filters: list[str] = []
    if trim_silence:
        filters.append("silenceremove=start_periods=1:start_silence=0.5:start_threshold=-40dB")
    if normalize:
        filters.append("loudnorm")
    if not filters:
        return []
    return ["-af", ",".join(filters)]


def build_square_thumbnail_args() -> list[str]:
    """Return safe FFmpeg center-crop arguments to turn cover art into a 1:1 square (F32.5)."""
    return ["-vf", "crop='min(iw,ih)':'min(iw,ih)'"]


class FFmpegManager:
    """Manages an isolated portable ffmpeg/ffprobe installation inside SaveKit's engines dir."""

    def __init__(self, engines_dir: Path) -> None:
        self.engines_dir = engines_dir
        self.ffmpeg_root = engines_dir / "ffmpeg"
        self.bin_dir = self.ffmpeg_root / "bin"

    def ffmpeg_path(self) -> Path | None:
        local = self.bin_dir / "ffmpeg.exe"
        if local.exists():
            return local
        system = shutil.which("ffmpeg")
        return Path(system) if system else None

    def ffprobe_path(self) -> Path | None:
        local = self.bin_dir / "ffprobe.exe"
        if local.exists():
            return local
        system = shutil.which("ffprobe")
        return Path(system) if system else None

    def location_for_ytdlp(self) -> str | None:
        fp = self.ffmpeg_path()
        if not fp:
            return None
        bin_str = str(fp.parent)
        current_path = os.environ.get("PATH", "")
        if bin_str.lower() not in current_path.lower().split(os.pathsep):
            os.environ["PATH"] = f"{bin_str}{os.pathsep}{current_path}"
        return bin_str

    def get_version(self) -> str | None:
        """Cached per binary (path + mtime): /api/health asks every few seconds, and starting
        ffmpeg each time is slow and, without a console, used to flash a window."""
        fp = self.ffmpeg_path()
        if not fp:
            return None
        try:
            key = (str(fp), Path(fp).stat().st_mtime_ns)
        except OSError:
            key = (str(fp), 0)
        cache = getattr(self, "_version_cache", None)
        if cache and cache[0] == key:
            return cache[1]
        version = self._probe_version(fp)
        if version:
            self._version_cache = (key, version)
        return version

    def _probe_version(self, fp: Path) -> str | None:
        try:
            proc = subprocess.run(
                [str(fp), "-version"],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            first_line = (proc.stdout or "").splitlines()[0] if proc.stdout else ""
            match = re.search(r"ffmpeg version\s+([^\s]+)", first_line)
            return match.group(1) if match else first_line[:40] or None
        except Exception as exc:
            logger.warning("ffmpeg version check failed: %s", exc)
            return None

    def ensure_installed(self, *, force: bool = False) -> Path:
        existing = self.bin_dir / "ffmpeg.exe"
        if existing.exists() and not force:
            return existing

        logger.info("Downloading portable ffmpeg essentials into %s", self.bin_dir)
        self.bin_dir.mkdir(parents=True, exist_ok=True)

        with tempfile.TemporaryDirectory(prefix="savekit_ffmpeg_") as tmp_str:
            tmp_dir = Path(tmp_str)
            archive_path = tmp_dir / "ffmpeg.zip"
            last_err: Exception | None = None
            for url in FFMPEG_RELEASE_URLS:
                try:
                    with httpx.stream("GET", url, follow_redirects=True, timeout=180.0) as resp:
                        resp.raise_for_status()
                        with archive_path.open("wb") as fh:
                            for chunk in resp.iter_bytes(chunk_size=1024 * 256):
                                fh.write(chunk)
                    last_err = None
                    break
                except Exception as exc:
                    logger.warning("FFmpeg download failed from %s: %s", url, exc)
                    last_err = exc
            if last_err is not None:
                raise RuntimeError(f"FFmpeg indirilemedi: {last_err}") from last_err

            extracted_bins: dict[str, Path] = {}
            with zipfile.ZipFile(archive_path, "r") as zf:
                for member in zf.namelist():
                    lower = member.lower()
                    if lower.endswith("/bin/ffmpeg.exe") or lower.endswith("/bin/ffprobe.exe"):
                        name = Path(member).name
                        target = tmp_dir / name
                        with zf.open(member) as src, target.open("wb") as dst:
                            shutil.copyfileobj(src, dst)
                        extracted_bins[name.lower()] = target

            if "ffmpeg.exe" not in extracted_bins or "ffprobe.exe" not in extracted_bins:
                raise RuntimeError("İndirilen FFmpeg arşivinde ffmpeg.exe/ffprobe.exe bulunamadı.")

            # Smoke test extracted binary before swapping into place
            probe = subprocess.run(
                [str(extracted_bins["ffmpeg.exe"]), "-version"],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            if probe.returncode != 0:
                raise RuntimeError("İndirilen FFmpeg smoke testi başarısız oldu.")

            for exe_name, src_path in extracted_bins.items():
                shutil.copy2(src_path, self.bin_dir / exe_name)

        logger.info("Portable ffmpeg installed: %s", self.get_version())
        return self.bin_dir / "ffmpeg.exe"

    def combine_slideshow(self, image_paths: list[Path], audio_path: Path | None, output_path: Path, seconds_per_image: float = 2.5) -> Path:
        ffmpeg = self.ffmpeg_path()
        if not ffmpeg:
            raise RuntimeError("Slayt birleştirme için FFmpeg bulunamadı.")
        if not image_paths:
            raise ValueError("Birleştirilecek görsel bulunamadı.")

        with tempfile.TemporaryDirectory(prefix="savekit_slide_") as tmp_str:
            concat_file = Path(tmp_str) / "frames.txt"
            lines: list[str] = []
            for img in image_paths:
                escaped = str(img.resolve()).replace("'", "'\\''")
                lines.append(f"file '{escaped}'")
                lines.append(f"duration {seconds_per_image}")
            # Repeat last frame per ffmpeg concat demuxer spec
            last_escaped = str(image_paths[-1].resolve()).replace("'", "'\\''")
            lines.append(f"file '{last_escaped}'")
            concat_file.write_text("\n".join(lines), encoding="utf-8")

            cmd = [
                str(ffmpeg),
                "-y",
                "-f", "concat",
                "-safe", "0",
                "-i", str(concat_file),
            ]
            if audio_path and audio_path.exists():
                cmd += ["-i", str(audio_path), "-shortest"]
            cmd += [
                "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                "-c:v", "libx264",
                "-pix_fmt", "yuv420p",
                "-c:a", "aac",
                str(output_path),
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300, check=False)
            if proc.returncode != 0:
                raise RuntimeError(f"FFmpeg slayt birleştirme hatası: {proc.stderr[-300:]}")
        return output_path

    def convert_to_gif(self, input_video: Path, output_gif: Path, fps: int = 15, width: int = 480) -> Path:
        ffmpeg = self.ffmpeg_path()
        if not ffmpeg:
            raise RuntimeError("GIF dönüştürme için FFmpeg bulunamadı.")
        vf = f"fps={fps},scale={width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse"
        cmd = [str(ffmpeg), "-y", "-i", str(input_video), "-vf", vf, "-loop", "0", str(output_gif)]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=180, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg GIF dönüştürme hatası: {proc.stderr[-300:]}")
        return output_gif

    def crop_square_thumbnail(self, input_image: Path, output_image: Path) -> Path:
        """Center-crop a thumbnail/cover image to 1:1 square using FFmpeg (F32.5)."""
        ffmpeg = self.ffmpeg_path()
        if not ffmpeg:
            raise RuntimeError("Kapak kırpmak için FFmpeg bulunamadı.")
        cmd = [str(ffmpeg), "-y", "-i", str(input_image), *build_square_thumbnail_args(), str(output_image)]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60, check=False)
        if proc.returncode != 0:
            raise RuntimeError(f"FFmpeg kapak kırpma hatası: {proc.stderr[-300:]}")
        return output_image
