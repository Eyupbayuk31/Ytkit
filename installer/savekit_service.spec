# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path

ROOT = Path(SPECPATH).resolve().parent
SERVICE_DIR = ROOT / "service"
DASHBOARD_DIST = ROOT / "dashboard" / "dist"
FIRST_RUN_HTML = ROOT / "installer" / "first_run.html"
WORKER_DIR = SERVICE_DIR / "savekit_worker"
VERSION_FILE = ROOT / "installer" / "version_info.txt"

datas = []
if DASHBOARD_DIST.exists():
    datas.append((str(DASHBOARD_DIST), "savekit_service/dashboard_dist"))
if FIRST_RUN_HTML.exists():
    datas.append((str(FIRST_RUN_HTML), "installer"))
if WORKER_DIR.exists():
    datas.append((str(WORKER_DIR / "*.py"), "worker-src/savekit_worker"))

a = Analysis(
    [str(SERVICE_DIR / "savekit_launcher.pyw")],
    pathex=[str(SERVICE_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=[
        "uvicorn.logging",
        "uvicorn.loops.auto",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.lifespan.on",
        "pystray._win32",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "yt_dlp",
        "yt_dlp_ejs",
        "gallery_dl",
        "curl_cffi",
    ],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="SaveKitService",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    version=str(VERSION_FILE) if VERSION_FILE.exists() else None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="SaveKitService",
)
