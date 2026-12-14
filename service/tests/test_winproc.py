from __future__ import annotations

import subprocess
import sys

import pytest

from savekit_service import winproc


@pytest.mark.skipif(sys.platform != "win32", reason="Windows only")
def test_children_get_no_window_flag_when_patched():
    seen: dict[str, int] = {}
    real_init = subprocess.Popen.__init__

    def spy(self, *args, **kwargs):
        seen["flags"] = kwargs.get("creationflags", 0)
        raise RuntimeError("stop before spawning")

    subprocess.Popen.__init__ = spy  # the patch wraps whatever __init__ is current
    try:
        assert winproc.hide_child_consoles(force=True)
        with pytest.raises(RuntimeError):
            subprocess.run(["ffmpeg", "-version"])
        assert seen["flags"] & winproc.CREATE_NO_WINDOW
        # An explicit new console is respected.
        with pytest.raises(RuntimeError):
            subprocess.Popen(["cmd"], creationflags=subprocess.CREATE_NEW_CONSOLE)
        assert not seen["flags"] & winproc.CREATE_NO_WINDOW
    finally:
        winproc.restore_child_consoles()
        subprocess.Popen.__init__ = real_init


def test_ffmpeg_version_is_cached(tmp_path, monkeypatch):
    from savekit_service.engines.ffmpeg_manager import FFmpegManager

    fm = FFmpegManager(tmp_path)
    exe = tmp_path / "ffmpeg.exe"
    exe.write_bytes(b"x")
    monkeypatch.setattr(fm, "ffmpeg_path", lambda: exe)
    calls: list[int] = []
    monkeypatch.setattr(fm, "_probe_version", lambda fp: calls.append(1) or "7.1")
    assert fm.get_version() == "7.1"
    assert fm.get_version() == "7.1"
    assert len(calls) == 1
