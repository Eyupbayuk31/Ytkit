"""CLI entry point for SaveKit out-of-process engine worker (F28.2).

Protocol:
  python -m savekit_worker selftest
  python -m savekit_worker extract   < single-line JSON on stdin
  python -m savekit_worker items     < single-line JSON on stdin
  python -m savekit_worker download  < single-line JSON on stdin

Emits newline-delimited JSON events on stdout:
  {"event": "progress", "data": {...}}
  {"event": "postprocess", "data": {...}}
  {"event": "info", "data": {...}}
  {"event": "items", "data": {...}}
  {"event": "result", "data": {...}}
  {"event": "error", "category": "...", "message": "...", "requiresAuth": bool, "authReason": str|null, "domain": str|null}
"""

from __future__ import annotations

import importlib.metadata
import json
import shutil
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any


def _emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _pkg_version(name: str) -> str | None:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


def _cmd_selftest() -> int:
    try:
        import yt_dlp  # type: ignore[import-untyped]
        import gallery_dl  # type: ignore[import-untyped]

        assert hasattr(yt_dlp, "YoutubeDL")
        assert gallery_dl is not None
    except Exception as exc:
        _emit({"ok": False, "error": str(exc)})
        return 1

    deno_bin = shutil.which("deno")
    if not deno_bin:
        cand = Path(sys.executable).parent / "deno.exe"
        if cand.exists():
            deno_bin = str(cand)
    deno_ver = None
    deno_usable = False
    if deno_bin:
        try:
            proc = subprocess.run([deno_bin, "--version"], capture_output=True, text=True, timeout=6, check=False)
            if proc.returncode == 0 and proc.stdout:
                deno_ver = proc.stdout.splitlines()[0].replace("deno ", "").strip()
                deno_usable = True
        except Exception:
            pass

    _emit(
        {
            "ok": True,
            "python": sys.executable,
            "versions": {
                "yt-dlp": _pkg_version("yt-dlp"),
                "yt-dlp-ejs": _pkg_version("yt-dlp-ejs"),
                "curl-cffi": _pkg_version("curl-cffi"),
                "gallery-dl": _pkg_version("gallery-dl"),
                "deno": deno_ver or _pkg_version("deno"),
            },
            "jsRuntime": {
                "name": "deno",
                "path": deno_bin,
                "version": deno_ver,
                "usable": deno_usable,
            },
        }
    )
    return 0


def _read_stdin_json() -> dict[str, Any]:
    raw = sys.stdin.readline()
    if not raw or not raw.strip():
        return {}
    data = json.loads(raw)
    return data if isinstance(data, dict) else {}


def _emit_error(exc: BaseException, url: str) -> int:
    from savekit_service.engines.errors import classify_error
    from savekit_service.engines.ytdlp_engine import AuthRequiredError, extract_domain

    category, msg = classify_error(exc, url)
    payload: dict[str, Any] = {
        "event": "error",
        "category": category,
        "message": msg,
        "requiresAuth": isinstance(exc, AuthRequiredError),
        "authReason": exc.reason if isinstance(exc, AuthRequiredError) else None,
        "domain": exc.domain if isinstance(exc, AuthRequiredError) else (extract_domain(url) if url else None),
    }
    _emit(payload)
    return 1


def _cmd_extract(req: dict[str, Any]) -> int:
    from savekit_service.engines.ytdlp_engine import YtDlpEngine

    url = str(req.get("url") or "")
    cookiefile = Path(req["cookiefile"]) if req.get("cookiefile") else None
    engine = YtDlpEngine(
        ffmpeg_location=req.get("ffmpegLocation"),
        deno_path=req.get("denoPath"),
    )
    try:
        info = engine.extract_info(url, cookiefile=cookiefile)
        _emit({"event": "info", "data": info.model_dump()})
        return 0
    except Exception as exc:
        return _emit_error(exc, url)


def _cmd_items(req: dict[str, Any]) -> int:
    from savekit_service.engines.ytdlp_engine import YtDlpEngine

    url = str(req.get("url") or "")
    cookiefile = Path(req["cookiefile"]) if req.get("cookiefile") else None
    engine = YtDlpEngine(
        ffmpeg_location=req.get("ffmpegLocation"),
        deno_path=req.get("denoPath"),
    )
    try:
        data = engine.extract_items_page(
            url,
            offset=int(req.get("offset") or 0),
            limit=int(req.get("limit") or 50),
            cookiefile=cookiefile,
        )
        _emit({"event": "items", "data": data})
        return 0
    except Exception as exc:
        return _emit_error(exc, url)


def _cmd_download(req: dict[str, Any]) -> int:
    from savekit_service.engines.ytdlp_engine import YtDlpEngine
    from savekit_service.models import DownloadOptions

    url = str(req.get("url") or "")
    options = DownloadOptions.model_validate(req.get("options") or {})
    download_root = Path(req["downloadRoot"])
    filename_template = str(req.get("filenameTemplate") or "{platform}/{uploader}/{date}_{title}.{ext}")
    cookiefile = Path(req["cookiefile"]) if req.get("cookiefile") else None
    archive_path = Path(req["archivePath"]) if req.get("archivePath") else None
    items = req.get("items")
    rate_limit_bps = req.get("rateLimitBps")
    profile_delay_sec = float(req.get("profileDelaySec") or 0.0)

    def _progress_cb(data: dict[str, Any]) -> None:
        ev_type = "postprocess" if data.get("stage") == "processing" else "progress"
        _emit({"event": ev_type, "data": data})

    engine = YtDlpEngine(
        ffmpeg_location=req.get("ffmpegLocation"),
        deno_path=req.get("denoPath"),
    )
    try:
        result = engine.download(
            url,
            options=options,
            download_root=download_root,
            filename_template=filename_template,
            progress_cb=_progress_cb,
            cancel_event=threading.Event(),
            pause_event=threading.Event(),
            cookiefile=cookiefile,
            archive_path=archive_path,
            items=items,
            rate_limit_bps=rate_limit_bps,
            profile_delay_sec=profile_delay_sec,
        )
        _emit({"event": "result", "data": result})
        return 0
    except Exception as exc:
        return _emit_error(exc, url)


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    if not args:
        _emit({"event": "error", "category": "unknown", "message": "Komut belirtilmedi (selftest|extract|items|download)."})
        return 2
    cmd = args[0]
    if cmd == "selftest":
        return _cmd_selftest()
    req = _read_stdin_json()
    if cmd == "extract":
        return _cmd_extract(req)
    if cmd == "items":
        return _cmd_items(req)
    if cmd == "download":
        return _cmd_download(req)
    _emit({"event": "error", "category": "unknown", "message": f"Bilinmeyen işçi komutu: {cmd}"})
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
