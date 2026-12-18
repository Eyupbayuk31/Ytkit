"""Safe file removal to the OS Recycle Bin / Trash — never permanent unlink (F14.8).

Security invariant: only files strictly inside `allowed_root` (the configured download directory)
may ever be trashed. Paths outside raise PermissionError.
"""

from __future__ import annotations

import logging
import os
import shutil
import sys
from pathlib import Path

logger = logging.getLogger("savekit.trash")


def ensure_inside_root(path: Path, allowed_root: Path) -> Path:
    root = allowed_root.expanduser().resolve()
    target = path.expanduser().resolve()
    try:
        target.relative_to(root)
    except ValueError as exc:
        raise PermissionError("İndirme klasörü dışındaki dosyalar silinemez.") from exc
    if target == root:
        raise PermissionError("İndirme klasörünün kendisi silinemez.")
    return target


def _win32_recycle(target: Path) -> None:
    if sys.platform != "win32":
        raise OSError("Windows Recycle Bin unavailable")
    import ctypes
    from ctypes import wintypes

    FO_DELETE = 0x0003
    FOF_SILENT = 0x0004
    FOF_NOCONFIRMATION = 0x0010
    FOF_ALLOWUNDO = 0x0040
    FOF_NOERRORUI = 0x0400

    class SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [
            ("hwnd", wintypes.HWND),
            ("wFunc", wintypes.UINT),
            ("pFrom", wintypes.LPCWSTR),
            ("pTo", wintypes.LPCWSTR),
            ("fFlags", ctypes.c_ushort),
            ("fAnyOperationsAborted", wintypes.BOOL),
            ("hNameMappings", ctypes.c_void_p),
            ("lpszProgressTitle", wintypes.LPCWSTR),
        ]

    op = SHFILEOPSTRUCTW()
    op.hwnd = None
    op.wFunc = FO_DELETE
    # pFrom must be double-null terminated
    op.pFrom = str(target) + "\0\0"
    op.pTo = None
    op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT

    res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if res != 0 or op.fAnyOperationsAborted:
        raise OSError(f"Geri Dönüşüm Kutusu'na taşıma başarısız (kod={res}).")


def _move_to_folder_trash(target: Path, trash_dir: Path) -> None:
    trash_dir.mkdir(parents=True, exist_ok=True)
    dest = trash_dir / target.name
    counter = 1
    while dest.exists():
        dest = trash_dir / f"{target.stem}_{counter}{target.suffix}"
        counter += 1
    shutil.move(str(target), str(dest))


def send_to_trash(path: Path, allowed_root: Path) -> bool:
    """Move `path` to OS Recycle Bin (or SAVEKIT_TRASH_DIR in tests). Returns True if moved, False if missing."""
    target = ensure_inside_root(path, allowed_root)
    if not target.exists():
        return False

    override_trash = os.environ.get("SAVEKIT_TRASH_DIR")
    if override_trash:
        _move_to_folder_trash(target, Path(override_trash))
        return True

    if sys.platform == "win32":
        _win32_recycle(target)
        return True

    # Linux / macOS fallback: XDG Trash files directory
    xdg_data = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    _move_to_folder_trash(target, xdg_data / "Trash" / "files")
    return True
