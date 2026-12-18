#!/usr/bin/env python3
"""Single-source version synchronizer & checker for SaveKit (F33.1).

Usage:
    python scripts/bump_version.py 0.2.0
    python scripts/bump_version.py --check
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")


def read_versions(root: Path = ROOT) -> dict[str, str]:
    versions: dict[str, str] = {}

    # 1. service/pyproject.toml
    pyproject = (root / "service" / "pyproject.toml").read_text(encoding="utf-8")
    m = re.search(r'(?m)^version\s*=\s*"([^"]+)"', pyproject)
    versions["service/pyproject.toml"] = m.group(1) if m else ""

    # 2. service/savekit_service/__init__.py
    init_py = (root / "service" / "savekit_service" / "__init__.py").read_text(encoding="utf-8")
    m = re.search(r'__version__\s*=\s*"([^"]+)"', init_py)
    versions["service/savekit_service/__init__.py"] = m.group(1) if m else ""

    # 3. installer/savekit.iss
    iss = (root / "installer" / "savekit.iss").read_text(encoding="utf-8")
    m = re.search(r'#define\s+MyAppVersion\s+"([^"]+)"', iss)
    versions["installer/savekit.iss"] = m.group(1) if m else ""

    # 4. installer/version_info.txt
    ver_info = (root / "installer" / "version_info.txt").read_text(encoding="utf-8")
    m_fv = re.search(r"StringStruct\('FileVersion',\s*'([^']+)'\)", ver_info)
    m_pv = re.search(r"StringStruct\('ProductVersion',\s*'([^']+)'\)", ver_info)
    m_tuple = re.search(r"filevers=\((\d+),\s*(\d+),\s*(\d+),\s*0\)", ver_info)
    tuple_ver = f"{m_tuple.group(1)}.{m_tuple.group(2)}.{m_tuple.group(3)}" if m_tuple else ""
    if m_fv and m_pv and m_fv.group(1) == m_pv.group(1) == tuple_ver:
        versions["installer/version_info.txt"] = m_fv.group(1)
    else:
        versions["installer/version_info.txt"] = f"mismatch(fv={m_fv.group(1) if m_fv else ''},pv={m_pv.group(1) if m_pv else ''},tuple={tuple_ver})"

    # 5. extension/wxt.config.ts
    wxt = (root / "extension" / "wxt.config.ts").read_text(encoding="utf-8")
    m = re.search(r"version:\s*['\"]([^'\"]+)['\"]", wxt)
    versions["extension/wxt.config.ts"] = m.group(1) if m else ""

    # 6. extension/package.json
    ext_pkg = json.loads((root / "extension" / "package.json").read_text(encoding="utf-8"))
    versions["extension/package.json"] = str(ext_pkg.get("version") or "")

    # 7. dashboard/package.json
    dash_pkg = json.loads((root / "dashboard" / "package.json").read_text(encoding="utf-8"))
    versions["dashboard/package.json"] = str(dash_pkg.get("version") or "")

    return versions


def bump_version(new_version: str, root: Path = ROOT) -> None:
    m = SEMVER_RE.match(new_version.strip())
    if not m:
        raise ValueError(f"Geçersiz sürüm biçimi (x.y.z bekleniyor): {new_version}")
    major, minor, patch = int(m.group(1)), int(m.group(2)), int(m.group(3))
    ver = f"{major}.{minor}.{patch}"

    # 1. service/pyproject.toml
    p = root / "service" / "pyproject.toml"
    p.write_text(
        re.sub(r'(?m)^version\s*=\s*"[^"]+"', f'version = "{ver}"', p.read_text(encoding="utf-8"), count=1),
        encoding="utf-8",
    )

    # 2. service/savekit_service/__init__.py
    p = root / "service" / "savekit_service" / "__init__.py"
    p.write_text(
        re.sub(r'__version__\s*=\s*"[^"]+"', f'__version__ = "{ver}"', p.read_text(encoding="utf-8"), count=1),
        encoding="utf-8",
    )

    # 3. installer/savekit.iss
    p = root / "installer" / "savekit.iss"
    p.write_text(
        re.sub(r'#define\s+MyAppVersion\s+"[^"]+"', f'#define MyAppVersion "{ver}"', p.read_text(encoding="utf-8"), count=1),
        encoding="utf-8",
    )

    # 4. installer/version_info.txt
    p = root / "installer" / "version_info.txt"
    txt = p.read_text(encoding="utf-8")
    txt = re.sub(r"filevers=\(\d+,\s*\d+,\s*\d+,\s*0\)", f"filevers=({major}, {minor}, {patch}, 0)", txt)
    txt = re.sub(r"prodvers=\(\d+,\s*\d+,\s*\d+,\s*0\)", f"prodvers=({major}, {minor}, {patch}, 0)", txt)
    txt = re.sub(r"StringStruct\('FileVersion',\s*'[^']+'\)", f"StringStruct('FileVersion', '{ver}')", txt)
    txt = re.sub(r"StringStruct\('ProductVersion',\s*'[^']+'\)", f"StringStruct('ProductVersion', '{ver}')", txt)
    p.write_text(txt, encoding="utf-8")

    # 5. extension/wxt.config.ts
    p = root / "extension" / "wxt.config.ts"
    p.write_text(
        re.sub(r"version:\s*['\"][^'\"]+['\"]", f"version: '{ver}'", p.read_text(encoding="utf-8"), count=1),
        encoding="utf-8",
    )

    # 6. extension/package.json & 7. dashboard/package.json
    for rel in ("extension/package.json", "dashboard/package.json"):
        p = root / rel
        data = json.loads(p.read_text(encoding="utf-8"))
        data["version"] = ver
        p.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Synchronize or verify SaveKit version across all manifests.")
    parser.add_argument("version", nargs="?", help="New semantic version (e.g. 0.2.0)")
    parser.add_argument("--check", action="store_true", help="Verify all version files match")
    args = parser.parse_args(argv)

    if args.check:
        versions = read_versions()
        unique = set(versions.values())
        if len(unique) == 1 and next(iter(unique)):
            print(f"OK: tüm dosyalar aynı sürümde ({next(iter(unique))})")
            return 0
        print("HATA: sürüm uyumsuzluğu tespit edildi:", file=sys.stderr)
        for path, val in versions.items():
            print(f"  {path}: {val}", file=sys.stderr)
        return 1

    if not args.version:
        parser.error("Yeni sürüm numarası (ör. 0.2.0) veya --check belirtin.")

    bump_version(args.version)
    print(f"Sürüm güncellendi: {args.version}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
