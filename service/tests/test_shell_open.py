from __future__ import annotations

import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from savekit_service import shell_open
from savekit_service.app import create_app
from savekit_service.config import ServiceConfig


def test_select_command_quotes_only_the_path():
    p = Path(r"C:\Users\x\Downloads\SaveKit\youtube\Güldür Güldür\2019_Show 205.Bölüm - Hancı.mp4")
    cmd = shell_open.explorer_select_command(p)
    # explorer needs /select,"path" - a fully quoted "/select,path" makes it open Documents.
    assert cmd == f'explorer.exe /select,"{p}"'
    assert subprocess.list2cmdline(["explorer.exe", f"/select,{p}"]).split(" ", 1)[1].startswith('"/select,')


def test_open_default_refuses_non_media(tmp_path: Path):
    exe = tmp_path / "video.mp4.exe"
    exe.write_bytes(b"MZ")
    with pytest.raises(PermissionError):
        shell_open.open_default(exe)
    assert shell_open.is_media(tmp_path / "a.MKV")


@pytest.fixture()
def env(tmp_path: Path, monkeypatch):
    dl = tmp_path / "dl"
    dl.mkdir()
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(dl))
    cfg = ServiceConfig(data_dir=tmp_path / "data", port=48797)
    app = create_app(cfg)
    calls: list[tuple[str, Path]] = []
    monkeypatch.setattr(shell_open, "reveal", lambda p: calls.append(("reveal", p)))
    monkeypatch.setattr(shell_open, "open_default", lambda p: calls.append(("open", p)))
    with TestClient(app) as c:
        db = app.state.db if hasattr(app.state, "db") else None
        yield c, cfg, dl, calls, app


def _job(app, dl: Path, **fields):
    db = app.state.jobs.db
    root = Path(db.get_settings().downloadDir)
    db.create_job(job_id="j1", url="https://www.youtube.com/watch?v=x", platform="youtube", title="t", options={})
    db.update_job("j1", status="completed", **{k: (str(v) if isinstance(v, Path) else v) for k, v in fields.items()})
    return root


def test_open_folder_and_play_completed_video(env):
    c, cfg, dl, calls, app = env
    root = Path(app.state.jobs.db.get_settings().downloadDir)
    video = root / "youtube" / "Güldür Güldür" / "Show 205.Bölüm - Bahtsız Hancı.mp4"
    video.parent.mkdir(parents=True)
    video.write_bytes(b"x")
    _job(app, dl, outputPath=video, outputFiles=[str(video)])
    auth = {"X-SaveKit-Token": cfg.token}

    assert c.post("/api/open-folder", json={"jobId": "j1"}, headers=auth).status_code == 200
    assert c.post("/api/open-file", json={"jobId": "j1"}, headers=auth).status_code == 200
    assert calls == [("reveal", video.resolve()), ("open", video.resolve())]


def test_play_refuses_missing_and_outside_files(env, tmp_path):
    c, cfg, dl, calls, app = env
    auth = {"X-SaveKit-Token": cfg.token}
    root = Path(app.state.jobs.db.get_settings().downloadDir)
    gone = root / "youtube" / "gone.mp4"
    gone.parent.mkdir(parents=True, exist_ok=True)
    _job(app, dl, outputPath=gone)
    assert c.post("/api/open-file", json={"jobId": "j1"}, headers=auth).status_code == 404
    # Folder still opens when the file was deleted but its folder is there.
    assert c.post("/api/open-folder", json={"jobId": "j1"}, headers=auth).status_code == 200
    assert calls == [("reveal", gone.parent.resolve())]

    outside = tmp_path / "elsewhere.mp4"
    outside.write_bytes(b"x")
    app.state.jobs.db.update_job("j1", outputPath=str(outside))
    assert c.post("/api/open-file", json={"jobId": "j1"}, headers=auth).status_code == 403
