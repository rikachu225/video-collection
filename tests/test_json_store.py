"""data/*.json survive a crash mid-save.

_save_json used to open the live file with "w" (which empties it) and then write. A crash in
between left a truncated file, _load_json read that as "no data", and the next save made the
loss permanent. Each save now writes a `.bak` copy first, and a damaged file is read from it.
Deliberately no temp-file + rename: installs live in cloud-synced folders, where renaming over
a file the sync client is reading produces "name clash" copies.
"""
import importlib
import json
import subprocess
import threading
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture
def server(tmp_path, monkeypatch):
    monkeypatch.setenv("VIDCOL_DATA_DIR", str(tmp_path))
    import server as s
    return importlib.reload(s)


def test_a_truncated_file_is_read_from_the_last_good_save(server, tmp_path):
    f = tmp_path / "playlists.json"
    server._save_json(f, {"playlists": [{"name": "Keep", "clips": []}]})
    f.write_text('{"playlists": [{"na', encoding="utf-8")       # the crash
    assert server._load_json(f, {"playlists": []})["playlists"][0]["name"] == "Keep"


def test_a_crash_while_writing_the_live_file_loses_nothing(server, tmp_path, monkeypatch):
    f = tmp_path / "theater.json"
    server._save_json(f, {"clips": ["old"]})
    real = server._write_text

    def dies_on_the_live_file(path, text):
        if path == f:
            real(path, text[:5])
            raise OSError("killed")
        real(path, text)

    monkeypatch.setattr(server, "_write_text", dies_on_the_live_file)
    with pytest.raises(OSError):
        server._save_json(f, {"clips": ["new"]})
    monkeypatch.undo()
    assert server._load_json(f, {"clips": []}) == {"clips": ["new"]}


def test_data_that_cannot_be_serialised_leaves_the_file_alone(server, tmp_path):
    f = tmp_path / "theater.json"
    server._save_json(f, {"clips": ["old"]})
    with pytest.raises(TypeError):
        server._save_json(f, {"clips": [object()]})
    assert json.loads(f.read_text(encoding="utf-8")) == {"clips": ["old"]}


def test_a_deleted_file_is_a_reset_not_something_to_restore(server, tmp_path):
    f = tmp_path / "theater.json"
    server._save_json(f, {"clips": ["old"]})
    f.unlink()
    assert server._load_json(f, {"clips": []}) == {"clips": []}


def test_a_reader_never_sees_a_half_written_file(server, tmp_path, monkeypatch):
    f = tmp_path / "theater.json"
    server._save_json(f, {"clips": list(range(5000))})
    # A save looks the backup up once; a load only when the live file was unreadable. So any
    # call beyond one per save is a reader that hit a half-written file and was bailed out.
    real, lookups = server._backup_of, []
    monkeypatch.setattr(server, "_backup_of", lambda p: lookups.append(p) or real(p))
    stop = threading.Event()

    def read():
        while not stop.is_set():
            server._load_json(f, {"clips": []})

    readers = [threading.Thread(target=read) for _ in range(3)]
    [t.start() for t in readers]
    for _ in range(40):
        server._save_json(f, {"clips": list(range(5000))})
    stop.set()
    [t.join() for t in readers]
    assert len(lookups) == 40


def test_deleting_the_config_also_replaces_the_key_in_its_backup(server):
    server._save_config({"geminiApiKey": "old-key", "mediaPaths": []})
    server.CONFIG_FILE.unlink()
    server._load_config()                                       # the next start
    assert "old-key" not in server._backup_of(server.CONFIG_FILE).read_text(encoding="utf-8")


@pytest.mark.parametrize("script", ["install.bat", "install.sh"])
def test_a_fresh_install_deletes_the_backup_copies_too(script):
    """They hold the previous owner's Gemini key and would bring old data back."""
    text = (ROOT / script).read_text(encoding="utf-8").replace("\\", "/")
    assert "data/*.json.bak" in text


def test_backup_copies_are_git_ignored():
    """config.json.bak holds the Gemini key, exactly like config.json."""
    for name in ("config", "theater", "playlists", "folder_layouts", "clip_names"):
        r = subprocess.run(["git", "check-ignore", "-q", f"data/{name}.json.bak"], cwd=ROOT)
        assert r.returncode == 0, f"data/{name}.json.bak would be committed"
