# -*- mode: python ; coding: utf-8 -*-
from pathlib import Path

ROOT = Path(SPECPATH).resolve().parent
SERVICE_DIR = ROOT / "service"
DASHBOARD_DIST = ROOT / "dashboard" / "dist"

datas = []
if DASHBOARD_DIST.exists():
    datas.append((str(DASHBOARD_DIST), "savekit_service/dashboard_dist"))

a = Analysis(
    [str(SERVICE_DIR / "savekit_service" / "main.py")],
    pathex=[str(SERVICE_DIR)],
    binaries=[],
    datas=datas,
    hiddenimports=[
        "uvicorn.logging",
        "uvicorn.loops.auto",
        "uvicorn.protocols.http.auto",
        "uvicorn.protocols.websockets.auto",
        "uvicorn.lifespan.on",
        "yt_dlp",
        "yt_dlp_ejs",
        "gallery_dl",
        "curl_cffi",
        "pystray._win32",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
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
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name="SaveKitService",
)
