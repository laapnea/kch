"""SQLite schema, connections, row converters and read queries (SPEC §3).

Writes happen only through the processor's single writer connection (or the
offline CLI with the server stopped). Reads use short-lived connections: WAL
means readers never block the writer and always see a consistent snapshot.
"""

from __future__ import annotations

import json
import os
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from collections.abc import Iterator

from . import domain

SCHEMA_VERSION = 2

_PRAGMAS = (
    "PRAGMA journal_mode=WAL",
    "PRAGMA synchronous=NORMAL",
    "PRAGMA foreign_keys=ON",
    "PRAGMA busy_timeout=5000",
)

SCHEMA_V1 = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, num INTEGER NOT NULL UNIQUE, title TEXT NOT NULL,
  stream TEXT, jira TEXT, type TEXT, status TEXT, owner TEXT, priority TEXT,
  start_date TEXT, end_date TEXT, deadline TEXT, depends_on TEXT, progress TEXT, comment TEXT,
  archived INTEGER NOT NULL DEFAULT 0, rank REAL NOT NULL,
  created_at TEXT NOT NULL, created_by TEXT, updated_at TEXT NOT NULL, updated_by TEXT,
  closed_at TEXT, version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS dict_items (
  kind TEXT NOT NULL, value TEXT NOT NULL, color TEXT, sort_order REAL NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, final INTEGER NOT NULL DEFAULT 0, extra TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (kind, value));
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, actor TEXT, type TEXT NOT NULL,
  entity_id TEXT, version INTEGER, payload TEXT NOT NULL, cmd_id TEXT UNIQUE, result TEXT);
CREATE INDEX IF NOT EXISTS events_entity ON events(entity_id, seq);
CREATE INDEX IF NOT EXISTS tasks_rank ON tasks(rank);
"""

# MIGRATIONS[n] upgrades schema n -> n+1 (a new database is created as v1 and migrated too).
MIGRATIONS: dict[int, str] = {
    # v2: the conflicts of a `partial` task.update, so a retry of the same cmd_id
    # (response lost) gets them back with its `duplicate` answer
    1: "ALTER TABLE events ADD COLUMN conflicts TEXT",
}

# The database holds all the team's data: created owner-only (0600) whatever the
# umask; SQLite gives its -wal/-shm/-journal files the same mode as the database.
DB_FILE_MODE = 0o600

TASK_COLUMNS = domain.TASK_FIELDS  # identical order to the JSON shape
_TASK_SELECT = "SELECT " + ", ".join(TASK_COLUMNS) + " FROM tasks"
_DICT_SELECT = "SELECT kind, value, color, sort_order, active, final, extra FROM dict_items"
_EVENT_SELECT = "SELECT seq, ts, actor, type, entity_id, version, cmd_id, payload FROM events"


def dumps(obj: Any) -> str:
    """Compact JSON. allow_nan=False: NaN/Infinity are not JSON — refusing them
    here means such a value can never be committed (the write transaction
    rolls back) and so can never poison bootstrap, the event log or SSE."""
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


# ─── connections ─────────────────────────────────────────────────────────────

def connect(path: str | Path, *, readonly: bool = False) -> sqlite3.Connection:
    """Open a connection in autocommit mode (explicit BEGIN/COMMIT by callers).

    check_same_thread=False: the writer connection is owned by one dedicated
    executor thread; read connections are short-lived and used by one caller.
    """
    conn = sqlite3.connect(str(path), isolation_level=None, check_same_thread=False, timeout=5.0)
    conn.row_factory = sqlite3.Row
    if readonly:
        # journal_mode is persistent in the file (set by the writer); readers
        # only need the timeout and a guard against accidental writes.
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("PRAGMA query_only=1")
    else:
        for pragma in _PRAGMAS:
            conn.execute(pragma)
    return conn


@contextmanager
def read_conn(path: str | Path) -> Iterator[sqlite3.Connection]:
    conn = connect(path, readonly=True)
    try:
        yield conn
    finally:
        conn.close()


@contextmanager
def read_tx(path: str | Path) -> Iterator[sqlite3.Connection]:
    """One read transaction = one consistent WAL snapshot."""
    conn = connect(path, readonly=True)
    try:
        conn.execute("BEGIN")
        try:
            yield conn
        finally:
            conn.execute("COMMIT")
    finally:
        conn.close()


@contextmanager
def write_tx(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")


# ─── schema / init ───────────────────────────────────────────────────────────

def ensure_private_file(path: str | Path) -> None:
    """Create the database file with DB_FILE_MODE before SQLite does (it would
    use 0644 & ~umask); an existing file loses any permission for "others"
    (0644 → 0640; group bits are left alone — e.g. a backup group)."""
    if str(path) == ":memory:" or str(path).startswith("file:"):
        return
    p = Path(path)
    try:
        fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_EXCL, DB_FILE_MODE)
    except FileExistsError:
        try:
            mode = p.stat().st_mode & 0o777
            if mode & 0o007:
                os.chmod(p, mode & ~0o007)
        except OSError:  # pragma: no cover - not ours / exotic file systems
            pass
        return
    except OSError:  # pragma: no cover - read-only dir etc.: sqlite reports it
        return
    os.close(fd)  # an empty file is a valid empty database


def init_db(path: str | Path, *, seed_dicts: bool = True) -> None:
    """Create schema (idempotent), run migrations, seed default dicts if empty."""
    ensure_private_file(path)
    conn = connect(path)
    try:
        with write_tx(conn):
            # executescript() would COMMIT implicitly — run statements one by one
            for stmt in SCHEMA_V1.split(";"):
                if stmt.strip():
                    conn.execute(stmt)
            ver = get_meta(conn, "schema_version")
            if ver is None:  # new database: the tables above are v1 — migrate from there
                set_meta(conn, "schema_version", "1")
                ver = "1"
            v = int(ver)
            while v < SCHEMA_VERSION:
                for stmt in MIGRATIONS[v].split(";"):
                    if stmt.strip():
                        conn.execute(stmt)
                v += 1
                set_meta(conn, "schema_version", str(v))
            if get_meta(conn, "next_task_num") is None:
                mx = conn.execute("SELECT COALESCE(MAX(num), 0) FROM tasks").fetchone()[0]
                set_meta(conn, "next_task_num", str(int(mx) + 1))
            if get_meta(conn, "last_import_seq") is None:
                set_meta(conn, "last_import_seq", str(last_import_seq(conn)))
            if seed_dicts and conn.execute("SELECT COUNT(*) FROM dict_items").fetchone()[0] == 0:
                for items in domain.default_dicts().values():
                    for item in items:
                        insert_dict_item(conn, item)
    finally:
        conn.close()


def get_meta(conn: sqlite3.Connection, key: str) -> str | None:
    row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row[0] if row else None


def set_meta(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        (key, value),
    )


# ─── row converters ──────────────────────────────────────────────────────────

def task_from_row(row: sqlite3.Row | tuple) -> dict:
    t = dict(zip(TASK_COLUMNS, tuple(row), strict=True))
    t["archived"] = bool(t["archived"])
    t["rank"] = float(t["rank"])
    return t


def dict_item_from_row(row: sqlite3.Row | tuple) -> dict:
    kind, value, color, sort_order, active, final, extra = tuple(row)
    try:
        extra_obj = json.loads(extra) if extra else {}
    except ValueError:
        extra_obj = {}
    return {
        "kind": kind, "value": value, "color": color, "sort_order": float(sort_order),
        "active": bool(active), "final": bool(final),
        "extra": extra_obj if isinstance(extra_obj, dict) else {},
    }


def event_from_row(row: sqlite3.Row | tuple) -> dict:
    seq, ts, actor, typ, entity_id, version, cmd_id, payload = tuple(row)
    return {
        "seq": seq, "ts": ts, "actor": actor, "type": typ, "entity_id": entity_id,
        "version": version, "cmd_id": cmd_id, "payload": json.loads(payload),
    }


# ─── task queries ────────────────────────────────────────────────────────────

def get_task(conn: sqlite3.Connection, task_id: str) -> dict | None:
    row = conn.execute(_TASK_SELECT + " WHERE id=?", (task_id,)).fetchone()
    return task_from_row(row) if row else None


def list_tasks(conn: sqlite3.Connection) -> list[dict]:
    return [task_from_row(r) for r in conn.execute(_TASK_SELECT + " ORDER BY rank, num")]


def count_tasks(conn: sqlite3.Connection) -> int:
    return int(conn.execute("SELECT COUNT(*) FROM tasks").fetchone()[0])


def insert_task(conn: sqlite3.Connection, task: dict) -> None:
    cols = ", ".join(TASK_COLUMNS)
    marks = ", ".join("?" for _ in TASK_COLUMNS)
    values = [task.get(c) for c in TASK_COLUMNS]
    values[TASK_COLUMNS.index("archived")] = 1 if task.get("archived") else 0
    conn.execute(f"INSERT INTO tasks ({cols}) VALUES ({marks})", values)


def update_task_columns(conn: sqlite3.Connection, task_id: str, values: dict) -> None:
    if not values:
        return
    sets = ", ".join(f"{k}=?" for k in values)
    params = [(1 if v else 0) if k == "archived" else v for k, v in values.items()]
    conn.execute(f"UPDATE tasks SET {sets} WHERE id=?", (*params, task_id))


# ─── dictionary queries ──────────────────────────────────────────────────────

def list_dicts(conn: sqlite3.Connection) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {k: [] for k in domain.KINDS}
    for row in conn.execute(_DICT_SELECT + " ORDER BY kind, sort_order, value"):
        item = dict_item_from_row(row)
        out.setdefault(item["kind"], []).append(item)
    return out


def list_dict_kind(conn: sqlite3.Connection, kind: str) -> list[dict]:
    return [dict_item_from_row(r) for r in
            conn.execute(_DICT_SELECT + " WHERE kind=? ORDER BY sort_order, value", (kind,))]


def get_dict_item(conn: sqlite3.Connection, kind: str, value: str) -> dict | None:
    row = conn.execute(_DICT_SELECT + " WHERE kind=? AND value=?", (kind, value)).fetchone()
    return dict_item_from_row(row) if row else None


def dict_value_sets(conn: sqlite3.Connection) -> dict[str, set[str]]:
    out: dict[str, set[str]] = {k: set() for k in domain.KINDS}
    for kind, value in conn.execute("SELECT kind, value FROM dict_items"):
        out.setdefault(kind, set()).add(value)
    return out


def final_statuses(conn: sqlite3.Connection) -> set[str]:
    return {r[0] for r in conn.execute("SELECT value FROM dict_items WHERE kind='status' AND final=1")}


def insert_dict_item(conn: sqlite3.Connection, item: dict) -> None:
    conn.execute(
        "INSERT INTO dict_items(kind, value, color, sort_order, active, final, extra) VALUES(?,?,?,?,?,?,?)",
        (item["kind"], item["value"], item.get("color"), float(item.get("sort_order") or 0),
         1 if item.get("active", True) else 0, 1 if item.get("final") else 0,
         dumps(item.get("extra") or {})),
    )


def save_dict_item(conn: sqlite3.Connection, item: dict) -> None:
    conn.execute(
        "UPDATE dict_items SET color=?, sort_order=?, active=?, final=?, extra=? WHERE kind=? AND value=?",
        (item.get("color"), float(item["sort_order"]), 1 if item["active"] else 0,
         1 if item["final"] else 0, dumps(item.get("extra") or {}), item["kind"], item["value"]),
    )


# ─── events ──────────────────────────────────────────────────────────────────

def max_seq(conn: sqlite3.Connection) -> int:
    return int(conn.execute("SELECT COALESCE(MAX(seq), 0) FROM events").fetchone()[0])


def insert_event(conn: sqlite3.Connection, *, ts: str, actor: str | None, type: str,
                 entity_id: str | None, version: int | None, payload: dict,
                 cmd_id: str | None, result: str | None, conflicts: list | None = None) -> dict:
    """Append one event. `conflicts` (of a `partial` result) is stored beside
    the event — not in its payload, which every client receives."""
    cur = conn.execute(
        "INSERT INTO events(ts, actor, type, entity_id, version, payload, cmd_id, result, conflicts) "
        "VALUES(?,?,?,?,?,?,?,?,?)",
        (ts, actor, type, entity_id, version, dumps(payload), cmd_id, result,
         dumps(conflicts) if conflicts else None),
    )
    return {"seq": cur.lastrowid, "ts": ts, "actor": actor, "type": type, "entity_id": entity_id,
            "version": version, "cmd_id": cmd_id, "payload": payload}


def event_by_cmd_id(conn: sqlite3.Connection, cmd_id: str) -> tuple[dict, str | None, list] | None:
    """(event, result, conflicts) of the command `cmd_id`, or None."""
    row = conn.execute(
        "SELECT seq, ts, actor, type, entity_id, version, cmd_id, payload, result, conflicts "
        "FROM events WHERE cmd_id=?",
        (cmd_id,),
    ).fetchone()
    if not row:
        return None
    conflicts: Any = []
    if row[9]:
        try:
            conflicts = json.loads(row[9])
        except ValueError:  # pragma: no cover - written by dumps()
            conflicts = []
    return event_from_row(tuple(row)[:8]), row[8], conflicts if isinstance(conflicts, list) else []


def events_since(conn: sqlite3.Connection, since: int, limit: int) -> list[dict]:
    return [event_from_row(r) for r in
            conn.execute(_EVENT_SELECT + " WHERE seq > ? ORDER BY seq LIMIT ?", (since, limit))]


def events_before(conn: sqlite3.Connection, before: int | None, limit: int) -> list[dict]:
    if before is None:
        rows = conn.execute(_EVENT_SELECT + " ORDER BY seq DESC LIMIT ?", (limit,))
    else:
        rows = conn.execute(_EVENT_SELECT + " WHERE seq < ? ORDER BY seq DESC LIMIT ?", (before, limit))
    return [event_from_row(r) for r in rows]


def last_import_seq(conn: sqlite3.Connection) -> int:
    """seq of the latest import.done (0 if none). import.replace recreates every
    task at version 1, so older events of an id belong to a previous incarnation."""
    v = get_meta(conn, "last_import_seq")
    if v is not None:
        return int(v)
    return int(conn.execute(
        "SELECT COALESCE(MAX(seq), 0) FROM events WHERE type='import.done'").fetchone()[0])


def import_base_num(conn: sqlite3.Connection) -> int | None:
    """First task number the tracker allocated after the latest import (the ids
    from `import_next_num` on were given out by the tracker, not by the sheet);
    None if the database was never imported into. Databases imported before
    this meta key existed: the smallest number created by the tracker since the
    import, else the current next_task_num."""
    v = get_meta(conn, "import_next_num")
    if v is not None:
        return int(v)
    after = last_import_seq(conn)
    if after <= 0:
        return None
    nums = [domain.task_num_from_id(r[0]) for r in conn.execute(
        "SELECT entity_id FROM events WHERE type='task.created' AND seq>?", (after,))]
    nums = [n for n in nums if n is not None]
    if nums:
        return min(nums)
    return int(get_meta(conn, "next_task_num") or 1)


def last_field_changes(conn: sqlite3.Connection, task_id: str,
                       fields: list[str]) -> dict[str, tuple[str | None, str]]:
    """{field: (actor, ts)} of the newest `task.updated` event of the task's
    CURRENT incarnation whose payload.changes contains that field. Fields not
    changed since the task was created / imported are absent from the result.
    `fields` must be task field names (they are used in a JSON path)."""
    after = last_import_seq(conn)
    out: dict[str, tuple[str | None, str]] = {}
    try:
        for f in dict.fromkeys(fields):
            if f not in domain.TASK_FIELDS:
                raise ValueError(f"not a task field: {f!r}")
            row = conn.execute(
                "SELECT actor, ts FROM events WHERE entity_id=? AND type='task.updated' AND seq>? "
                "AND json_type(payload, ?) IS NOT NULL ORDER BY seq DESC LIMIT 1",
                (task_id, after, f"$.changes.{f}")).fetchone()
            if row:
                out[f] = (row[0], row[1])
        return out
    except sqlite3.OperationalError:  # SQLite built without JSON1: scan in Python
        out.clear()
        want = set(fields)
        for actor, ts, payload in conn.execute(
                "SELECT actor, ts, payload FROM events WHERE entity_id=? AND type='task.updated' "
                "AND seq>? ORDER BY seq DESC", (task_id, after)):
            changes = (json.loads(payload) or {}).get("changes") or {}
            for f in want & set(changes):
                out[f] = (actor, ts)
            want -= set(changes)
            if not want:
                break
        return out


def task_history(conn: sqlite3.Connection, task_id: str, limit: int = 500) -> list[dict]:
    """task.* events of the CURRENT incarnation of a task, newest first.

    Dict events (entity ids 'kind:value') are never part of a task's history,
    and neither are events from before the last import.replace (an imported
    id may have named an unrelated task before)."""
    return [event_from_row(r) for r in conn.execute(
        _EVENT_SELECT + " WHERE entity_id=? AND type LIKE 'task.%' AND seq > ? ORDER BY seq DESC LIMIT ?",
        (task_id, last_import_seq(conn), limit))]


# ─── snapshot / maintenance ──────────────────────────────────────────────────

def snapshot(path: str | Path) -> tuple[list[dict], dict[str, list[dict]], int]:
    """tasks + dicts + MAX(seq) inside ONE read transaction (consistent)."""
    with read_tx(path) as conn:
        tasks = list_tasks(conn)
        dicts = list_dicts(conn)
        seq = max_seq(conn)
    return tasks, dicts, seq


def bootstrap_snapshot(path: str | Path) -> dict:
    """snapshot() + last_import_seq, all from ONE read transaction."""
    with read_tx(path) as conn:
        return {"tasks": list_tasks(conn), "dicts": list_dicts(conn), "seq": max_seq(conn),
                "last_import_seq": last_import_seq(conn)}


BACKUP_MODE = 0o600  # a backup holds all the team's data: owner-only, whatever the umask


def _create_private(path: Path) -> bool:
    """Atomically create an empty file with BACKUP_MODE; False if it exists."""
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, BACKUP_MODE)
    except FileExistsError:
        return False
    os.close(fd)
    return True


def backup(db_path: str | Path, dest_dir: str | Path, *, keep: int = 30) -> Path:
    """Online backup (sqlite backup API) -> DIR/tracker-YYYYmmdd-HHMMSS.sqlite3
    (mode 0600); prune old ones."""
    dest_dir = Path(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    dest = dest_dir / f"tracker-{stamp}.sqlite3"
    n = 1
    # created empty with 0600 BEFORE sqlite writes a byte (an empty file is a
    # valid empty database; sqlite gives its temporary journal the same mode)
    while not _create_private(dest):
        dest = dest_dir / f"tracker-{stamp}-{n}.sqlite3"
        n += 1
    try:
        src = connect(db_path, readonly=True)
        try:
            dst = sqlite3.connect(str(dest))
            try:
                src.backup(dst)
            finally:
                dst.close()
        finally:
            src.close()
        os.chmod(dest, BACKUP_MODE)
    except BaseException:
        dest.unlink(missing_ok=True)  # no half-written backup left behind
        raise
    if keep and keep > 0:
        backups = sorted(dest_dir.glob("tracker-*.sqlite3"),
                         key=lambda p: (p.stat().st_mtime_ns, p.name), reverse=True)
        for old in backups[keep:]:
            try:
                old.unlink()
            except OSError:
                pass
    return dest


def integrity_check(path: str | Path) -> list[str]:
    with read_conn(path) as conn:
        return [r[0] for r in conn.execute("PRAGMA integrity_check")]


def check_report(path: str | Path) -> dict:
    """Integrity + data-quality report used by `python -m kch_tracker check`."""
    integrity = integrity_check(path)
    with read_tx(path) as conn:
        tasks = list_tasks(conn)
        values = dict_value_sets(conn)
        finals = final_statuses(conn)
        next_num = int(get_meta(conn, "next_task_num") or 1)
        seq = max_seq(conn)
    dangling: list[dict] = []
    for t in tasks:
        for field, kind in domain.DICT_FIELDS.items():
            v = t.get(field)
            if v is not None and v not in values.get(kind, set()):
                dangling.append({"task_id": t["id"], "field": field, "value": v})
    max_num = max((t["num"] for t in tasks), default=0)
    problems: list[str] = []
    if integrity != ["ok"]:
        problems.append("integrity_check: " + "; ".join(integrity))
    if dangling:
        problems.append(f"{len(dangling)} ссылок на отсутствующие значения справочников")
    if next_num <= max_num:
        problems.append(f"meta.next_task_num={next_num} <= max(num)={max_num}")
    no_closed = [t["id"] for t in tasks if t["status"] in finals and not t["closed_at"]]
    return {
        "ok": not problems,
        "integrity": integrity,
        "tasks": len(tasks),
        "seq": seq,
        "next_task_num": next_num,
        "dangling": dangling,
        "final_without_closed_at": no_closed,
        "problems": problems,
    }
