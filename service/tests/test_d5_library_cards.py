"""D5: what the library cards need (totals, covers, opening files, hover previews)."""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from savekit_service.app import create_app
from savekit_service.config import ServiceConfig


@pytest.fixture()
def lib(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    root = tmp_path / "dl"
    root.mkdir()
    monkeypatch.setenv("SAVEKIT_DOWNLOAD_DIR", str(root))
    app = create_app(ServiceConfig(data_dir=tmp_path / "data"))
    client = TestClient(app, headers={"X-SaveKit-Token": app.state.config.token})
    with client:
        yield client, app, root


def _add(app: Any, path: Path, **over: Any) -> dict[str, Any]:
    path.write_bytes(path.name.encode() * 50)
    item = app.state.library.index_file(path, probe=False)
    if over:
        app.state.db.update_library_item(item["id"], **over)
    return item


def test_pages_have_a_total_and_never_repeat_an_item(lib) -> None:
    client, app, root = lib
    for i in range(7):
        _add(app, root / f"clip{i}.mp4")
    _add(app, root / "song.mp3")
    # Same second for all of them: only the tie-break keeps pages apart.
    with app.state.db._connect() as conn:
        conn.execute("UPDATE library_items SET added_at = '2026-12-25T10:00:00+00:00'")
        conn.commit()

    pages = [client.get("/api/library", params={"type": "video", "limit": 3, "offset": o}).json() for o in (0, 3, 6)]
    assert [p["count"] for p in pages] == [3, 3, 1]
    assert {p["total"] for p in pages} == {7}
    assert len({it["id"] for p in pages for it in p["items"]}) == 7


def test_item_knows_its_cover_and_whether_the_file_is_there(lib) -> None:
    client, app, root = lib
    job = app.state.db.create_job(
        job_id="job_x", url="https://example.com/a", platform="youtube", options={}, title="A",
        thumbnail_url="https://example.com/cover.jpg",
    )  # fmt: skip
    f = root / "a.mp4"
    f.write_bytes(b"x" * 90)
    app.state.library.index_file(f, job=job, probe=False)

    item = client.get("/api/library").json()["items"][0]
    assert (item["thumbnailUrl"], item["fileExists"]) == ("https://example.com/cover.jpg", True)
    f.unlink()
    assert client.get("/api/library").json()["items"][0]["fileExists"] is False


def test_open_and_reveal_stay_inside_the_download_folder(lib, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app, root = lib
    calls: list[tuple[str, str]] = []
    monkeypatch.setattr("savekit_service.shell_open.open_default", lambda p: calls.append(("open", p.name)))
    monkeypatch.setattr("savekit_service.shell_open.reveal", lambda p: calls.append(("reveal", p.name)))
    inside = _add(app, root / "a.mp4")
    outside = _add(app, tmp_path / "secret.mp4")

    assert client.post(f"/api/library/{inside['id']}/open").status_code == 200
    assert client.post(f"/api/library/{inside['id']}/open", json={"reveal": True}).status_code == 200
    assert client.post(f"/api/library/{outside['id']}/open").status_code == 403
    (root / "a.mp4").unlink()
    assert client.post(f"/api/library/{inside['id']}/open").status_code == 404
    assert calls == [("open", "a.mp4"), ("reveal", "a.mp4")]


def test_preview_is_cached_and_a_failed_render_leaves_nothing(lib, monkeypatch: pytest.MonkeyPatch) -> None:
    client, app, root = lib
    video, song = _add(app, root / "a.mp4"), _add(app, root / "b.mp3")
    library = app.state.library
    fake_ffmpeg = root.parent / "ffmpeg.exe"
    monkeypatch.setattr(library.ffmpeg, "ffmpeg_path", lambda: fake_ffmpeg)
    runs: list[int] = []

    def run(cmd: list[str], **_: Any) -> subprocess.CompletedProcess[bytes]:
        runs.append(1)
        Path(cmd[-1]).write_bytes(b"clip")
        return subprocess.CompletedProcess(cmd, code["rc"], b"", b"")

    code = {"rc": 1}
    monkeypatch.setattr("savekit_service.library.subprocess.run", run)
    assert client.get(f"/api/library/{video['id']}/preview").status_code == 404
    assert list(library.thumbs_dir.iterdir()) == []

    code["rc"] = 0
    for _ in range(2):
        res = client.get(f"/api/library/{video['id']}/preview")
        assert (res.status_code, res.headers["content-type"], res.content) == (200, "video/mp4", b"clip")
    assert len(runs) == 2  # one failure, one render; the second request came from disk
    assert client.get(f"/api/library/{song['id']}/preview").status_code == 404

    client.delete(f"/api/library/{video['id']}")
    assert list(library.thumbs_dir.iterdir()) == []


def _downloaded(app: Any, root: Path, job_id: str, names: list[str], *, duration: float | None, **options: Any) -> list[dict[str, Any]]:
    """Files written by one finished job of the same online video."""
    db = app.state.db
    db.create_job(job_id=job_id, url="https://example.com/v", platform="youtube", options=options, title="V")
    paths = [root / n for n in names]
    for p in paths:
        p.write_bytes(p.name.encode() * 50)
    db.update_job(job_id, status="completed", mediaId="v1", duration=duration, outputFiles=[str(p) for p in paths])
    return [app.state.library.index_file(p, job=db.get_job(job_id), probe=False) for p in paths]


def test_only_real_copies_count_as_duplicates(lib) -> None:
    client, app, root = lib
    first = _downloaded(app, root, "job_1", ["a.mp4"], duration=60)[0]
    again = _downloaded(app, root, "job_2", ["b.mp4"], duration=60.4)[0]
    # Same media id, yet none of these is a copy: song, cuts, album, chapters.
    _downloaded(app, root, "job_3", ["song.mp3"], duration=60)
    _downloaded(app, root, "job_4", ["cut1.mp4"], duration=60, mode="clip", clipStart=0, clipEnd=60)
    _downloaded(app, root, "job_5", ["p1.jpg", "p2.jpg", "p3.jpg"], duration=None)
    _downloaded(app, root, "job_6", ["part1.mp4", "part2.mp4"], duration=60)

    groups = client.get("/api/library/duplicates").json()["groups"]
    assert [g["reason"] for g in groups] == ["same_media_id"]
    assert {it["id"] for it in groups[0]["items"]} == {first["id"], again["id"]}


def test_between_equal_copies_the_downloaded_one_stays(lib) -> None:
    client, app, root = lib
    known = _downloaded(app, root, "job_1", ["a.mp4"], duration=60)[0]
    copy = root / "a - kopya.mp4"
    copy.write_bytes((root / "a.mp4").read_bytes())
    app.state.library.index_file(copy, probe=False)
    (group,) = client.get("/api/library/duplicates").json()["groups"]
    assert group["reason"] == "same_content_hash"
    assert group["recommendedKeepId"] == known["id"]


def test_activity_days_follow_the_local_calendar(lib) -> None:
    from datetime import datetime, timedelta, timezone

    client, app, root = lib
    _downloaded(app, root, "job_1", ["a.mp4"], duration=60)
    # Half past midnight here can still be yesterday in UTC.
    early = datetime.now().astimezone().replace(hour=0, minute=30, second=0, microsecond=0) - timedelta(days=2)
    with app.state.db._connect() as conn:
        conn.execute("UPDATE jobs SET completed_at = ?", (early.astimezone(timezone.utc).isoformat(),))
        conn.commit()
    days = client.get("/api/stats/activity", params={"range": "7d"}).json()["days"]
    assert [d["day"] for d in days] == [early.date().isoformat()]
