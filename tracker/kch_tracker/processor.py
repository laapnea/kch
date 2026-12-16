"""Command processing — THE CORE (SPEC §4).

Concurrency model ("нужна асинхронная обработка событий, чтобы много людей могло
одновременно работать"):

    HTTP handlers ──submit()──► asyncio.Queue(maxsize=10_000) ──► ONE worker coroutine
                                   (QueueFull → 503)                  │
                                                                      ▼
                               dedicated 1-thread executor + ONE writer sqlite3 connection
                               BEGIN IMMEDIATE → handler → INSERT event → COMMIT (per command)
                                                                      │
                               hub.publish(event)  ◄──────────────────┘  (after COMMIT)
                               future.set_result(response)              (after publish)

* All writes are serialized through one connection, so there are no lost
  updates, `events.seq` is gapless and monotonic, and task ids are allocated
  atomically from `meta.next_task_num`.
* `task.update` uses field-level CAS: per field, current == from → apply;
  current == to → skip (idempotent); otherwise conflict (unless `force`).
  Non-overlapping concurrent edits of one task therefore merge automatically.
* Idempotency: `events.cmd_id` is UNIQUE; a re-sent command that already
  produced an event returns result "duplicate" with the stored event.
* The worker drains up to BATCH_MAX already-queued commands per executor hop
  (each still in its own BEGIN IMMEDIATE … COMMIT) — this only amortizes the
  thread hand-off; semantics are identical to one-by-one processing.

The command handlers are plain functions over a sqlite3 connection so the
offline CLI (server stopped) can reuse them via `run_offline`.
"""

from __future__ import annotations

import asyncio
import logging
import math
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date, datetime, time as dtime
from typing import Any
from collections.abc import Callable, Mapping
from zoneinfo import ZoneInfo

from . import db, domain
from .config import Settings
from .domain import ValidationError

log = logging.getLogger("kch_tracker.processor")

QUEUE_MAXSIZE = 10_000
BATCH_MAX = 64

INTERNAL_KINDS = ("import.replace",)


# ─── errors ──────────────────────────────────────────────────────────────────

class CommandError(Exception):
    """An error that maps to an HTTP status + SPEC error body."""

    def __init__(self, status: int, error: str, message: str, details: dict | None = None,
                 *, headers: dict[str, str] | None = None):
        super().__init__(message)
        self.status = status
        self.error = error
        self.message = message
        self.details = details or {}
        self.headers = headers or None  # extra response headers (e.g. Retry-After on 429)

    def body(self) -> dict:
        return {"ok": False, "error": self.error, "message": self.message, "details": self.details}

    def __repr__(self) -> str:  # pragma: no cover
        return f"CommandError({self.status}, {self.error!r}, {self.message!r}, {self.details!r})"


def malformed(message: str, **details: Any) -> CommandError:
    return CommandError(400, "malformed", message, details)


def validation(details: dict[str, str]) -> CommandError:
    return CommandError(422, "validation", "Проверьте значения полей", details)


def not_found(message: str, **details: Any) -> CommandError:
    return CommandError(404, "not_found", message, details)


# ─── envelope ────────────────────────────────────────────────────────────────

def validate_envelope(cmd: Any, is_admin: bool) -> str:
    """Cheap checks done BEFORE enqueueing: shape (400) and permissions (403)."""
    if not isinstance(cmd, dict):
        raise malformed("Команда должна быть JSON-объектом")
    cmd_id = cmd.get("cmd_id")
    if not isinstance(cmd_id, str) or not cmd_id.strip() or len(cmd_id) > domain.CMD_ID_MAX:
        raise malformed(f"cmd_id обязателен (строка до {domain.CMD_ID_MAX} символов)")
    ctype = cmd.get("type")
    if ctype not in domain.COMMAND_TYPES:
        raise malformed("Неизвестный тип команды", type=str(ctype)[:64])
    if ctype in domain.ADMIN_COMMANDS and not is_admin:
        raise CommandError(403, "forbidden", "Действие доступно только администраторам")
    return ctype


# ─── helpers ─────────────────────────────────────────────────────────────────

def _response(result: str, *, event: dict | None = None, task: dict | None = None,
              conflicts: list | None = None, **extra: Any) -> dict:
    out = {
        "ok": True, "result": result,
        "seq": event["seq"] if event else None,
        "event": event, "task": task, "conflicts": conflicts or [],
    }
    out.update(extra)
    return out


def _closed_at(old_status: str | None, new_status: str | None, old_closed: str | None,
               finals: set[str], now: str) -> str | None:
    if new_status in finals:
        if old_closed and old_status in finals:
            return old_closed  # Done → Cancelled keeps the original close time
        return now
    return None


@dataclass(frozen=True)
class Context:
    """Server settings a command handler may need (pure data, no I/O)."""
    admins: frozenset[str] = frozenset()


def lockout(message: str, **details: Any) -> CommandError:
    return CommandError(409, "lockout", message, details)


def _guard_person_change(conn: sqlite3.Connection, ctx: Context, actor: str, value: str, *,
                         rename_to: str | None = None) -> None:
    """Refuse a person deactivation / delete / rename that would lock people out.

    Login and every session need an ACTIVE person, so we refuse: taking
    yourself out (a rename of yourself is fine — you just log in under the
    new name), leaving no active person at all, and leaving none of the
    TRACKER_ADMINS names active (when that list is configured).
    """
    active = {it["value"] for it in db.list_dict_kind(conn, "person") if it["active"]}
    if value not in active:
        return  # an inactive person can't log in anyway: nothing changes
    after = active - {value}
    if rename_to is not None:
        after.add(rename_to)
    elif value == actor:
        raise lockout("Нельзя отключить или удалить самого себя — попросите другого администратора",
                      kind="person", value=value)
    if not after:
        raise lockout("Должен остаться хотя бы один активный участник", kind="person", value=value)
    if ctx.admins and (active & ctx.admins) and not (after & ctx.admins):
        raise lockout("Не останется ни одного активного администратора из TRACKER_ADMINS "
                      "(сначала добавьте нужное имя в TRACKER_ADMINS)", kind="person", value=value)


def _allocate_num(conn: sqlite3.Connection) -> int:
    num = int(db.get_meta(conn, "next_task_num") or 1)
    while conn.execute("SELECT 1 FROM tasks WHERE num=? OR id=?", (num, f"T-{num}")).fetchone():
        num += 1
    db.set_meta(conn, "next_task_num", str(num + 1))
    return num


# ─── task commands ───────────────────────────────────────────────────────────

def _task_create(conn: sqlite3.Connection, cmd: dict, actor: str, now: str,
                 ctx: Context) -> tuple[dict, list[dict]]:
    data = cmd.get("data")
    if not isinstance(data, dict):
        raise malformed("data должен быть объектом с полями задачи")
    if data.get("rank", 0) is None:  # "no rank" on create = append to the end
        data = {k: v for k, v in data.items() if k != "rank"}
    fields, errors = domain.normalize_fields_partial(data)
    if "title" not in data:
        errors["title"] = "Название задачи обязательно"
    values = db.dict_value_sets(conn)
    # «Backlog» is the default only when the client did not choose: an explicit `"status": null` (a card
    # created in the board's «Без статуса» column) stays without a status.
    if "status" not in data and "Backlog" in values.get("status", ()):
        fields["status"] = "Backlog"
    try:
        domain.check_dict_values(fields, values)
    except ValidationError as e:
        errors.update(e.details)
    if errors:
        raise validation(errors)

    if fields.get("rank") is None:
        mx = conn.execute("SELECT COALESCE(MAX(rank), 0) FROM tasks").fetchone()[0]
        fields["rank"] = float(mx) + 1.0
    num = _allocate_num(conn)
    finals = db.final_statuses(conn)
    task = {f: None for f in domain.TASK_FIELDS}
    task.update({f: fields.get(f) for f in domain.EDITABLE_FIELDS})
    task.update({
        "id": f"T-{num}", "num": num,
        "archived": bool(fields.get("archived", False)),
        "rank": float(fields["rank"]),
        "created_at": now, "created_by": actor, "updated_at": now, "updated_by": actor,
        "closed_at": now if task["status"] in finals else None,
        "version": 1,
    })
    db.insert_task(conn, task)
    ev = db.insert_event(conn, ts=now, actor=actor, type="task.created", entity_id=task["id"],
                         version=1, payload={"task": task}, cmd_id=cmd["cmd_id"], result="applied")
    return _response("applied", event=ev, task=task), [ev]


_MISSING = object()


def _task_update(conn: sqlite3.Connection, cmd: dict, actor: str, now: str,
                 ctx: Context) -> tuple[dict, list[dict]]:
    task_id = cmd.get("task_id")
    changes = cmd.get("changes")
    force = cmd.get("force", False)
    if not isinstance(task_id, str) or not task_id:
        raise malformed("task_id обязателен")
    if not isinstance(changes, dict) or not changes:
        raise malformed("changes должен быть непустым объектом {поле: {from, to}}")
    if not isinstance(force, bool):
        raise malformed("force должен быть true/false")

    wanted: dict[str, Any] = {}
    expected: dict[str, Any] = {}
    errors: dict[str, str] = {}
    for fname, ch in changes.items():
        if not isinstance(ch, dict) or "to" not in ch:
            raise malformed("Каждое изменение должно быть объектом {from, to}", field=str(fname))
        if fname not in domain.EDITABLE_FIELDS:
            errors[fname] = "Поле нельзя изменить"
            continue
        try:
            wanted[fname] = domain.normalize_field(fname, ch["to"])
        except ValidationError as e:
            errors.update(e.details)
            continue
        expected[fname] = (domain.normalize_field(fname, ch["from"], strict=False)
                           if "from" in ch else _MISSING)
    task = db.get_task(conn, task_id)
    if task is None:
        raise not_found("Задача не найдена", task_id=task_id)

    # dictionary membership only matters for values we would actually write
    to_check = {f: v for f, v in wanted.items() if f in domain.DICT_FIELDS and v != task[f]}
    if to_check:
        try:
            domain.check_dict_values(to_check, db.dict_value_sets(conn))
        except ValidationError as e:
            errors.update(e.details)
    if errors:
        raise validation(errors)

    applied: dict[str, list] = {}
    conflicts: list[dict] = []
    for fname, to in wanted.items():
        cur = task[fname]
        if cur == to:
            continue  # already there (idempotent skip)
        frm = expected[fname]
        if force or (frm is not _MISSING and frm == cur):
            applied[fname] = [cur, to]
        else:
            conflicts.append({"field": fname, "yours": to, "theirs": cur,
                              "by": task["updated_by"], "at": task["updated_at"]})
    if conflicts:
        # by/at = the task's last change (kept for compatibility); field_by/field_at =
        # who set THIS field's current value and when (creation / import if never changed).
        last = db.last_field_changes(conn, task_id, [c["field"] for c in conflicts])
        for c in conflicts:
            c["field_by"], c["field_at"] = last.get(c["field"], (task["created_by"], task["created_at"]))

    if not applied:
        return _response("conflict" if conflicts else "noop", task=task, conflicts=conflicts), []

    new_values = {f: v[1] for f, v in applied.items()}
    if "status" in applied:
        finals = db.final_statuses(conn)
        new_values["closed_at"] = _closed_at(task["status"], new_values["status"], task["closed_at"],
                                             finals, now)
    new_values.update({"version": task["version"] + 1, "updated_at": now, "updated_by": actor})
    db.update_task_columns(conn, task_id, new_values)
    task.update(new_values)
    result = "partial" if conflicts else "applied"
    ev = db.insert_event(conn, ts=now, actor=actor, type="task.updated", entity_id=task_id,
                         version=task["version"], payload={"changes": applied, "task": task},
                         cmd_id=cmd["cmd_id"], result=result, conflicts=conflicts)
    return _response(result, event=ev, task=task, conflicts=conflicts), [ev]


def _task_delete(conn: sqlite3.Connection, cmd: dict, actor: str, now: str,
                 ctx: Context) -> tuple[dict, list[dict]]:
    task_id = cmd.get("task_id")
    if not isinstance(task_id, str) or not task_id:
        raise malformed("task_id обязателен")
    task = db.get_task(conn, task_id)
    if task is None:
        raise not_found("Задача не найдена", task_id=task_id)
    conn.execute("DELETE FROM tasks WHERE id=?", (task_id,))
    ev = db.insert_event(conn, ts=now, actor=actor, type="task.deleted", entity_id=task_id,
                         version=task["version"], payload={"task": task},
                         cmd_id=cmd["cmd_id"], result="applied")
    return _response("applied", event=ev, task=None), [ev]


# ─── dictionary commands ─────────────────────────────────────────────────────

def _dict_event(conn, *, now, actor, cmd, type, kind, value, payload) -> dict:
    return db.insert_event(conn, ts=now, actor=actor, type=type, entity_id=f"{kind}:{value}",
                           version=None, payload=payload, cmd_id=cmd.get("cmd_id"), result="applied")


def _dict_upsert(conn: sqlite3.Connection, cmd: dict, actor: str, now: str,
                 ctx: Context) -> tuple[dict, list[dict]]:
    try:
        kind = domain.normalize_kind(cmd.get("kind"))
        value = domain.normalize_dict_value(cmd.get("value"))
        patch = domain.normalize_dict_patch(kind, cmd.get("patch"))
    except ValidationError as e:
        raise validation(e.details) from None
    existing = db.get_dict_item(conn, kind, value)
    if existing is None:
        if "sort_order" not in patch:
            mx = conn.execute("SELECT COALESCE(MAX(sort_order), 0) FROM dict_items WHERE kind=?",
                              (kind,)).fetchone()[0]
            patch["sort_order"] = float(mx) + 1.0
        item = {"kind": kind, "value": value, "color": None, "sort_order": 0.0,
                "active": True, "final": False, "extra": {}}
        item.update({k: v for k, v in patch.items() if k != "extra"})
        item["extra"] = domain.merge_extra({}, patch.get("extra", {}))
        db.insert_dict_item(conn, item)
    else:
        item = dict(existing)
        item.update({k: v for k, v in patch.items() if k != "extra"})
        if "extra" in patch:
            item["extra"] = domain.merge_extra(existing["extra"], patch["extra"])
        if item == existing:
            return _response("noop"), []
        if kind == "person" and existing["active"] and not item["active"]:
            _guard_person_change(conn, ctx, actor, value)
        db.save_dict_item(conn, item)
    ev = _dict_event(conn, now=now, actor=actor, cmd=cmd, type="dict.changed", kind=kind, value=value,
                     payload={"kind": kind, "items": [item]})
    return _response("applied", event=ev), [ev]


def _dict_rename(conn: sqlite3.Connection, cmd: dict, actor: str, now: str,
                 ctx: Context) -> tuple[dict, list[dict]]:
    try:
        kind = domain.normalize_kind(cmd.get("kind"))
        old = domain.normalize_dict_value(cmd.get("old"), "old")
        new = domain.normalize_dict_value(cmd.get("new"), "new")
    except ValidationError as e:
        raise validation(e.details) from None
    item = db.get_dict_item(conn, kind, old)
    if item is None:
        raise not_found("Значение справочника не найдено", kind=kind, value=old)
    if new == old:
        return _response("noop"), []
    if db.get_dict_item(conn, kind, new) is not None:
        raise CommandError(409, "dict_conflict", f"Значение «{new}» уже есть в справочнике",
                           {"kind": kind, "value": new})
    if kind == "person":
        _guard_person_change(conn, ctx, actor, old, rename_to=new)
    conn.execute("UPDATE dict_items SET value=? WHERE kind=? AND value=?", (new, kind, old))
    item["value"] = new
    field_name = domain.KIND_FIELD[kind]
    ids = [r[0] for r in conn.execute(f"SELECT id FROM tasks WHERE {field_name}=? ORDER BY rank, num", (old,))]
    tasks = []
    for tid in ids:
        conn.execute(
            f"UPDATE tasks SET {field_name}=?, version=version+1, updated_at=?, updated_by=? WHERE id=?",
            (new, now, actor, tid),
        )
        tasks.append(db.get_task(conn, tid))
    ev = _dict_event(conn, now=now, actor=actor, cmd=cmd, type="dict.renamed", kind=kind, value=new,
                     payload={"kind": kind, "old": old, "new": new, "item": item, "tasks": tasks})
    # Every version bump of a task has its own task.* event, so a task's history
    # (and any consumer that tracks versions) has no gaps. Same transaction, so
    # these follow dict.renamed with consecutive seqs; they carry no cmd_id
    # (idempotency is keyed on the dict.renamed event).
    events = [ev]
    for t in tasks:
        events.append(db.insert_event(
            conn, ts=now, actor=actor, type="task.updated", entity_id=t["id"], version=t["version"],
            payload={"changes": {field_name: [old, new]}, "task": t}, cmd_id=None, result="applied"))
    return _response("applied", event=ev), events


def _dict_reorder(conn: sqlite3.Connection, cmd: dict, actor: str, now: str,
                  ctx: Context) -> tuple[dict, list[dict]]:
    try:
        kind = domain.normalize_kind(cmd.get("kind"))
    except ValidationError as e:
        raise validation(e.details) from None
    values = cmd.get("values")
    if not isinstance(values, list) or not all(isinstance(v, str) for v in values):
        raise malformed("values должен быть списком строк")
    if len(set(values)) != len(values):
        raise validation({"values": "Значения повторяются"})
    items = db.list_dict_kind(conn, kind)
    by_value = {it["value"]: it for it in items}
    unknown = [v for v in values if v not in by_value]
    if unknown:
        raise validation({"values": "Неизвестные значения: " + ", ".join(unknown[:10])})
    ordered = [by_value[v] for v in values] + [it for it in items if it["value"] not in set(values)]
    changed = []
    for i, it in enumerate(ordered, start=1):
        if it["sort_order"] != float(i):
            it = dict(it, sort_order=float(i))
            conn.execute("UPDATE dict_items SET sort_order=? WHERE kind=? AND value=?",
                         (float(i), kind, it["value"]))
            changed.append(it)
    if not changed:
        return _response("noop"), []
    ev = db.insert_event(conn, ts=now, actor=actor, type="dict.changed", entity_id=f"{kind}:*",
                         version=None, payload={"kind": kind, "items": changed},
                         cmd_id=cmd["cmd_id"], result="applied")
    return _response("applied", event=ev), [ev]


def _dict_delete(conn: sqlite3.Connection, cmd: dict, actor: str, now: str,
                 ctx: Context) -> tuple[dict, list[dict]]:
    try:
        kind = domain.normalize_kind(cmd.get("kind"))
        value = domain.normalize_dict_value(cmd.get("value"))
    except ValidationError as e:
        raise validation(e.details) from None
    if db.get_dict_item(conn, kind, value) is None:
        raise not_found("Значение справочника не найдено", kind=kind, value=value)
    field_name = domain.KIND_FIELD[kind]
    count = conn.execute(f"SELECT COUNT(*) FROM tasks WHERE {field_name}=?", (value,)).fetchone()[0]
    if count:
        raise CommandError(
            409, "dict_in_use",
            f"Значение «{value}» используется в задачах: {count}. Лучше сделайте его неактивным.",
            {"kind": kind, "value": value, "count": count},
        )
    if kind == "person":
        _guard_person_change(conn, ctx, actor, value)
    conn.execute("DELETE FROM dict_items WHERE kind=? AND value=?", (kind, value))
    ev = _dict_event(conn, now=now, actor=actor, cmd=cmd, type="dict.deleted", kind=kind, value=value,
                     payload={"kind": kind, "value": value})
    return _response("applied", event=ev), [ev]


def _person_prefs(conn: sqlite3.Connection, cmd: dict, actor: str, now: str,
                  ctx: Context) -> tuple[dict, list[dict]]:
    patch = cmd.get("patch")
    if not isinstance(patch, dict) or not patch:
        raise malformed("patch должен быть непустым объектом")
    unknown = [k for k in patch if k != "era"]
    if unknown:
        raise validation({k: "Поле нельзя изменить" for k in unknown})
    try:
        extra_patch = domain.normalize_extra_patch("person", patch)
    except ValidationError as e:
        raise validation(e.details) from None
    item = db.get_dict_item(conn, "person", actor)
    if item is None:
        raise not_found("Пользователь не найден в справочнике", value=actor)
    new_extra = domain.merge_extra(item["extra"], extra_patch)
    if new_extra == item["extra"]:
        return _response("noop"), []
    item = dict(item, extra=new_extra)
    db.save_dict_item(conn, item)
    ev = _dict_event(conn, now=now, actor=actor, cmd=cmd, type="dict.changed", kind="person",
                     value=actor, payload={"kind": "person", "items": [item]})
    return _response("applied", event=ev), [ev]


HANDLERS: dict[str, Callable[[sqlite3.Connection, dict, str, str, Context], tuple[dict, list[dict]]]] = {
    "task.create": _task_create,
    "task.update": _task_update,
    "task.delete": _task_delete,
    "dict.upsert": _dict_upsert,
    "dict.rename": _dict_rename,
    "dict.reorder": _dict_reorder,
    "dict.delete": _dict_delete,
    "person.prefs": _person_prefs,
}


def execute_command(conn: sqlite3.Connection, cmd: dict, actor: str, is_admin: bool,
                    *, now: str | None = None,
                    admins: frozenset[str] = frozenset()) -> tuple[dict, list[dict]]:
    """Run one command inside the caller's (already open) write transaction.

    `admins` = settings.admins (used only by the person lock-out guard)."""
    ctype = validate_envelope(cmd, is_admin)
    found = db.event_by_cmd_id(conn, cmd["cmd_id"])
    if found is not None:
        # A retry (the first response was lost): nothing changes. The conflicts of
        # a `partial` first answer come back too, so the client can still show
        # the conflict dialog.
        ev, _result, conflicts = found
        task = None
        # a task id from before the last import.replace names another incarnation
        if (ev["type"].startswith("task.") and ev["entity_id"]
                and ev["seq"] > db.last_import_seq(conn)):
            task = db.get_task(conn, ev["entity_id"])
        return _response("duplicate", event=ev, task=task, conflicts=conflicts), []
    return HANDLERS[ctype](conn, cmd, actor, now or domain.now_iso(), Context(frozenset(admins)))


# ─── import.replace (internal) ───────────────────────────────────────────────

def _get(obj: Any, key: str, default: Any = None) -> Any:
    if isinstance(obj, Mapping):
        return obj.get(key, default)
    return getattr(obj, key, default)


def _import_closed_at(task: dict, created_at: str, now: str, tz: ZoneInfo) -> str:
    """Closed-at for tasks imported in a FINAL status (the sheet has no close time).

    Rule: «Конец» (end_date) at 12:00 local time if present, clamped to
    [created_at, now]; otherwise created_at. (created_at is already <= now.)
    """
    end = task.get("end_date")
    if not end:
        return created_at
    try:
        d = datetime.fromisoformat(end).date()
    except ValueError:
        return created_at
    local = datetime.combine(d, dtime(12, 0), tzinfo=tz)
    ts = domain.now_iso(local)
    if ts < created_at:
        return created_at
    if ts > now:
        return now
    return ts


def _normalize_created_at(value: Any, now: str, tz: ZoneInfo) -> str:
    """created_at of an imported task as a UTC timestamp.

    datetime (naive → in `tz`), date (midnight in `tz`) or an ISO string;
    anything else / unparseable / out of range → `now`. Never in the future.
    """
    try:
        if isinstance(value, datetime):
            dt = value if value.tzinfo is not None else value.replace(tzinfo=tz)
        elif isinstance(value, date):
            dt = datetime.combine(value, dtime(0, 0), tzinfo=tz)
        elif isinstance(value, str) and value.strip():
            dt = domain.parse_iso_ts(value)
        else:
            return now
        if not 1900 <= dt.year <= 9999:
            return now
        ts = domain.now_iso(dt)
    except (ValueError, OverflowError, TypeError):
        return now
    return min(ts, now)  # same fixed-width format: string order == time order


def _finite_number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        f = float(value)
    except OverflowError:
        return None
    return f if math.isfinite(f) else None


def _json_safe(obj: dict) -> dict:
    """Drop the keys of a (caller-supplied) summary that are not valid JSON."""
    out = {}
    for k, v in obj.items():
        try:
            db.dumps({str(k): v})
        except (TypeError, ValueError, RecursionError):
            continue
        out[str(k)] = v
    return out


def _same_task(current: dict | None, raw: Mapping, title: str, now: str, tz: ZoneInfo) -> bool:
    """Is an imported row with a tracker-allocated id the tracker's own task
    coming back (export → edit → import)? The export writes «Создана» with
    milliseconds, so a round trip keeps created_at exactly; a sheet that lost
    the milliseconds still matches on the same second AND the same title."""
    if current is None:
        return False  # the tracker's task with this id is gone (deleted): not provable
    raw_created = raw.get("created_at")
    if raw_created in (None, ""):
        return False
    created = _normalize_created_at(raw_created, now, tz)
    if created == current["created_at"]:
        return True
    return created[:19] == current["created_at"][:19] and title == current["title"]


def _short(value: Any, n: int = 60) -> str:
    s = value if isinstance(value, str) else repr(value)
    return s if len(s) <= n else s[: n - 1] + "…"


def apply_import(conn: sqlite3.Connection, data: Any, actor: str | None, now: str,
                 tz_name: str = "Europe/Moscow", *, cmd_id: str | None = None) -> tuple[dict, list[dict]]:
    """Replace ALL tasks and dictionaries with ImportResult-shaped `data`.

    `data` is duck-typed: an object or mapping with `tasks`, `dicts`, and
    optionally `summary`, `warnings`, `drift`. Runs inside the caller's write
    transaction and appends one `import.done` event (clients must resync).
    Everything is re-validated here (the loader is also a public API): bad
    values are cleared / defaulted with a warning instead of failing the import.
    """
    try:
        tz = ZoneInfo(tz_name)
    except Exception:  # pragma: no cover - load_settings validates TRACKER_TZ
        tz = ZoneInfo("UTC")
    tasks_in = list(_get(data, "tasks", None) or [])
    dicts_in = dict(_get(data, "dicts", None) or {})
    summary_in = _json_safe(dict(_get(data, "summary", None) or {}))
    warnings: list[str] = []
    # ids are never reused (SPEC §3): new ids continue after everything ever allocated
    prev_next_num = int(db.get_meta(conn, "next_task_num") or 1)
    # Ids in [base, prev_next_num) were given out by the TRACKER since the last
    # import. A row of the file with such an id is the same task only if it is a
    # round trip (exported from the tracker: same «Создана» timestamp); otherwise
    # the sheet reused a number the tracker already gave to another task — queued
    # commands, links and the feed would silently point at the wrong task, so the
    # row gets a new id instead. The first import ever (base None) is authoritative.
    base = db.import_base_num(conn)
    tracker_tasks: dict[int, dict] = {}  # num → the tracker's task (a sheet may write T-081 for T-81)
    if base is not None and base < prev_next_num:
        tracker_tasks = {t["num"]: t for t in db.list_tasks(conn) if base <= t["num"] < prev_next_num}
    collisions = 0

    conn.execute("DELETE FROM tasks")
    conn.execute("DELETE FROM dict_items")

    # ── dictionaries
    defaults = domain.default_dicts()
    values: dict[str, set[str]] = {k: set() for k in domain.KINDS}
    order_max: dict[str, float] = {k: 0.0 for k in domain.KINDS}

    def load_items(kind: str, items: list) -> None:
        for i, raw in enumerate(items, start=1):
            value = raw.get("value") if isinstance(raw, Mapping) else raw
            if not isinstance(value, str):
                continue
            value = domain.clean_text(value).strip()[: domain.DICT_VALUE_MAX]
            if not value or value in values[kind]:
                continue
            raw = raw if isinstance(raw, Mapping) else {}
            try:
                color = domain.normalize_color(raw.get("color"))
            except ValidationError:
                color = None
                warnings.append(f"Некорректный цвет у «{value}» ({kind}) — сброшен")
            so = _finite_number(raw.get("sort_order"))
            sort_order = so if so is not None else float(i)
            extra, dropped = domain.sanitize_extra(raw.get("extra"))
            if dropped:
                warnings.append(f"«{value}» ({kind}): некорректные поля «Доп.» отброшены: "
                                + ", ".join(_short(k, 30) for k in dropped[:5]))
            item = {"kind": kind, "value": value, "color": color, "sort_order": sort_order,
                    "active": domain.loose_bool(raw.get("active"), True),
                    "final": domain.loose_bool(raw.get("final"), False), "extra": extra}
            db.insert_dict_item(conn, item)
            values[kind].add(value)
            order_max[kind] = max(order_max[kind], sort_order)

    for kind in domain.KINDS:
        load_items(kind, list(dicts_in.get(kind) or []))
        if not values[kind]:
            load_items(kind, defaults[kind])
            warnings.append(f"Справочник «{kind}» пуст в файле — взяты значения по умолчанию")
    if not conn.execute("SELECT 1 FROM dict_items WHERE kind='person' AND active=1").fetchone():
        # nobody could log in any more (login needs an active person)
        conn.execute("UPDATE dict_items SET active=1 WHERE kind='person'")
        warnings.append("В файле нет ни одного активного исполнителя — все исполнители включены, "
                        "иначе никто не смог бы войти")

    def ensure_dict_value(kind: str, value: str) -> None:
        if value in values[kind]:
            return
        order_max[kind] += 1
        db.insert_dict_item(conn, {"kind": kind, "value": value, "color": None,
                                   "sort_order": order_max[kind], "active": True, "final": False,
                                   "extra": {}})
        values[kind].add(value)
        warnings.append(f"Значение «{value}» добавлено в справочник «{kind}»")

    finals = db.final_statuses(conn)

    # ── tasks: first pass — ids / nums
    rows: list[tuple[dict, str | None, int | None]] = []
    used_nums: set[int] = set()
    used_ids: set[str] = set()
    for raw in tasks_in:
        raw = dict(raw) if isinstance(raw, Mapping) else {}
        title = domain.normalize_field("title", raw.get("title"), strict=False)
        if not isinstance(title, str) or not title:
            warnings.append(f"Строка без названия пропущена (id {_short(raw.get('id') or '—', 40)})")
            continue
        tid = raw.get("id")
        tid = (domain.clean_text(tid).strip() or None) if isinstance(tid, str) else None
        num = None
        if tid is not None and len(tid) <= domain.TASK_ID_MAX:
            rn = raw.get("num")
            num = rn if isinstance(rn, int) and not isinstance(rn, bool) else domain.task_num_from_id(tid)
        if (tid is None or num is None or not 0 <= num <= domain.TASK_NUM_MAX
                or num in used_nums or tid in used_ids):
            if tid is not None:
                warnings.append(f"ID {_short(tid, 40)} повторяется или некорректен — присвоен новый")
            tid, num = None, None
        elif (base is not None and base <= num < prev_next_num
              and not _same_task(tracker_tasks.get(num), raw, title, now, tz)):
            collisions += 1
            warnings.append(f"ID {_short(tid, 40)} трекер уже выдал другой задаче после прошлого импорта — "
                            f"строке «{_short(title, 40)}» присвоен новый ID")
            tid, num = None, None
        else:
            used_nums.add(num)
            used_ids.add(tid)
        rows.append((raw, tid, num))
    next_num = max(max(used_nums, default=0) + 1, prev_next_num)

    loaded = archived = 0
    for rank_default, (raw, tid, num) in enumerate(rows, start=1):
        if tid is None:
            while next_num in used_nums or f"T-{next_num}" in used_ids:
                next_num += 1
            num, tid = next_num, f"T-{next_num}"
            used_nums.add(num)
            used_ids.add(tid)
        task = {f: None for f in domain.TASK_FIELDS}
        for fname in domain.EDITABLE_FIELDS:
            v = raw.get(fname)
            try:
                task[fname] = domain.normalize_field(fname, v)
            except ValidationError:
                coerced = domain.normalize_field(fname, v, strict=False)
                if fname in domain.TEXT_FIELDS and isinstance(coerced, str):
                    task[fname] = coerced[: domain.text_limit(fname)]
                    warnings.append(f"{tid}: поле «{domain.FIELD_LABELS[fname]}» обрезано")
                elif fname == "rank":
                    task[fname] = float(rank_default)
                elif fname == "archived":
                    task[fname] = False
                else:
                    task[fname] = None
                    if v not in (None, ""):
                        warnings.append(f"{tid}: некорректное значение «{domain.FIELD_LABELS[fname]}» "
                                        f"({_short(v)}) — очищено")
        for fname, kind in domain.DICT_FIELDS.items():
            if task[fname] is not None:
                ensure_dict_value(kind, task[fname])
        created_at = _normalize_created_at(raw.get("created_at"), now, tz)
        cb = raw.get("created_by")
        created_by = ((domain.clean_text(cb).strip()[: domain.DICT_VALUE_MAX] or None)
                      if isinstance(cb, str) else None)
        task.update({
            "id": tid, "num": num, "archived": bool(task["archived"]),
            "created_at": created_at, "created_by": created_by,
            "updated_at": created_at, "updated_by": created_by,
            "closed_at": (_import_closed_at(task, created_at, now, tz)
                          if task["status"] in finals else None),
            "version": 1,
        })
        db.insert_task(conn, task)
        loaded += 1
        archived += 1 if task["archived"] else 0

    max_num = conn.execute("SELECT COALESCE(MAX(num), 0) FROM tasks").fetchone()[0]
    db.set_meta(conn, "next_task_num", str(max(int(max_num) + 1, prev_next_num)))

    summary = dict(summary_in)
    summary.update({
        "tasks": loaded,
        "archived": archived,
        "dicts": {k: len(values[k]) for k in domain.KINDS},
        "loader_warnings": len(warnings),
        "id_collisions": collisions,
    })
    ev = db.insert_event(conn, ts=now, actor=actor, type="import.done", entity_id=None, version=None,
                         payload={"summary": summary}, cmd_id=cmd_id, result="applied")
    db.set_meta(conn, "last_import_seq", str(ev["seq"]))
    # ids from here on are the tracker's own (see the collision guard above)
    db.set_meta(conn, "import_next_num", db.get_meta(conn, "next_task_num") or "1")
    return _response("applied", event=ev, summary=summary, warnings=warnings), [ev]


def execute_internal(conn: sqlite3.Connection, kind: str, payload: Any, actor: str | None,
                     *, tz: str = "Europe/Moscow", now: str | None = None) -> tuple[dict, list[dict]]:
    if kind == "import.replace":
        return apply_import(conn, payload, actor, now or domain.now_iso(), tz)
    raise malformed("Неизвестная внутренняя команда", kind=kind)


def run_offline(db_path: Any, fn: Callable[[sqlite3.Connection], Any]) -> Any:
    """Run `fn(conn)` in one BEGIN IMMEDIATE transaction (CLI, server stopped)."""
    db.init_db(db_path)
    conn = db.connect(db_path)
    try:
        with db.write_tx(conn):
            return fn(conn)
    finally:
        conn.close()


# ─── the async processor ─────────────────────────────────────────────────────

@dataclass
class _Item:
    cmd: Any
    actor: str
    is_admin: bool
    internal: str | None = None
    fut: asyncio.Future | None = field(default=None, repr=False)


_STOP = object()


class EventProcessor:
    def __init__(self, settings: Settings, hub: Any, *, queue_maxsize: int = QUEUE_MAXSIZE,
                 batch_max: int = BATCH_MAX):
        self.settings = settings
        self.hub = hub
        self.batch_max = max(1, batch_max)
        self._queue: asyncio.Queue = asyncio.Queue(maxsize=queue_maxsize)
        self._executor: ThreadPoolExecutor | None = None
        self._conn: sqlite3.Connection | None = None
        self._worker: asyncio.Task | None = None
        self._stopping = False
        self.processed = 0
        self.failed = 0

    # ── lifecycle ──────────────────────────────────────────────────────────
    async def start(self) -> None:
        if self._worker is not None:
            return
        loop = asyncio.get_running_loop()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="kch-writer")
        await loop.run_in_executor(self._executor, db.init_db, self.settings.db_path)
        self._conn = await loop.run_in_executor(self._executor, db.connect, self.settings.db_path)
        self._stopping = False
        self._worker = asyncio.create_task(self._work(), name="kch-processor")
        self._worker.add_done_callback(self._worker_done)

    def _worker_done(self, task: asyncio.Task) -> None:
        if task.cancelled() or task.exception() is not None:
            # never leave callers hanging: refuse new commands, fail queued ones
            log.error("command worker stopped unexpectedly: %r",
                      None if task.cancelled() else task.exception())
            self._stopping = True
            while True:
                try:
                    item = self._queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
                if item is not _STOP and item.fut is not None and not item.fut.done():
                    item.fut.set_exception(CommandError(503, "unavailable", "Обработчик команд остановлен"))

    async def stop(self) -> None:
        """Stop accepting commands, drain everything already queued, close."""
        if self._worker is None:
            return
        self._stopping = True
        await self._queue.put(_STOP)  # FIFO: everything queued before is processed
        try:
            await self._worker
        finally:
            self._worker = None
            loop = asyncio.get_running_loop()
            if self._conn is not None and self._executor is not None:
                await loop.run_in_executor(self._executor, self._conn.close)
                self._conn = None
            if self._executor is not None:
                self._executor.shutdown(wait=True)
                self._executor = None

    @property
    def queue_size(self) -> int:
        return self._queue.qsize()

    @property
    def running(self) -> bool:
        return self._worker is not None and not self._stopping

    # ── public API ─────────────────────────────────────────────────────────
    async def submit(self, cmd: dict, actor: str, is_admin: bool) -> dict:
        validate_envelope(cmd, is_admin)  # 400/403 without touching the queue
        return await self._enqueue(_Item(cmd, actor, is_admin))

    async def submit_internal(self, kind: str, payload: Any, actor: str) -> dict:
        if kind not in INTERNAL_KINDS:
            raise malformed("Неизвестная внутренняя команда", kind=kind)
        return await self._enqueue(_Item(payload, actor, True, internal=kind))

    async def _enqueue(self, item: _Item) -> dict:
        if self._stopping or self._worker is None:
            raise CommandError(503, "unavailable", "Сервер перезапускается, повторите через минуту")
        item.fut = asyncio.get_running_loop().create_future()
        # if the caller is gone (cancelled), nobody reads the result: mark it retrieved
        item.fut.add_done_callback(lambda f: f.cancelled() or f.exception())
        try:
            self._queue.put_nowait(item)
        except asyncio.QueueFull:
            raise CommandError(503, "busy", "Сервер перегружен, повторите позже") from None
        # shield: if the HTTP client goes away the command still completes
        # (and a retry with the same cmd_id gets "duplicate").
        return await asyncio.shield(item.fut)

    # ── worker ─────────────────────────────────────────────────────────────
    async def _work(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            batch = [await self._queue.get()]
            while len(batch) < self.batch_max and batch[-1] is not _STOP:
                try:
                    batch.append(self._queue.get_nowait())
                except asyncio.QueueEmpty:
                    break
            stop = batch[-1] is _STOP
            items = [b for b in batch if b is not _STOP]
            if items:
                try:
                    outcomes = await loop.run_in_executor(self._executor, self._run_batch, items)
                except BaseException as exc:  # pragma: no cover - executor failure
                    log.exception("writer batch failed")
                    err = CommandError(500, "internal", "Внутренняя ошибка сервера")
                    outcomes = [(False, err, [])] * len(items)
                    if isinstance(exc, asyncio.CancelledError):
                        raise
                for item, (ok, value, events) in zip(items, outcomes, strict=True):
                    if ok:
                        for ev in events:
                            try:
                                self.hub.publish(ev)
                            except Exception:  # pragma: no cover
                                log.exception("hub.publish failed")
                        self.processed += 1
                        if item.fut is not None and not item.fut.done():
                            item.fut.set_result(value)
                    else:
                        self.failed += 1
                        if item.fut is not None and not item.fut.done():
                            item.fut.set_exception(value)
            for _ in batch:
                self._queue.task_done()
            if stop:
                return

    def _run_batch(self, items: list[_Item]) -> list[tuple[bool, Any, list[dict]]]:
        """Executor thread: each command in its own BEGIN IMMEDIATE … COMMIT."""
        out = []
        conn = self._conn
        assert conn is not None
        for item in items:
            try:
                with db.write_tx(conn):
                    if item.internal:
                        resp, events = execute_internal(conn, item.internal, item.cmd, item.actor,
                                                        tz=self.settings.tz)
                    else:
                        resp, events = execute_command(conn, item.cmd, item.actor, item.is_admin,
                                                       admins=self.settings.admins)
                out.append((True, resp, events))
            except CommandError as e:
                out.append((False, e, []))
            except sqlite3.OperationalError as e:
                msg = str(e).lower()
                if "locked" in msg or "busy" in msg:
                    out.append((False, CommandError(503, "busy", "База занята, повторите позже"), []))
                else:
                    log.exception("sqlite error while processing command")
                    out.append((False, CommandError(500, "internal", "Ошибка базы данных"), []))
            except Exception:
                log.exception("unexpected error while processing command")
                out.append((False, CommandError(500, "internal", "Внутренняя ошибка сервера"), []))
        return out
