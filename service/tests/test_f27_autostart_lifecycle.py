from __future__ import annotations

import json
import sys
import threading
import time
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from savekit_service import autostart
from savekit_service.app import create_app
from savekit_service.config import ServiceConfig, UserSettings
from savekit_service.engines.ytdlp_engine import DownloadCancelledError
from savekit_service.main import build_arg_parser, select_available_port
from savekit_service.tray import format_tray_tooltip


class _FakeWinreg:
    HKEY_CURRENT_USER = 1
    KEY_READ = 2
    KEY_SET_VALUE = 4
    REG_SZ = 1

    def __init__(self) -> None:
        self.store: dict[tuple[str, str], str] = {}

    class _Key:
        def __init__(self, path: str) -> None:
            self.path = path

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def OpenKey(self, hive, path, reserved=0, access=0):
        return self._Key(path)

    def CreateKey(self, hive, path):
        return self._Key(path)

    def QueryValueEx(self, key, name):
        k = (key.path, name)
        if k not in self.store:
            raise FileNotFoundError(name)
        return self.store[k], self.REG_SZ

    def SetValueEx(self, key, name, reserved, typ, value):
        self.store[(key.path, name)] = value

    def DeleteValue(self, key, name):
        k = (key.path, name)
        if k not in self.store:
            raise FileNotFoundError(name)
        del self.store[k]


def test_run_key_read_write_delete_and_reconcile(monkeypatch):
    fake = _FakeWinreg()
    monkeypatch.setattr(autostart, "_get_winreg", lambda: fake)
    monkeypatch.setattr(autostart, "_query_legacy_task", lambda: False)
    monkeypatch.setattr(autostart, "_delete_legacy_task", lambda: None)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.delenv("SAVEKIT_SKIP_OS_TASKS", raising=False)

    assert autostart.read_run_key() is None
    assert autostart.is_autostart_enabled() is False

    # Case 1: setting=True, missing -> writes Run key
    st1 = autostart.reconcile_autostart(UserSettings(autoStart=True))
    assert st1["registered"] is True
    assert st1["mechanism"] == "run_key"
    assert st1["pathOk"] is True
    assert "--startup-delay 20" in (st1["command"] or "")
    assert "--background" in (st1["command"] or "")

    # Case 2: setting=True, stale/wrong exe path -> rewrites to current exe
    autostart.write_run_key('"C:\\NonExistentOldDir\\SaveKitService.exe" --tray')
    st2 = autostart.reconcile_autostart(UserSettings(autoStart=True))
    assert st2["pathOk"] is True
    assert "NonExistentOldDir" not in (st2["command"] or "")

    # Case 3: setting=False, registered -> deletes Run key
    st3 = autostart.reconcile_autostart(UserSettings(autoStart=False))
    assert st3["registered"] is False
    assert autostart.read_run_key() is None

    # Case 4: setting=False, already unregistered -> stays unregistered
    st4 = autostart.reconcile_autostart(UserSettings(autoStart=False))
    assert st4["registered"] is False


def test_task_scheduler_xml_has_battery_and_timeout_protections():
    xml = autostart.build_task_xml('"C:\\App\\SaveKitService.exe" --tray --background', delay_seconds=20, user_id="Eyup")
    assert "<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>" in xml
    assert "<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>" in xml
    assert "<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>" in xml
    assert "<MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>" in xml
    assert "<RestartOnFailure>" in xml
    assert "<Delay>PT20S</Delay>" in xml
    assert "<UserId>Eyup</UserId>" in xml


def test_startup_delay_cli_arg_and_port_fallback():
    parser = build_arg_parser()
    args = parser.parse_args(["--tray", "--background", "--startup-delay", "15"])
    assert args.tray is True
    assert args.background is True
    assert args.startup_delay == 15.0

    # Preferred port free -> ok
    assert select_available_port(48721, is_free_fn=lambda p: p == 48721, probe_savekit_fn=lambda p: False) == (48721, "ok")

    # 48721 busy by another app, 48722 free -> fallback
    assert select_available_port(
        48721,
        is_free_fn=lambda p: p == 48722,
        probe_savekit_fn=lambda p: False,
    ) == (48722, "fallback")

    # 48721 already running SaveKit -> already_running
    assert select_available_port(
        48721,
        is_free_fn=lambda p: False,
        probe_savekit_fn=lambda p: p == 48721,
    ) == (48721, "already_running")

    # Entire range busy -> exhausted
    assert select_available_port(
        48721,
        is_free_fn=lambda p: False,
        probe_savekit_fn=lambda p: False,
    ) == (None, "exhausted")


def test_install_prefs_applied_and_deleted_on_startup(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    prefs = data_dir / "install_prefs.json"
    prefs.write_text(json.dumps({"autoStart": False}), encoding="utf-8")

    cfg = ServiceConfig(data_dir=data_dir)
    app = create_app(cfg)
    with TestClient(app) as c:
        headers = {"X-SaveKit-Token": cfg.token}
        s = c.get("/api/settings", headers=headers).json()["settings"]
        assert s["autoStart"] is False
        assert not prefs.exists()

        svc = c.get("/api/service/status", headers=headers)
        assert svc.status_code == 200
        body = svc.json()
        assert body["service"] == "savekit"
        assert body["port"] == cfg.port
        assert "autostart" in body and body["autostart"]["setting"] is False


def test_graceful_shutdown_pauses_running_jobs_and_triggers_exit_callback(tmp_path: Path, monkeypatch):
    dl_dir = tmp_path / "dl"
    dl_dir.mkdir()
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl_dir))
    monkeypatch.setenv("SAVEKIT_MIN_FREE_BYTES", "0")
    monkeypatch.setenv("SAVEKIT_DISABLE_SCHEDULER", "1")
    monkeypatch.setenv("SAVEKIT_SKIP_OS_TASKS", "1")

    cfg = ServiceConfig(data_dir=tmp_path / "data")
    app = create_app(cfg)
    headers = {"X-SaveKit-Token": cfg.token}

    started = threading.Event()
    exit_called = threading.Event()
    app.state.shutdown_callback = exit_called.set

    def slow_runner(**kw):
        started.set()
        if kw["cancel_event"].wait(5):
            raise DownloadCancelledError("shutdown")
        return {"engine": "mock", "title": "t", "files": [], "outputPath": None}

    app.state.jobs.engine_runner = slow_runner

    with TestClient(app) as c:
        jid = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=shut1"}).json()["job"]["id"]
        assert started.wait(3)

        resp = c.post("/api/service/shutdown", headers=headers)
        assert resp.status_code == 200
        assert resp.json()["pausedJobs"] >= 1

        # New downloads rejected during shutdown
        rej = c.post("/api/download", headers=headers, json={"url": "https://www.youtube.com/watch?v=shut2"})
        assert rej.status_code == 503

        time.sleep(0.25)
        assert exit_called.is_set()
        assert app.state.db.get_job(jid)["status"] == "paused"


def test_tray_tooltip_formatting():
    assert format_tray_tooltip(0, 0.0) == "SaveKit: boşta"
    assert format_tray_tooltip(2, 3.4 * 1024 * 1024) == "SaveKit: 2 iniyor · 3,4 MB/sn"
    assert format_tray_tooltip(1, 512 * 1024) == "SaveKit: 1 iniyor · 512 KB/sn"
    assert format_tray_tooltip(2, 0.0, paused=True) == "SaveKit: duraklatıldı (2 iş)"
    assert SimpleNamespace(ok=True).ok


def test_legacy_task_query_cache(monkeypatch):
    calls = []

    def run(command, **kwargs):
        calls.append(command[1])
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(autostart.sys, "platform", "win32")
    monkeypatch.setattr(autostart.subprocess, "run", run)
    autostart._query_legacy_task.cache_clear()
    try:
        assert autostart._query_legacy_task()
        assert autostart._query_legacy_task()
        autostart._delete_legacy_task()
        assert autostart._query_legacy_task()
        assert calls == ["/Query", "/Delete", "/Query"]
    finally:
        autostart._query_legacy_task.cache_clear()
