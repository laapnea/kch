"""CLI smoke tests: demo-seed, backup, check (+ import/export via a fake xlsx_io)."""

from __future__ import annotations

import os
import sqlite3
import subprocess
import sys
import types
from pathlib import Path

import pytest

import kch_tracker
from kch_tracker import db
from kch_tracker.__main__ import main

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def data_dir(tmp_path, monkeypatch):
    d = tmp_path / "data"
    monkeypatch.setenv("TRACKER_DATA_DIR", str(d))
    monkeypatch.setenv("TRACKER_SECRET", "cli-secret")
    return d


def test_help_subprocess():
    out = subprocess.run([sys.executable, "-m", "kch_tracker", "--help"], cwd=str(ROOT), capture_output=True,
                         text=True, env=dict(os.environ, PYTHONPATH=str(ROOT)), timeout=30)
    assert out.returncode == 0
    for cmd in ("serve", "import-xlsx", "export-xlsx", "backup", "demo-seed", "check"):
        assert cmd in out.stdout


def test_demo_seed(data_dir, capsys):
    assert main(["demo-seed"]) == 0
    assert "Демо-данные загружены: задач 80" in capsys.readouterr().out
    tasks, dicts, seq = db.snapshot(data_dir / "tracker.sqlite3")
    assert len(tasks) == 80 and seq == 1
    statuses = {t["status"] for t in tasks}
    assert {"Backlog", "In Progress", "Blocked", "Review", "Done", "Cancelled", None} <= statuses
    assert {t["stream"] for t in tasks} >= {it["value"] for it in dicts["stream"]}
    assert {t["owner"] for t in tasks} >= {it["value"] for it in dicts["person"]}
    assert any(t["archived"] for t in tasks) and any(t["depends_on"] for t in tasks)
    assert any((t["jira"] or "").startswith("https://jira.example.local/browse/DEMO-") for t in tasks)
    assert any(t["start_date"] is None and t["end_date"] is None and t["deadline"] is None for t in tasks)
    assert all(t["closed_at"] for t in tasks if t["status"] in ("Done", "Cancelled"))
    assert all(it["extra"].get("era") for it in dicts["person"])
    # refuses to overwrite without --replace
    assert main(["demo-seed"]) == 2
    assert main(["demo-seed", "--replace"]) == 0
    assert db.snapshot(data_dir / "tracker.sqlite3")[2] == 2


def test_backup_and_check(data_dir, tmp_path, capsys):
    assert main(["demo-seed"]) == 0
    bdir = tmp_path / "backups"
    assert main(["backup", str(bdir), "--keep", "2"]) == 0
    files = list(bdir.glob("tracker-*.sqlite3"))
    assert len(files) == 1
    conn = sqlite3.connect(files[0])
    assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0] == 80
    conn.close()
    for _ in range(3):
        assert main(["backup", str(bdir), "--keep", "2"]) == 0
    assert len(list(bdir.glob("tracker-*.sqlite3"))) == 2
    capsys.readouterr()
    assert main(["check"]) == 0
    out = capsys.readouterr().out
    assert "integrity_check: ok" in out and "OK" in out
    # introduce a dangling dict reference behind the app's back
    conn = sqlite3.connect(data_dir / "tracker.sqlite3")
    conn.execute("UPDATE tasks SET stream='Потерянный' WHERE id='T-1'")
    conn.commit()
    conn.close()
    assert main(["check"]) == 1
    out = capsys.readouterr().out
    assert "T-1: stream = 'Потерянный'" in out and "Есть проблемы" in out


def test_check_missing_db(data_dir):
    assert main(["check"]) == 2


@pytest.fixture
def fake_xlsx(monkeypatch):
    mod = types.ModuleType("kch_tracker.xlsx_io")
    written = {}

    def parse_workbook(src, *, tz="Europe/Moscow"):
        return types.SimpleNamespace(
            tasks=[{"id": "T-3", "title": "Из файла", "status": "Done", "rank": 1}], dicts={},
            warnings=["синтетическое предупреждение"],
            drift=[{"task_id": "T-3", "person": "Иван", "field": "status", "backlog": "Done", "sheet": "Review"}],
            summary={"tasks": 1})

    def build_workbook(tasks, dicts, *, today, include_archived=True):
        written["n"] = len(tasks)
        written["include_archived"] = include_archived
        return b"PK-fake"

    mod.parse_workbook, mod.build_workbook = parse_workbook, build_workbook
    monkeypatch.setitem(sys.modules, "kch_tracker.xlsx_io", mod)
    monkeypatch.setattr(kch_tracker, "xlsx_io", mod, raising=False)
    return written


def test_import_export_cli(data_dir, tmp_path, fake_xlsx, capsys):
    src = tmp_path / "in.xlsx"
    src.write_bytes(b"PK")
    assert main(["import-xlsx", str(src), "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "синтетическое предупреждение" in out and "T-3 [Иван] status" in out and "--dry-run" in out
    assert main(["import-xlsx", str(src)]) == 0
    assert [t["id"] for t in db.snapshot(data_dir / "tracker.sqlite3")[0]] == ["T-3"]
    assert main(["import-xlsx", str(src)]) == 2  # has tasks → needs --replace
    assert main(["import-xlsx", str(src), "--replace"]) == 0
    out_file = tmp_path / "out" / "export.xlsx"
    assert main(["export-xlsx", str(out_file), "--no-archived"]) == 0
    assert out_file.read_bytes() == b"PK-fake" and fake_xlsx == {"n": 1, "include_archived": False}
    assert main(["import-xlsx", str(tmp_path / "missing.xlsx")]) == 2


# ─── regressions (adversarial review) ────────────────────────────────────────

def test_import_non_xlsx_is_refused_cleanly(data_dir, tmp_path, capsys):
    """Real xlsx_io: an unreadable workbook is exit 2 with a message, not a traceback."""
    bad = tmp_path / "bad.xlsx"
    bad.write_bytes(b"not a zip")
    assert main(["import-xlsx", str(bad), "--dry-run"]) == 2
    err = capsys.readouterr().err
    assert "Не удалось прочитать файл Excel" in err and "Traceback" not in err


@pytest.mark.parametrize("cmd", [["check"], ["backup", "BACKUPS"], ["export-xlsx", "OUT.xlsx"]])
def test_missing_db_creates_nothing(tmp_path, capsys, cmd):
    d = tmp_path / "nothere"
    argv = ["--data-dir", str(d)] + [str(tmp_path / a) if a.isupper() or a.endswith(".xlsx") else a for a in cmd]
    assert main(argv) == 2
    assert "База не найдена" in capsys.readouterr().err
    assert not d.exists() and not (tmp_path / "BACKUPS").exists() and not (tmp_path / "OUT.xlsx").exists()


def test_bad_timezone_is_refused(data_dir, tmp_path, monkeypatch, capsys):
    assert main(["demo-seed"]) == 0
    monkeypatch.setenv("TRACKER_TZ", "Mars/Base")
    assert main(["export-xlsx", str(tmp_path / "o.xlsx")]) == 2
    assert "TRACKER_TZ" in capsys.readouterr().err


def test_serve_trusts_forwarded_headers_only_from_configured_proxies(data_dir, monkeypatch):
    import uvicorn

    calls = []
    monkeypatch.setattr(uvicorn, "run", lambda app, **kw: calls.append(kw))
    assert main(["serve", "--port", "18089"]) == 0
    assert calls[-1]["forwarded_allow_ips"] == "127.0.0.1" and calls[-1]["proxy_headers"] is True
    monkeypatch.setenv("TRACKER_FORWARDED_ALLOW_IPS", "10.1.2.3")
    main(["serve"])
    assert calls[-1]["forwarded_allow_ips"] == "10.1.2.3"
    main(["serve", "--forwarded-allow-ips", "172.16.0.0/12"])
    assert calls[-1]["forwarded_allow_ips"] == "172.16.0.0/12"
