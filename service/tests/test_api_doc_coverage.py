"""Ensure every FastAPI /api/* route is documented in docs/api.md (F13.4)."""

from __future__ import annotations

import os
import re
from pathlib import Path

from fastapi.routing import APIRoute

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig


def _normalize_path(path: str) -> str:
    """Replace path parameter names like {job_id} or {id} with a canonical placeholder."""
    return re.sub(r"\{[^}]+\}", "{param}", path.rstrip("/"))


def test_every_api_route_is_documented_in_api_md(tmp_path: Path):
    os.environ["SAVEKIT_DISABLE_SCHEDULER"] = "1"
    os.environ["SAVEKIT_SKIP_OS_TASKS"] = "1"
    app = create_app(ServiceConfig(data_dir=tmp_path))

    repo_root = Path(__file__).resolve().parents[2]
    api_md = (repo_root / "docs" / "api.md").read_text(encoding="utf-8")

    # Extract all "`METHOD /api/...`" occurrences from docs/api.md
    doc_routes: set[tuple[str, str]] = set()
    for method, path in re.findall(r"`(GET|POST|PUT|PATCH|DELETE)\s+(/api[^\s`?]*)`", api_md):
        doc_routes.add((method.upper(), _normalize_path(path)))

    missing: list[str] = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        if not route.path.startswith("/api/"):
            continue
        norm = _normalize_path(route.path)
        for method in sorted(route.methods or ()):
            if method in ("HEAD", "OPTIONS"):
                continue
            if (method, norm) not in doc_routes:
                missing.append(f"{method} {route.path}")

    assert not missing, f"docs/api.md içinde belgelenmemiş API uç noktaları: {', '.join(missing)}"
