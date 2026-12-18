"""FFmpeg conversion pipeline, whitelisted recipes, hwaccel detection, and F28 media tools (F18/F28)."""

from __future__ import annotations

import logging
import re
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Any, Callable

from .engines.ffmpeg_manager import FFmpegManager
from .trash import ensure_inside_root

logger = logging.getLogger("savekit.converter")

BUILTIN_RECIPES: dict[str, dict[str, Any]] = {
    "compat_h264": {"label": "Uyumlu MP4 (H.264 + AAC)", "ext": "mp4", "description": "Her cihazda açılan H.264 + AAC + faststart"},
    "target_size": {"label": "Hedef Boyut (MB)", "ext": "mp4", "description": "Discord/WhatsApp için hedef MB boyutuna sıkıştır"},
    "audio_extract": {"label": "Ses Çıkar (MP3/M4A/Opus/FLAC/WAV)", "ext": "mp3", "description": "Videodan yalnızca ses akışını çıkar"},
    "audio_normalize": {"label": "Ses Düzeyi Eşitle (EBU R128)", "ext": "mp3", "description": "FFmpeg loudnorm ile ses normalizasyonu"},
    "trim": {"label": "Kes (Başlangıç/Bitiş)", "ext": "mp4", "description": "Belirli zaman aralığını kes"},
    "gif": {"label": "Animasyonlu GIF", "ext": "gif", "description": "Paletli yüksek kaliteli GIF üret"},
    "webp_anim": {"label": "Animasyonlu WebP", "ext": "webp", "description": "Düşük boyutlu hareketli WebP üret"},
    "merge": {"label": "Dosyaları Birleştir", "ext": "mp4", "description": "Birden çok videoyu sırayla birleştir"},
    "remux": {"label": "Kapsayıcı Değiştir (Kayıpsız)", "ext": "mp4", "description": "Yeniden kodlamadan MP4/MKV kapsayıcı değiştir"},
    "rotate": {"label": "90° Döndür", "ext": "mp4", "description": "Videoyu 90/180/270 derece döndür"},
    "crop_vertical": {"label": "Dikey Kırp (9:16)", "ext": "mp4", "description": "Reels/Shorts için merkezden 9:16 kırp"},
    "thumbnail_frame": {"label": "Kare Yakala (PNG/JPG)", "ext": "png", "description": "Belirli saniyeden tek kare çıkar"},
    "strip_metadata": {"label": "Meta Veriyi Temizle", "ext": "mp4", "description": "Gizlilik için tüm dosya meta verilerini sil"},
    "custom": {"label": "Özel Beyaz Listeli Tarif", "ext": "mp4", "description": "Güvenli parametrelerle özel kodlama"},
}

ALLOWED_VCODECS = {"libx264", "libx265", "libvpx-vp9", "copy", "h264_nvenc", "h264_qsv", "h264_amf"}
ALLOWED_ACODECS = {"aac", "libmp3lame", "libopus", "flac", "pcm_s16le", "copy"}
ALLOWED_PRESETS = {"ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow"}
ALLOWED_EXTS = {"mp4", "mkv", "webm", "mp3", "m4a", "opus", "flac", "wav", "gif", "webp", "png", "jpg"}


def detect_hwaccel_encoders(ffmpeg_path: Path | None) -> dict[str, Any]:
    """Probe available hardware H.264 encoders (NVENC/QSV/AMF)."""
    if not ffmpeg_path or not ffmpeg_path.exists():
        return {"available": [], "recommended": None}
    try:
        proc = subprocess.run(
            [str(ffmpeg_path), "-hide_banner", "-encoders"],
            capture_output=True,
            encoding="utf-8", errors="replace",
            timeout=10,
            check=False,
        )
        out = proc.stdout or ""
    except Exception:
        return {"available": [], "recommended": None}
    found = [enc for enc in ("h264_nvenc", "h264_qsv", "h264_amf") if enc in out]
    return {"available": found, "recommended": found[0] if found else None}


def parse_ffmpeg_progress_line(line: str, total_duration_sec: float | None = None) -> dict[str, Any] | None:
    """Parse key=value lines from `ffmpeg -progress pipe:1`."""
    line = (line or "").strip()
    if "=" not in line:
        return None
    k, v = line.split("=", 1)
    k = k.strip()
    v = v.strip()
    if k == "out_time_us":
        try:
            sec = int(v) / 1_000_000.0
            pct = round(min(99.5, (sec / total_duration_sec) * 100.0), 2) if (total_duration_sec and total_duration_sec > 0) else None
            return {"outTimeSec": sec, "progress": pct}
        except ValueError:
            return None
    if k == "progress" and v == "end":
        return {"progress": 100.0, "done": True}
    return None


def build_ffmpeg_convert_cmd(
    *,
    ffmpeg_bin: str,
    inputs: list[Path],
    output_path: Path,
    recipe: str,
    params: dict[str, Any] | None = None,
    hw_encoder: str | None = None,
) -> list[str]:
    """Build strictly whitelisted FFmpeg argv (never accepts raw shell/CLI flags)."""
    if not inputs:
        raise ValueError("En az bir girdi dosyası gereklidir.")
    if recipe not in BUILTIN_RECIPES:
        raise ValueError(f"Desteklenmeyen dönüştürme tarifi: {recipe}")
    p = params or {}
    vcodec = hw_encoder if (hw_encoder in ALLOWED_VCODECS and p.get("hwaccel") == "auto") else "libx264"
    base = [ffmpeg_bin, "-y", "-progress", "pipe:1", "-nostats"]
    first = str(inputs[0])

    if recipe == "compat_h264":
        return [*base, "-i", first, "-c:v", vcodec, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(output_path)]

    if recipe == "target_size":
        target_mb = max(1.0, min(4000.0, float(p.get("targetSizeMb") or 25.0)))
        duration = max(1.0, float(p.get("durationSec") or 60.0))
        total_kbps = int((target_mb * 8192.0) / duration)
        audio_kbps = 96 if total_kbps < 400 else 128
        video_kbps = max(150, total_kbps - audio_kbps)
        cmd = [*base, "-i", first, "-c:v", vcodec, "-b:v", f"{video_kbps}k", "-maxrate", f"{int(video_kbps * 1.2)}k", "-bufsize", f"{video_kbps * 2}k"]
        if video_kbps < 500:
            cmd += ["-vf", "scale=-2:480"]
        return [*cmd, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", f"{audio_kbps}k", "-movflags", "+faststart", str(output_path)]

    if recipe == "audio_extract":
        fmt = str(p.get("audioFormat") or "mp3").lower()
        bitrate = max(64, min(320, int(p.get("audioBitrate") or 192)))
        codec_map = {"mp3": "libmp3lame", "m4a": "aac", "opus": "libopus", "flac": "flac", "wav": "pcm_s16le"}
        acodec = codec_map.get(fmt, "libmp3lame")
        cmd = [*base, "-i", first, "-vn", "-c:a", acodec]
        if fmt not in ("flac", "wav"):
            cmd += ["-b:a", f"{bitrate}k"]
        return [*cmd, str(output_path)]

    if recipe == "audio_normalize":
        return [*base, "-i", first, "-af", "loudnorm", "-c:a", "libmp3lame", "-b:a", "192k", str(output_path)]

    if recipe == "trim":
        start = max(0.0, float(p.get("startSec") or 0.0))
        end = p.get("endSec")
        reencode = bool(p.get("reencode", False))
        cmd = [*base, "-ss", str(start), "-i", first]
        if end is not None and float(end) > start:
            cmd += ["-t", str(float(end) - start)]
        if reencode:
            cmd += ["-c:v", vcodec, "-pix_fmt", "yuv420p", "-c:a", "aac"]
        else:
            cmd += ["-c", "copy"]
        return [*cmd, str(output_path)]

    if recipe == "gif":
        fps = max(5, min(30, int(p.get("fps") or 15)))
        width = max(160, min(1280, int(p.get("width") or 480)))
        vf = f"fps={fps},scale={width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse"
        return [*base, "-i", first, "-vf", vf, "-loop", "0", str(output_path)]

    if recipe == "webp_anim":
        fps = max(5, min(30, int(p.get("fps") or 15)))
        width = max(160, min(1280, int(p.get("width") or 480)))
        return [*base, "-i", first, "-vf", f"fps={fps},scale={width}:-1:flags=lanczos", "-c:v", "libwebp", "-loop", "0", "-q:v", "75", str(output_path)]

    if recipe == "remux":
        return [*base, "-i", first, "-c", "copy", str(output_path)]

    if recipe == "rotate":
        deg = int(p.get("degrees") or 90)
        vf = "transpose=1" if deg == 90 else ("transpose=2" if deg == 270 else "transpose=1,transpose=1")
        return [*base, "-i", first, "-vf", vf, "-c:v", vcodec, "-pix_fmt", "yuv420p", "-c:a", "copy", str(output_path)]

    if recipe == "crop_vertical":
        return [*base, "-i", first, "-vf", "crop='min(iw,ih*9/16)':'ih'", "-c:v", vcodec, "-pix_fmt", "yuv420p", "-c:a", "copy", str(output_path)]

    if recipe == "thumbnail_frame":
        sec = max(0.0, float(p.get("atSec") or 1.0))
        return [*base, "-ss", str(sec), "-i", first, "-vframes", "1", str(output_path)]

    if recipe == "strip_metadata":
        return [*base, "-i", first, "-map_metadata", "-1", "-c", "copy", str(output_path)]

    if recipe == "merge":
        if len(inputs) < 2:
            raise ValueError("Birleştirme için en az 2 dosya gereklidir.")
        # Callers pass concat file path via params["concatFile"]
        concat_file = p.get("concatFile")
        if not concat_file:
            raise ValueError("Birleştirme listesi hazırlanamadı.")
        return [*base, "-f", "concat", "-safe", "0", "-i", str(concat_file), "-c", "copy", str(output_path)]

    # recipe == "custom" (strictly whitelisted parameters only!)
    req_vc = str(p.get("vcodec") or "libx264")
    req_ac = str(p.get("acodec") or "aac")
    req_preset = str(p.get("preset") or "medium")
    if req_vc not in ALLOWED_VCODECS or req_ac not in ALLOWED_ACODECS or req_preset not in ALLOWED_PRESETS:
        raise ValueError("Özel tarif yalnızca izin verilen codec/preset değerlerini kabul eder.")
    cmd = [*base, "-i", first, "-c:v", req_vc]
    if req_vc != "copy":
        crf = max(14, min(40, int(p.get("crf") or 23)))
        cmd += ["-crf", str(crf), "-preset", req_preset]
    if p.get("scaleHeight"):
        h = max(144, min(2160, int(p["scaleHeight"])))
        cmd += ["-vf", f"scale=-2:{h}"]
    if p.get("fps"):
        fps = max(10, min(120, int(p["fps"])))
        cmd += ["-r", str(fps)]
    cmd += ["-c:a", req_ac]
    if req_ac != "copy" and p.get("audioBitrate"):
        ab = max(64, min(320, int(p["audioBitrate"])))
        cmd += ["-b:a", f"{ab}k"]
    return [*cmd, str(output_path)]


def run_convert_recipe(
    *,
    ffmpeg: FFmpegManager,
    inputs: list[Path],
    allowed_root: Path,
    recipe: str,
    params: dict[str, Any] | None = None,
    output_dir: Path | None = None,
    progress_cb: Callable[[dict[str, Any]], None] | None = None,
    cancel_event: threading.Event | None = None,
) -> dict[str, Any]:
    """Validate paths inside allowed_root and execute an FFmpeg conversion recipe."""
    safe_inputs = [ensure_inside_root(item, allowed_root) for item in inputs]
    for inp_path in safe_inputs:
        if not inp_path.exists():
            raise FileNotFoundError(f"Girdi dosyası bulunamadı: {inp_path.name}")

    ffmpeg_path = ffmpeg.ffmpeg_path()
    if not ffmpeg_path:
        raise RuntimeError("Dönüştürme için FFmpeg kurulu değil.")

    opts_map: dict[str, Any] = dict(params or {})
    default_ext = BUILTIN_RECIPES.get(recipe, {}).get("ext", "mp4")
    if recipe == "audio_extract" and opts_map.get("audioFormat") in ALLOWED_EXTS:
        ext = str(opts_map["audioFormat"])
    elif recipe in ("remux", "strip_metadata", "custom") and opts_map.get("ext") in ALLOWED_EXTS:
        ext = str(opts_map["ext"])
    elif recipe == "thumbnail_frame" and opts_map.get("ext") in ("png", "jpg"):
        ext = str(opts_map["ext"])
    else:
        ext = str(default_ext)

    dest_dir = ensure_inside_root(output_dir, allowed_root) if output_dir and output_dir.resolve() != allowed_root.resolve() else allowed_root.resolve()
    dest_dir.mkdir(parents=True, exist_ok=True)
    stem = safe_inputs[0].stem
    out_path = dest_dir / f"{stem}_{recipe}_{uuid.uuid4().hex[:6]}.{ext}"
    ensure_inside_root(out_path, allowed_root)

    hw = detect_hwaccel_encoders(ffmpeg_path).get("recommended") if opts_map.get("hwaccel") == "auto" else None
    duration = float(opts_map["durationSec"]) if opts_map.get("durationSec") else None

    with tempfile.TemporaryDirectory(prefix="savekit_conv_") as tmp_str:
        if recipe == "merge":
            concat_file = Path(tmp_str) / "concat.txt"
            lines = [f"file '{str(inp).replace(chr(39), chr(39) + chr(92) + chr(39) + chr(39))}'" for inp in safe_inputs]
            concat_file.write_text("\n".join(lines), encoding="utf-8")
            opts_map["concatFile"] = str(concat_file)

        cmd = build_ffmpeg_convert_cmd(
            ffmpeg_bin=str(ffmpeg_path),
            inputs=safe_inputs,
            output_path=out_path,
            recipe=recipe,
            params=opts_map,
            hw_encoder=hw,
        )
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8", errors="replace")
        try:
            assert proc.stdout is not None
            for raw_line in proc.stdout:
                if cancel_event and cancel_event.is_set():
                    proc.terminate()
                    raise RuntimeError("Dönüştürme kullanıcı tarafından iptal edildi.")
                parsed = parse_ffmpeg_progress_line(raw_line, duration)
                if parsed and progress_cb and parsed.get("progress") is not None:
                    progress_cb({"stage": "processing", "progress": parsed["progress"]})
            stderr = proc.stderr.read() if proc.stderr else ""
            rc = proc.wait(timeout=30)
            if rc != 0:
                raise RuntimeError(f"FFmpeg dönüştürme hatası: {stderr[-300:]}")
        finally:
            if proc.poll() is None:
                proc.kill()

    return {
        "engine": "ffmpeg",
        "platform": "local",
        "title": f"{stem} ({recipe})",
        "files": [str(out_path)],
        "outputPath": str(out_path),
    }


# ── F28 Practical Tools: Subtitles & Batch Images & Optional Whisper ───────

_SRT_TS_RE = re.compile(r"(\d{2}):(\d{2}):(\d{2}),(\d{3})")


def _ts_to_ms(h: int, m: int, s: int, ms: int) -> int:
    return ((h * 3600 + m * 60 + s) * 1000) + ms


def _ms_to_srt_ts(total_ms: int) -> str:
    clamped = max(0, int(total_ms))
    h, rem = divmod(clamped, 3_600_000)
    m, rem = divmod(rem, 60_000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def shift_srt_timestamps(srt_text: str, offset_ms: int) -> str:
    """Shift all SRT cue timestamps by offset_ms (F28.2)."""

    def _repl(match: re.Match[str]) -> str:
        cur = _ts_to_ms(int(match.group(1)), int(match.group(2)), int(match.group(3)), int(match.group(4)))
        return _ms_to_srt_ts(cur + offset_ms)

    return _SRT_TS_RE.sub(_repl, srt_text)


def srt_to_vtt(srt_text: str) -> str:
    body = re.sub(r"(\d{2}:\d{2}:\d{2}),(\d{3})", r"\1.\2", srt_text.strip())
    return "WEBVTT\n\n" + body + "\n"


def merge_bilingual_srt(primary_srt: str, secondary_srt: str) -> str:
    """Merge two SRT tracks into a single bilingual SRT by cue index (F28.2)."""

    def _parse_blocks(txt: str) -> list[tuple[str, str]]:
        blocks: list[tuple[str, str]] = []
        for raw in re.split(r"\r?\n\r?\n+", txt.strip()):
            lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
            if len(lines) >= 3 and "-->" in lines[1]:
                blocks.append((lines[1], "\n".join(lines[2:])))
        return blocks

    p_blocks = _parse_blocks(primary_srt)
    s_blocks = _parse_blocks(secondary_srt)
    out: list[str] = []
    for idx, (timing, p_text) in enumerate(p_blocks, start=1):
        s_text = s_blocks[idx - 1][1] if idx - 1 < len(s_blocks) else ""
        combined = f"{p_text}\n{s_text}" if s_text else p_text
        out.append(f"{idx}\n{timing}\n{combined}")
    return "\n\n".join(out) + ("\n" if out else "")


def batch_process_images(
    *,
    inputs: list[Path],
    allowed_root: Path,
    target_format: str = "jpg",
    strip_exif: bool = True,
    max_width: int | None = None,
    quality: int = 88,
) -> list[str]:
    """Batch convert WebP/AVIF/PNG/JPG, strip EXIF, and resize via Pillow (F28.5)."""
    from PIL import Image

    fmt = target_format.lower()
    if fmt not in ("jpg", "png", "webp"):
        raise ValueError("Hedef görsel biçimi jpg, png veya webp olmalıdır.")
    pil_fmt = "JPEG" if fmt == "jpg" else fmt.upper()
    outputs: list[str] = []
    for inp in inputs:
        safe = ensure_inside_root(inp, allowed_root)
        if not safe.exists():
            continue
        dest = safe.with_name(f"{safe.stem}_processed.{fmt}")
        ensure_inside_root(dest, allowed_root)
        with Image.open(safe) as img:
            work = img.convert("RGB") if fmt == "jpg" else img.copy()
            if max_width and max_width > 0 and work.width > max_width:
                ratio = max_width / float(work.width)
                work = work.resize((max_width, max(1, int(work.height * ratio))))
            save_kwargs: dict[str, Any] = {}
            if fmt in ("jpg", "webp"):
                save_kwargs["quality"] = max(50, min(100, int(quality)))
            if strip_exif:
                # Re-creating pixel buffer without info/exif removes all EXIF metadata cleanly
                clean = Image.frombytes(work.mode, work.size, work.tobytes())
                clean.save(dest, pil_fmt, **save_kwargs)
            else:
                work.save(dest, pil_fmt, **save_kwargs)
        outputs.append(str(dest))
    return outputs


def transcribe_local_to_srt(
    *,
    input_path: Path,
    allowed_root: Path,
    model_size: str = "base",
    language: str | None = None,
) -> dict[str, Any]:
    """Optional offline transcription using faster-whisper when installed (F28.1)."""
    safe = ensure_inside_root(input_path, allowed_root)
    if not safe.exists():
        raise FileNotFoundError("Transkripsiyon dosyası bulunamadı.")
    try:
        from faster_whisper import WhisperModel  # type: ignore[import-not-found]
    except ImportError as exc:
        raise RuntimeError(
            "Yerel transkripsiyon için opsiyonel 'faster-whisper' paketi kurulu değil (pip install faster-whisper)."
        ) from exc

    if model_size not in ("tiny", "base", "small", "medium"):
        raise ValueError("Model boyutu tiny, base, small veya medium olmalıdır.")
    model = WhisperModel(model_size, device="cpu", compute_type="int8")
    segments, info = model.transcribe(str(safe), language=language or None)
    blocks: list[str] = []
    for idx, seg in enumerate(segments, start=1):
        start_ts = _ms_to_srt_ts(int(seg.start * 1000))
        end_ts = _ms_to_srt_ts(int(seg.end * 1000))
        blocks.append(f"{idx}\n{start_ts} --> {end_ts}\n{seg.text.strip()}")
    out_srt = safe.with_suffix(".srt")
    ensure_inside_root(out_srt, allowed_root)
    out_srt.write_text("\n\n".join(blocks) + "\n", encoding="utf-8")
    return {"srtPath": str(out_srt), "language": getattr(info, "language", language), "segments": len(blocks)}
