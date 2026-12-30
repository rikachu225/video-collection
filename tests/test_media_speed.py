"""The two backend hot paths: the codec check on every stream request, and the folder scan."""
import importlib
import json
import os

import pytest


@pytest.fixture
def server(tmp_path, monkeypatch):
    data, media = tmp_path / "data", tmp_path / "media"
    data.mkdir()
    (media / "Clips").mkdir(parents=True)
    (media / "Clips" / "a.mp4").write_bytes(b"x" * 2000)
    (data / "config.json").write_text(json.dumps(
        {"mediaPaths": [{"path": str(media), "name": "M"}], "excludedFolders": ["Skip"]}), encoding="utf-8")
    monkeypatch.setenv("VIDCOL_DATA_DIR", str(data))
    import server as s
    s = importlib.reload(s)
    s.media = media
    return s


class FakeProbe:
    """Stands in for the ffprobe process: records calls, answers with one audio codec."""

    def __init__(self, codec="aac", error=None):
        self.codec, self.error, self.calls = codec, error, 0

    def __call__(self, args, **kw):
        assert args[0] == "ffprobe", args
        self.calls += 1
        if self.error:
            raise self.error
        out = json.dumps({"streams": [{"codec_name": self.codec}]})
        return type("R", (), {"returncode": 0, "stdout": out})()


def _seek(server):
    r = server.app.test_client().get("/api/stream/Clips/a.mp4", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and len(r.data) == 100


def test_seeking_a_playable_mp4_probes_it_once(server, monkeypatch):
    probe = FakeProbe()
    monkeypatch.setattr(server._sp, "run", probe)
    for _ in range(5):
        _seek(server)
    assert probe.calls == 1


def test_a_changed_file_is_probed_again(server, monkeypatch):
    probe = FakeProbe()
    monkeypatch.setattr(server._sp, "run", probe)
    _seek(server)
    clip = server.media / "Clips" / "a.mp4"
    clip.write_bytes(b"y" * 3000)
    os.utime(clip, ns=(1, 1))
    _seek(server)
    assert probe.calls == 2


def test_a_failed_probe_is_not_remembered_as_playable(server, monkeypatch):
    clip = server.media / "Clips" / "a.mp4"
    monkeypatch.setattr(server._sp, "run", FakeProbe(error=TimeoutError("busy disk")))
    assert server._needs_remux(clip) is False
    monkeypatch.setattr(server._sp, "run", FakeProbe(codec="opus"))
    assert server._needs_remux(clip) is True


def test_folder_listing_is_unchanged_by_the_faster_scan(server):
    clips = server.media / "Clips"
    for name in ("B.MP4", "c.webm", "notes.txt", ".mp4"):
        (clips / name).write_bytes(b"12345")
    (clips / "folder.mp4").mkdir()                              # a directory, not a video
    for d in ("beta", "Alpha", "Skip", "Empty"):
        (server.media / d).mkdir()
    for d in ("beta", "Alpha", "Skip"):
        (server.media / d / "v.mkv").write_bytes(b"1")
    (server.media / "loose.avi").write_bytes(b"1")

    c = server.app.test_client()
    want = sorted(p.name for p in server.media.iterdir() if p.is_dir() and p.name not in ("Skip", "Empty"))
    want = [p.name for p in sorted(server.media / n for n in want)]
    got = [(f["name"], f["count"]) for f in c.get("/api/folders").get_json()]
    assert got == [("M", 1)] + [(n, 3 if n == "Clips" else 1) for n in want]

    vids = c.get("/api/videos/Clips").get_json()
    assert [v["filename"] for v in vids] == [p.name for p in sorted(clips / n for n in ("a.mp4", "B.MP4", "c.webm"))]
    assert {v["filename"]: (v["size"], v["ext"], v["name"]) for v in vids}["B.MP4"] == (5, ".mp4", "B")


def test_folder_scan_does_not_stat_every_file(server, monkeypatch):
    """Path.is_file() is one disk round trip per file; scandir's listing already knows."""
    for i in range(30):
        (server.media / "Clips" / f"v{i}.mp4").write_bytes(b"1")
    hits = []
    real = type(server.media).is_file
    monkeypatch.setattr(type(server.media), "is_file", lambda self, *a, **k: hits.append(self) or real(self, *a, **k))
    entries = server._source_folder_entries(0, {"path": str(server.media), "name": "M"}, set(), set())
    assert entries[0]["count"] == 31
    assert not hits
