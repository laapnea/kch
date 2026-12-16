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
    from kch_tracker import xlsx_io as real_xlsx  # the report formatter is pure: keep the real one

    mod = types.ModuleType("kch_tracker.xlsx_io")
    mod.format_import_report = real_xlsx.format_import_report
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
    assert "синтетическое предупреждение" in out and "--dry-run" in out
    # a Russian report (UX review #9): no raw JSON, English field names or Python reprs
    assert "Задач: 1" in out and "T-3 · Иван · Статус: в «Бэклог» «Done», на листе «Review»" in out
    assert "{" not in out and "status" not in out and "'Done'" not in out and "None" not in out
    assert main(["import-xlsx", str(src)]) == 0
    assert [t["id"] for t in db.snapshot(data_dir / "tracker.sqlite3")[0]] == ["T-3"]
    capsys.readouterr()
    assert main(["import-xlsx", str(src)]) == 2  # has tasks → needs --replace
    assert "В базе уже 1 задача." in capsys.readouterr().err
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
    monkeypatch.setenv("TRACKER_PASSWORD", "team-pw")
    assert main(["serve", "--port", "18089"]) == 0
    assert calls[-1]["forwarded_allow_ips"] == "127.0.0.1" and calls[-1]["proxy_headers"] is True
    monkeypatch.setenv("TRACKER_FORWARDED_ALLOW_IPS", "10.1.2.3")
    main(["serve"])
    assert calls[-1]["forwarded_allow_ips"] == "10.1.2.3"
    main(["serve", "--forwarded-allow-ips", "172.16.0.0/12"])
    assert calls[-1]["forwarded_allow_ips"] == "172.16.0.0/12"


def test_serve_refuses_open_production_start(data_dir, monkeypatch, capsys):
    """No TRACKER_PASSWORD and no TRACKER_AUTH_HEADER outside demo mode: anyone who reaches the
    port could log in as anybody (and, with an empty TRACKER_ADMINS, as an admin) → exit code 2
    with a RU explanation, unless TRACKER_ALLOW_OPEN=1 says it is deliberate."""
    import uvicorn

    calls = []
    monkeypatch.setattr(uvicorn, "run", lambda app, **kw: calls.append(kw))
    assert main(["serve"]) == 2 and calls == []
    err = capsys.readouterr().err
    assert "Трекер не запущен" in err and "TRACKER_PASSWORD" in err and "TRACKER_AUTH_HEADER" in err
    assert "TRACKER_ALLOW_OPEN=1" in err and "serve --demo" in err
    monkeypatch.setenv("TRACKER_ALLOW_OPEN", "0")
    assert main(["serve"]) == 2 and calls == []
    # each of these makes the start legitimate
    assert main(["serve", "--demo"]) == 0 and len(calls) == 1
    for key, value in (("TRACKER_ALLOW_OPEN", "1"), ("TRACKER_PASSWORD", "pw"),
                       ("TRACKER_AUTH_HEADER", "X-Remote-User"), ("TRACKER_DEMO", "1")):
        for k in ("TRACKER_ALLOW_OPEN", "TRACKER_PASSWORD", "TRACKER_AUTH_HEADER", "TRACKER_DEMO"):
            monkeypatch.delenv(k, raising=False)
        monkeypatch.setenv(key, value)
        n = len(calls)
        assert main(["serve"]) == 0 and len(calls) == n + 1, key
    monkeypatch.setenv("TRACKER_ALLOW_OPEN", "maybe")
    monkeypatch.delenv("TRACKER_DEMO")
    assert main(["serve"]) == 2  # not a boolean: refused like any bad setting


def test_serve_refusal_real_process_exit_code(tmp_path):
    """The real process: exit code 2 and the explanation on stderr (docker logs / journald)."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("TRACKER_")}
    env.update(TRACKER_DATA_DIR=str(tmp_path / "data"), TRACKER_SECRET="s" * 32, PYTHONPATH=str(ROOT))
    r = subprocess.run([sys.executable, "-m", "kch_tracker", "serve", "--host", "127.0.0.1", "--port", "18189"],
                       cwd=str(ROOT), env=env, capture_output=True, timeout=60)
    assert r.returncode == 2, r.stderr
    err = r.stderr.decode("utf-8")
    assert "TRACKER_PASSWORD" in err and "TRACKER_ALLOW_OPEN=1" in err and "Traceback" not in err


def test_stream_cap_settings_are_validated(data_dir, monkeypatch, capsys):
    from kch_tracker.config import load_settings

    s = load_settings()
    assert (s.max_streams_per_user, s.max_streams) == (20, 1000)
    monkeypatch.setenv("TRACKER_MAX_STREAMS_PER_USER", "3")
    monkeypatch.setenv("TRACKER_MAX_STREAMS", "50")
    s = load_settings()
    assert (s.max_streams_per_user, s.max_streams) == (3, 50)
    monkeypatch.setenv("TRACKER_PASSWORD", "pw")
    for bad in ("0", "-1", "много"):
        monkeypatch.setenv("TRACKER_MAX_STREAMS", bad)
        with pytest.raises(ValueError, match="TRACKER_MAX_STREAMS"):
            load_settings()
        assert main(["serve"]) == 2  # refused before anything starts
        assert "TRACKER_MAX_STREAMS" in capsys.readouterr().err


# ─── hardening ───────────────────────────────────────────────────────────────

def test_serve_configures_app_logging(data_dir, monkeypatch, capsys):
    """The app's own loggers (kch_tracker.*) get a handler under `serve`; level = TRACKER_LOG_LEVEL."""
    import uvicorn

    calls = []
    monkeypatch.setattr(uvicorn, "run", lambda app, **kw: calls.append(kw))
    monkeypatch.setenv("TRACKER_PASSWORD", "team-pw")
    assert main(["serve"]) == 0
    cfg = calls[-1]["log_config"]
    assert calls[-1]["log_level"] == "info"
    app_logger = cfg["loggers"]["kch_tracker"]
    assert app_logger["level"] == "INFO" and app_logger["propagate"] is False
    assert all(h in cfg["handlers"] for h in app_logger["handlers"])
    assert {"uvicorn", "uvicorn.error", "uvicorn.access"} <= set(cfg["loggers"])  # uvicorn's own config kept
    for value, level in (("warning", "WARNING"), ("Debug", "DEBUG"), ("warn", "WARNING"), ("", "INFO")):
        monkeypatch.setenv("TRACKER_LOG_LEVEL", value)
        assert main(["serve"]) == 0
        assert calls[-1]["log_config"]["loggers"]["kch_tracker"]["level"] == level
        assert calls[-1]["log_level"] == level.lower()
    monkeypatch.setenv("TRACKER_LOG_LEVEL", "loud")
    n = len(calls)
    assert main(["serve"]) == 2 and len(calls) == n
    assert "TRACKER_LOG_LEVEL" in capsys.readouterr().err


def test_serve_process_logs_app_lines_without_secrets(tmp_path):
    """Real `python -m kch_tracker serve`: the app's startup lines reach the process output
    (terminal / docker logs / journald); the password, secret and cookies never do."""
    import signal
    import time

    import httpx

    from tests.conftest import free_port

    password, secret = "pw-Секрет-417", "secret-" + "k" * 40
    port = free_port()
    env = {k: v for k, v in os.environ.items() if not k.startswith("TRACKER_")}
    env.update(TRACKER_DATA_DIR=str(tmp_path / "data"), TRACKER_SECRET=secret, TRACKER_PASSWORD=password,
               TRACKER_LOG_LEVEL="info", PYTHONPATH=str(ROOT), PYTHONUNBUFFERED="1")
    proc = subprocess.Popen([sys.executable, "-m", "kch_tracker", "serve", "--host", "127.0.0.1",
                             "--port", str(port)], cwd=str(ROOT), env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    cookie = None
    try:
        base = f"http://127.0.0.1:{port}"
        deadline = time.monotonic() + 20
        while True:
            try:
                if httpx.get(base + "/api/health", timeout=1).status_code == 200:
                    break
            except httpx.HTTPError:
                pass
            assert time.monotonic() < deadline and proc.poll() is None, "server did not start"
            time.sleep(0.1)
        with httpx.Client(base_url=base, timeout=10) as c:
            assert c.post("/api/login", json={"name": "Иван", "password": "wrong"}).status_code == 401
            assert c.post("/api/login", json={"name": "Иван", "password": password}).status_code == 200
            cookie = c.cookies["kch_session"]
            assert c.get("/api/me").status_code == 200
            assert c.post("/api/logout", json={}).status_code == 200
        proc.send_signal(signal.SIGTERM)
        out, _ = proc.communicate(timeout=15)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.communicate()
    text = out.decode("utf-8", "replace")
    assert "kch_tracker.api: КЧ Трекер" in text, text          # the app's own INFO line
    assert "пароль задан" in text and "Application startup complete" in text, text
    for leaked in (password, secret, cookie, cookie.split(".")[-1]):
        assert leaked not in text, leaked


def test_backup_files_are_private(data_dir, tmp_path):
    assert main(["demo-seed"]) == 0
    old = os.umask(0o022)  # a permissive umask must not leak the backup
    try:
        bdir = tmp_path / "backups"
        assert main(["backup", str(bdir)]) == 0
        assert main(["backup", str(bdir)]) == 0  # same second → suffixed name, also private
        files = sorted(bdir.glob("tracker-*.sqlite3"))
        assert len(files) == 2
        for f in files:
            assert (f.stat().st_mode & 0o777) == 0o600, oct(f.stat().st_mode)
        assert not list(bdir.glob("*-journal"))
    finally:
        os.umask(old)


def test_failed_backup_leaves_no_file(tmp_path):
    bad = tmp_path / "not-a-db.sqlite3"
    bad.write_bytes(b"this is not a database" * 100)
    bdir = tmp_path / "b"
    with pytest.raises(sqlite3.DatabaseError):
        db.backup(bad, bdir)
    assert list(bdir.iterdir()) == []


def test_deploy_files_document_settings_and_keep_proxy_trust_safe():
    """Every TRACKER_* setting is in .env.example; docker compose may trust any proxy ("*")
    only while the published port is bound to 127.0.0.1."""
    import re

    config_src = (ROOT / "kch_tracker" / "config.py").read_text(encoding="utf-8")
    env_example = (ROOT / ".env.example").read_text(encoding="utf-8")
    names = set(re.findall(r'"(TRACKER_[A-Z_]+)"', config_src))
    assert {"TRACKER_FORWARDED_ALLOW_IPS", "TRACKER_LOG_LEVEL", "TRACKER_DEV_PAGES"} <= names
    for name in names:
        assert name in env_example, name
        assert name in config_src.split('"""')[1], f"{name} missing from the config.py docstring"
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    live = [ln.split("#", 1)[0] for ln in compose.splitlines() if not ln.lstrip().startswith("#")]
    trust = [ln for ln in live if "TRACKER_FORWARDED_ALLOW_IPS" in ln]
    if any("*" in ln for ln in trust):
        ports = [ln.strip() for ln in live if re.match(r'\s*-\s*"?[\d.:]+:\d+"?\s*$', ln)]
        assert ports and all(p.lstrip('- "').startswith("127.0.0.1:") for p in ports), ports
