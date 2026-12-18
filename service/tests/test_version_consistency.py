from __future__ import annotations

import importlib.util
from pathlib import Path


def _load_bump_module():
    root = Path(__file__).resolve().parents[2]
    script_path = root / "scripts" / "bump_version.py"
    spec = importlib.util.spec_from_file_location("bump_version", script_path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, root


def test_all_project_manifests_share_same_version() -> None:
    mod, root = _load_bump_module()
    versions = mod.read_versions(root)
    assert len(versions) == 7
    unique = set(versions.values())
    assert len(unique) == 1, f"Sürüm uyumsuzluğu: {versions}"
    ver = next(iter(unique))
    assert mod.SEMVER_RE.match(ver), f"Geçersiz semver: {ver}"
