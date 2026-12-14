from __future__ import annotations

from pathlib import Path
from xml.dom import minidom

from savekit_service import notifications as n


def _job(tmp_path: Path, name: str, title: str, platform: str = "youtube") -> dict:
    f = tmp_path / name
    f.write_bytes(b"x" * 2048)
    return {"title": title, "platform": platform, "uploader": "jawed", "outputPath": str(f), "outputFiles": [str(f)]}


def test_single_completion_xml_is_rich_and_valid(tmp_path: Path):
    xml = n.build_completed_xml([_job(tmp_path, "zoo.mp4", "Me at the <zoo> & 'friends'")], tmp_path)
    doc = minidom.parseString(xml)  # well-formed despite <, &, '
    texts = [t.firstChild.data for t in doc.getElementsByTagName("text") if t.firstChild]
    assert texts[0] == "İndirme tamamlandı"
    assert texts[1] == "Me at the <zoo> & 'friends'"
    assert texts[2] == "YouTube · 2 KB · jawed"
    labels = [a.getAttribute("content") for a in doc.getElementsByTagName("action")]
    assert labels == ["Dosyayı aç", "Klasörü göster"]
    assert doc.documentElement.getAttribute("launch").startswith("file:///")


def test_image_download_gets_hero_preview(tmp_path: Path):
    xml = n.build_completed_xml([_job(tmp_path, "p.jpg", "Post", "instagram")], tmp_path)
    assert 'placement="hero"' in xml


def test_burst_is_grouped_into_one_toast(tmp_path: Path):
    sent: list[str] = []
    notifier = n.DownloadNotifier(get_mode=lambda: "completed", get_download_root=lambda: tmp_path, sender=sent.append, window_sec=60)
    for i in range(3):
        notifier.completed(_job(tmp_path, f"{i}.mp4", f"Klip {i}", "tiktok"))
    notifier.flush_now()
    assert len(sent) == 1
    assert "3 indirme tamamlandı" in sent[0]
    assert "ve 1 tane daha" in sent[0]


def test_modes_off_and_failures(tmp_path: Path):
    sent: list[str] = []
    mode = {"v": "off"}
    notifier = n.DownloadNotifier(get_mode=lambda: mode["v"], get_download_root=lambda: tmp_path, sender=sent.append, window_sec=60)
    notifier.completed(_job(tmp_path, "a.mp4", "A"))
    notifier.flush_now()
    notifier.failed({"title": "B", "platform": "x", "error": "boom"})
    assert sent == []
    mode["v"] = "completed"
    notifier.failed({"title": "B", "platform": "x", "error": "boom"})
    assert sent == []  # failures only in "all"
    mode["v"] = "all"
    notifier.failed({"title": "B", "platform": "x", "error": "AUTH_REQUIRED:x.com:login:..."})
    assert len(sent) == 1 and "oturum istiyor" in sent[0]


def test_send_toast_is_noop_in_tests(monkeypatch):
    called: list[object] = []
    monkeypatch.setattr(n.subprocess, "Popen", lambda *a, **k: called.append(a))
    n.send_toast("<toast/>")
    assert called == []


def test_completed_toast_skipped_while_panel_is_focused(tmp_path: Path):
    sent: list[str] = []
    focused = {"v": True}
    notifier = n.DownloadNotifier(
        get_mode=lambda: "completed", get_download_root=lambda: tmp_path, sender=sent.append, window_sec=60,
        is_panel_focused=lambda: focused["v"],
    )
    notifier.completed(_job(tmp_path, "a.mp4", "A"))
    notifier.flush_now()
    assert sent == []
    focused["v"] = False
    notifier.completed(_job(tmp_path, "b.mp4", "B"))
    notifier.flush_now()
    assert len(sent) == 1
