import hmac
import json
import re
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, status
from pydantic import BaseModel

from . import onboarding as onboarding_mod
from .config import ServiceConfig
from .onboarding import OnboardingState
from .ws import ConnectionManager


class ExtensionHelloRequest(BaseModel):
    version: str | None = None
    browser: str | None = None


def _needs_reload(expected: str | None, reported: str | None) -> bool:
    def parts(version: str | None) -> tuple[int, ...]:
        if not version or not re.fullmatch(r"[0-9]{1,5}(?:\.[0-9]{1,5}){0,3}", version):
            return ()
        return tuple(map(int, version.split("."))) + (0,) * (3 - version.count("."))

    target, current = parts(expected), parts(reported)
    return bool(current and target and current < target)


def extension_router(config: ServiceConfig, onboarding: OnboardingState, ws_manager: ConnectionManager) -> APIRouter:
    router = APIRouter(prefix="/api/extension")

    @router.get("/proof")
    async def proof(nonce: str = Query(pattern="^[a-f0-9]{64}$")) -> dict[str, str]:
        message = f"savekit:{config.port}:{nonce}".encode()
        return {"proof": hmac.digest(config.token.encode(), message, "sha256").hex()}

    def _read_installed_extension_version() -> str | None:
        ext_dir = onboarding_mod.find_extension_dir()
        if ext_dir is None:
            return None
        manifest_path = ext_dir / "manifest.json"
        if not manifest_path.exists():
            return None
        try:
            data = json.loads(manifest_path.read_text(encoding="utf-8"))
            ver = data.get("version")
            return str(ver).strip() if ver else None
        except Exception:
            return None

    # ── First-run setup wizard ─────────────────────────────────────────────
    @router.post("/hello")
    async def extension_hello(body: ExtensionHelloRequest, request: Request) -> dict[str, Any]:
        """Unauthenticated on purpose (an unpaired extension has no token): it only records
        that an extension is installed; it returns nothing sensitive and changes no setting."""
        origin = request.headers.get("origin", "")
        if origin and not origin.startswith(("chrome-extension://", "moz-extension://")):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Yalnızca tarayıcı eklentisi.")
        reported_ver = (body.version or "")[:32] or None
        if onboarding.mark_extension_seen(reported_ver, body.browser):
            await ws_manager.broadcast({"type": "onboarding.updated", "extension": True})
        expected_ver = _read_installed_extension_version()
        reload_suggested = _needs_reload(expected_ver, reported_ver)
        if reload_suggested:
            await ws_manager.broadcast(
                {
                    "type": "extension.outdated",
                    "reportedVersion": reported_ver,
                    "expectedVersion": expected_ver,
                }
            )
        return {"ok": True, "expectedVersion": expected_ver, "reloadSuggested": reload_suggested}

    return router
