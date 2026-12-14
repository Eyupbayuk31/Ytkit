from __future__ import annotations

from pathlib import Path

from savekit_service import panel_window


def test_prefers_edge_app_window_with_own_profile(tmp_path: Path, monkeypatch):
    launched: list[list[str]] = []
    monkeypatch.setattr(
        panel_window,
        "detect_browsers",
        lambda: [
            {"id": "chrome", "name": "Google Chrome", "path": r"C:\Chrome\chrome.exe"},
            {"id": "edge", "name": "Microsoft Edge", "path": r"C:\Edge\msedge.exe"},
        ],
    )
    monkeypatch.setattr(panel_window.subprocess, "Popen", lambda args, **kw: launched.append(args))
    monkeypatch.setattr(panel_window.webbrowser, "open", lambda url: (_ for _ in ()).throw(AssertionError("tab")))

    mode = panel_window.open_panel_window("http://127.0.0.1:48721/?token=t", tmp_path)

    assert mode == "app"
    cmd = launched[0]
    assert cmd[0] == r"C:\Edge\msedge.exe"
    assert "--app=http://127.0.0.1:48721/?token=t" in cmd
    assert f"--user-data-dir={tmp_path / 'panel-window'}" in cmd
    assert (tmp_path / "panel-window").is_dir()


def test_falls_back_to_browser_tab_without_chromium(tmp_path: Path, monkeypatch):
    opened: list[str] = []
    monkeypatch.setattr(panel_window, "detect_browsers", lambda: [])
    monkeypatch.setattr(panel_window.webbrowser, "open", lambda url: opened.append(url))
    assert panel_window.open_panel_window("http://127.0.0.1:1/", tmp_path) == "tab"
    assert opened == ["http://127.0.0.1:1/"]
