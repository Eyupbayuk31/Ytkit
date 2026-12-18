"""Local CLI tool (`savekit`) talking to the loopback SaveKit service (F22.1)."""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from .config import ServiceConfig


def _api_call(
    cfg: ServiceConfig,
    method: str,
    path: str,
    payload: dict[str, Any] | None = None,
    *,
    opener: Any = None,
) -> dict[str, Any]:
    url = f"http://127.0.0.1:{cfg.port}{path}"
    headers = {"X-SaveKit-Token": cfg.token}
    data: bytes | None = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, method=method, data=data, headers=headers)
    open_fn = opener or urllib.request.urlopen
    try:
        with open_fn(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        try:
            detail = json.loads(body).get("detail", body)
        except Exception:
            detail = body
        raise RuntimeError(f"API hatası ({exc.code}): {detail}") from exc
    except Exception as exc:
        raise RuntimeError(f"SaveKit servisine bağlanılamadı (127.0.0.1:{cfg.port}): {exc}") from exc


def build_cli_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="savekit", description="SaveKit yerel medya indirici komut satırı aracı")
    parser.add_argument("--port", type=int, default=None, help="Servis portu (varsayılan config.json)")
    sub = parser.add_subparsers(dest="command", required=True)

    p_add = sub.add_parser("add", help="Yeni indirme ekle")
    p_add.add_argument("url", help="İndirilecek URL")
    p_add.add_argument("--audio", action="store_true", help="Yalnızca ses (MP3) olarak indir")
    p_add.add_argument("--quality", default="best", help="Video kalitesi (ör. 1080p, best)")
    p_add.add_argument("--preset", default=None, help="Hazır ayar adı")

    p_list = sub.add_parser("list", help="Kuyruktaki işleri listele")
    p_list.add_argument("--status", default="active", help="Durum filtresi (active, all, completed, failed)")

    for name, help_txt in (("pause", "İşi duraklat"), ("resume", "İşi devam ettir"), ("cancel", "İşi iptal et")):
        p_act = sub.add_parser(name, help=help_txt)
        p_act.add_argument("job_id", help="İş kimliği")

    p_imp = sub.add_parser("import", help="Metin dosyasındaki URL listesini toplu kuyruğa ekle")
    p_imp.add_argument("file", help="URL listesi dosya yolu")

    sub.add_parser("status", help="Servis sağlık ve kuyruk özetini göster")
    return parser


def run_cli(argv: list[str] | None = None, *, config: ServiceConfig | None = None, opener: Any = None) -> int:
    parser = build_cli_parser()
    args = parser.parse_args(argv)
    cfg = config or ServiceConfig(port=args.port)

    try:
        if args.command == "status":
            res = _api_call(cfg, "GET", "/api/health", opener=opener)
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0

        if args.command == "add":
            options: dict[str, Any] = {
                "mode": "audio" if args.audio else "video",
                "quality": args.quality,
            }
            payload: dict[str, Any] = {"url": args.url, "options": options, "source": "cli"}
            if args.preset:
                payload["preset"] = args.preset
            res = _api_call(cfg, "POST", "/api/download", payload, opener=opener)
            job = res.get("job") or {}
            print(f"Kuyruğa eklendi: {job.get('id', '?')} ({job.get('status', 'queued')})")
            return 0

        if args.command == "list":
            res = _api_call(cfg, "GET", f"/api/jobs?status={args.status}", opener=opener)
            for job in res.get("jobs") or []:
                print(f"{job.get('id')} | {job.get('status')} | {job.get('progress', 0)}% | {job.get('title') or job.get('url')}")
            return 0

        if args.command in ("pause", "resume", "cancel"):
            res = _api_call(cfg, "POST", f"/api/jobs/{args.job_id}/{args.command}", {}, opener=opener)
            job = res.get("job") or {}
            print(f"{args.command}: {job.get('id', args.job_id)} -> {job.get('status', 'ok')}")
            return 0

        if args.command == "import":
            p = Path(args.file)
            if not p.exists():
                print(f"Dosya bulunamadı: {p}", file=sys.stderr)
                return 1
            text = p.read_text(encoding="utf-8", errors="replace")
            res = _api_call(cfg, "POST", "/api/download/batch", {"text": text, "source": "cli"}, opener=opener)
            print(f"Eklendi: {len(res.get('created') or [])}, Atlandı: {len(res.get('skipped') or [])}")
            return 0
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    return 0


def main() -> None:
    raise SystemExit(run_cli())
