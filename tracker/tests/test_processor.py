"""EventProcessor unit tests: every command type, CAS branches, idempotency, import."""

from __future__ import annotations

import asyncio
import dataclasses
import threading
from types import SimpleNamespace

import pytest

from kch_tracker import db, domain
from kch_tracker.hub import Hub
from kch_tracker.processor import CommandError, EventProcessor
from tests.conftest import new_cmd, upd

pytestmark = pytest.mark.anyio


async def create(proc, actor="Аида", admin=True, **data):
    data.setdefault("title", "Задача")
    r = await proc.submit(new_cmd("task.create", data=data), actor, admin)
    assert r["result"] == "applied", r
    return r["task"]


async def expect_error(coro, status, error=None):
    with pytest.raises(CommandError) as e:
        await coro
    assert e.value.status == status, e.value.body()
    if error:
        assert e.value.error == error
    body = e.value.body()
    assert body["ok"] is False and isinstance(body["message"], str) and isinstance(body["details"], dict)
    return e.value


def all_events(settings):
    with db.read_conn(settings.db_path) as conn:
        return db.events_since(conn, 0, 100000)


# ─── task.create ─────────────────────────────────────────────────────────────

async def test_create_defaults(proc, settings):
    r = await proc.submit(new_cmd("task.create", data={"title": "  Первая  ", "stream": "КЧ ММ"}), "Аида", False)
    t = r["task"]
    assert r["ok"] and r["result"] == "applied" and r["seq"] == 1 and r["conflicts"] == []
    assert t["id"] == "T-1" and t["num"] == 1 and t["title"] == "Первая"
    assert t["status"] == "Backlog" and t["version"] == 1 and t["rank"] == 1.0
    assert t["created_by"] == t["updated_by"] == "Аида" and t["created_at"] == t["updated_at"]
    assert t["closed_at"] is None and t["archived"] is False
    assert set(t) == set(domain.TASK_FIELDS)
    ev = r["event"]
    assert ev["type"] == "task.created" and ev["entity_id"] == "T-1" and ev["version"] == 1
    assert ev["payload"]["task"] == t and ev["actor"] == "Аида" and ev["seq"] == 1
    t2 = await create(proc, title="Вторая", rank=None)
    assert t2["id"] == "T-2" and t2["rank"] == 2.0
    t3 = await create(proc, title="Третья", rank=0.5, status="Done")
    assert t3["rank"] == 0.5 and t3["closed_at"] is not None and t3["status"] == "Done"


async def test_create_explicit_null_status_is_kept(proc):
    """«Backlog» is only the default for a MISSING status: the board's «Без статуса» column creates with
    an explicit null (or "", normalized to null) and the task must stay without a status."""
    t = await create(proc, title="Без статуса", status=None)
    assert t["status"] is None and t["closed_at"] is None
    t2 = await create(proc, title="Пустая строка", status="")
    assert t2["status"] is None
    t3 = await create(proc, title="Без ключа")
    assert t3["status"] == "Backlog"
    r = await proc.submit(new_cmd("task.create", data={"title": "Снова", "status": None}), "Аида", False)
    assert r["event"]["payload"]["task"]["status"] is None


async def test_create_validation(proc):
    e = await expect_error(proc.submit(new_cmd("task.create", data={"stream": "КЧ ММ"}), "Аида", True), 422, "validation")
    assert "title" in e.details
    e = await expect_error(proc.submit(new_cmd("task.create", data={
        "title": "x", "stream": "Нет такого", "start_date": "03.08.2026", "id": "T-5"}), "Аида", True), 422)
    assert set(e.details) == {"stream", "start_date", "id"}
    await expect_error(proc.submit(new_cmd("task.create", data="x"), "Аида", True), 400, "malformed")


async def test_envelope_errors(proc):
    await expect_error(proc.submit({"type": "task.create", "data": {"title": "x"}}, "Аида", True), 400, "malformed")
    await expect_error(proc.submit({"cmd_id": "x" * 65, "type": "task.create"}, "Аида", True), 400)
    await expect_error(proc.submit(new_cmd("task.explode"), "Аида", True), 400)
    await expect_error(proc.submit(["not", "a", "dict"], "Аида", True), 400)
    for ctype in ("task.delete", "dict.upsert", "dict.rename", "dict.reorder", "dict.delete"):
        await expect_error(proc.submit(new_cmd(ctype), "Аида", False), 403, "forbidden")


# ─── task.update (CAS) ───────────────────────────────────────────────────────

async def test_update_apply_skip_conflict_partial_force(proc):
    t = await create(proc, title="T", comment="c0")
    # apply
    r = await proc.submit(upd(t["id"], "status", "Backlog", "In Progress"), "Андрей", False)
    assert r["result"] == "applied" and r["task"]["version"] == 2 and r["task"]["status"] == "In Progress"
    assert r["event"]["payload"]["changes"] == {"status": ["Backlog", "In Progress"]}
    assert r["event"]["version"] == 2 and r["task"]["updated_by"] == "Андрей"
    # skip: already there (idempotent)
    r = await proc.submit(upd(t["id"], "status", "Backlog", "In Progress"), "Аида", False)
    assert r["result"] == "noop" and r["event"] is None and r["seq"] is None and r["task"]["version"] == 2
    # conflict: stale from
    r = await proc.submit(upd(t["id"], "status", "Backlog", "Review"), "Аида", False)
    assert r["result"] == "conflict" and r["event"] is None and r["task"]["version"] == 2
    assert r["conflicts"] == [{"field": "status", "yours": "Review", "theirs": "In Progress",
                               "by": "Андрей", "at": r["task"]["updated_at"],
                               "field_by": "Андрей", "field_at": r["task"]["updated_at"]}]
    # partial: one field applies, one conflicts
    r = await proc.submit(new_cmd("task.update", task_id=t["id"], changes={
        "comment": {"from": "c0", "to": "c1"}, "status": {"from": "Backlog", "to": "Review"}}), "Аида", False)
    assert r["result"] == "partial" and r["task"]["version"] == 3 and r["task"]["comment"] == "c1"
    assert r["task"]["status"] == "In Progress" and [c["field"] for c in r["conflicts"]] == ["status"]
    assert r["event"]["payload"]["changes"] == {"comment": ["c0", "c1"]}
    # force overrides the stale from
    r = await proc.submit(upd(t["id"], "status", "Backlog", "Review", force=True), "Аида", False)
    assert r["result"] == "applied" and r["task"]["status"] == "Review" and r["task"]["version"] == 4
    # blind write without from → conflict unless forced
    r = await proc.submit(new_cmd("task.update", task_id=t["id"], changes={"comment": {"to": "c2"}}), "Аида", False)
    assert r["result"] == "conflict"
    r = await proc.submit(new_cmd("task.update", task_id=t["id"], changes={"comment": {"to": "c2"}}, force=True), "Аида", False)
    assert r["result"] == "applied" and r["task"]["comment"] == "c2"


async def test_conflict_names_who_changed_each_field(proc):
    """field_by/field_at = the author/time of the latest change of THAT field; by/at stay
    the task's last updater (compatibility)."""
    t = await create(proc, "Аида", title="T", comment="c0", stream="КЧ МК")
    r_status = await proc.submit(upd(t["id"], "status", "Backlog", "In Progress"), "Андрей", False)
    r_comment = await proc.submit(upd(t["id"], "comment", "c0", "c1"), "Катя", False)
    r_last = await proc.submit(upd(t["id"], "priority", None, "1 - Высокий"), "Иван", False)
    assert r_last["result"] == "applied"
    r = await proc.submit(new_cmd("task.update", task_id=t["id"], changes={
        "status": {"from": "Backlog", "to": "Review"},     # changed by Андрей
        "comment": {"from": "c0", "to": "c2"},             # changed by Катя
        "stream": {"from": None, "to": "КЧ ММ"},           # never changed: set at creation by Аида
    }), "Юля", False)
    assert r["result"] == "conflict"
    by_field = {c["field"]: c for c in r["conflicts"]}
    for c in r["conflicts"]:  # compatibility: the task's last change
        assert (c["by"], c["at"]) == ("Иван", r_last["task"]["updated_at"])
    assert (by_field["status"]["field_by"], by_field["status"]["field_at"]) == ("Андрей", r_status["event"]["ts"])
    assert (by_field["comment"]["field_by"], by_field["comment"]["field_at"]) == ("Катя", r_comment["event"]["ts"])
    assert (by_field["stream"]["field_by"], by_field["stream"]["field_at"]) == ("Аида", t["created_at"])
    assert by_field["status"]["theirs"] == "In Progress" and by_field["stream"]["theirs"] == "КЧ МК"
    # the latest change of the field wins; a partial result carries them too
    r2 = await proc.submit(upd(t["id"], "status", "In Progress", "Blocked"), "Соня", False)
    r = await proc.submit(new_cmd("task.update", task_id=t["id"], changes={
        "status": {"from": "In Progress", "to": "Done"}, "jira": {"from": None, "to": "J-1"}}), "Юля", False)
    assert r["result"] == "partial"
    assert r["conflicts"] == [{"field": "status", "yours": "Done", "theirs": "Blocked",
                               "by": "Соня", "at": r2["task"]["updated_at"],
                               "field_by": "Соня", "field_at": r2["event"]["ts"]}]


async def test_conflict_field_author_after_import_and_rename(proc, settings):
    # events of a previous incarnation of the id (before import.replace) do not count
    t = await create(proc, "Аида", title="old")
    await proc.submit(upd(t["id"], "status", "Backlog", "Review"), "Андрей", False)
    await proc.submit_internal("import.replace", {"tasks": [
        {"id": t["id"], "title": "imported", "status": "Backlog", "stream": "КЧ МК"}], "dicts": {}}, "Иван")
    r = await proc.submit(upd(t["id"], "status", "Review", "Done"), "Катя", False)
    c = r["conflicts"][0]
    assert r["result"] == "conflict" and c["theirs"] == "Backlog"
    imported = r["task"]
    assert imported["created_by"] is None  # the sheet has no author → null
    assert (c["field_by"], c["field_at"]) == (None, imported["created_at"]) == (c["by"], c["at"])
    # a dictionary rename rewrites the field: its author is the renamer
    rn = await proc.submit(new_cmd("dict.rename", kind="stream", old="КЧ МК", new="КЧ МК2"), "Аида", True)
    assert rn["result"] == "applied"
    r = await proc.submit(upd(t["id"], "stream", "КЧ МК", "КЧ ММ"), "Катя", False)
    c = r["conflicts"][0]
    assert r["result"] == "conflict" and c["theirs"] == "КЧ МК2"
    assert (c["field_by"], c["field_at"]) == ("Аида", rn["event"]["ts"])


def test_last_field_changes_without_json1(settings):
    """SQLite without JSON1 (json_type missing / failing): same answer from a Python scan."""
    db.init_db(settings.db_path)
    conn = db.connect(settings.db_path)
    try:
        with db.write_tx(conn):
            for i, (actor, changes) in enumerate([("Аида", {"status": ["a", "b"]}),
                                                  ("Катя", {"comment": [None, "x"], "status": ["b", "c"]}),
                                                  ("Иван", {"owner": [None, "Иван"]})]):
                db.insert_event(conn, ts=f"2026-01-0{i + 1}T00:00:00.000Z", actor=actor, type="task.updated",
                                entity_id="T-1", version=i + 2, payload={"changes": changes, "task": {}},
                                cmd_id=None, result="applied")
            db.insert_event(conn, ts="2026-01-09T00:00:00.000Z", actor="Соня", type="task.updated",
                            entity_id="T-2", version=2, payload={"changes": {"status": [1, 2]}},
                            cmd_id=None, result="applied")
        fields = ["status", "comment", "owner", "deadline"]
        expected = {"status": ("Катя", "2026-01-02T00:00:00.000Z"), "comment": ("Катя", "2026-01-02T00:00:00.000Z"),
                    "owner": ("Иван", "2026-01-03T00:00:00.000Z")}
        assert db.last_field_changes(conn, "T-1", fields) == expected

        def broken(*args):
            raise RuntimeError("no JSON1 here")
        conn.create_function("json_type", 2, broken)  # overrides the built-in
        assert db.last_field_changes(conn, "T-1", fields) == expected
        with pytest.raises(ValueError):
            db.last_field_changes(conn, "T-1", ["status'"])  # never a free-form JSON path
    finally:
        conn.close()


async def test_update_normalizes_before_compare(proc):
    t = await create(proc, title="T")
    # "" == null for from; stripped strings compare equal
    r = await proc.submit(upd(t["id"], "comment", "", "  новый  "), "Аида", False)
    assert r["result"] == "applied" and r["task"]["comment"] == "новый"
    r = await proc.submit(upd(t["id"], "comment", "новый", "новый "), "Аида", False)
    assert r["result"] == "noop"
    r = await proc.submit(upd(t["id"], "rank", 1, 5), "Аида", False)
    assert r["result"] == "applied" and r["task"]["rank"] == 5.0
    r = await proc.submit(upd(t["id"], "archived", 0, True), "Аида", False)
    assert r["result"] == "applied" and r["task"]["archived"] is True
    r = await proc.submit(upd(t["id"], "comment", "новый", ""), "Аида", False)
    assert r["result"] == "applied" and r["task"]["comment"] is None


async def test_update_errors(proc):
    t = await create(proc, title="T")
    await expect_error(proc.submit(upd("T-999", "status", None, "Done"), "Аида", False), 404, "not_found")
    e = await expect_error(proc.submit(upd(t["id"], "title", "T", ""), "Аида", False), 422, "validation")
    assert "title" in e.details
    e = await expect_error(proc.submit(upd(t["id"], "owner", None, "Незнакомец"), "Аида", False), 422)
    assert "owner" in e.details
    e = await expect_error(proc.submit(upd(t["id"], "version", 1, 7), "Аида", False), 422)
    assert "version" in e.details
    await expect_error(proc.submit(new_cmd("task.update", task_id=t["id"], changes={}), "Аида", False), 400)
    await expect_error(proc.submit(new_cmd("task.update", task_id=t["id"], changes={"title": "x"}), "Аида", False), 400)
    await expect_error(proc.submit(upd(t["id"], "title", "T", "U", force="yes"), "Аида", False), 400)


async def test_closed_at_maintenance(proc):
    t = await create(proc, title="T")
    r = await proc.submit(upd(t["id"], "status", "Backlog", "Done"), "Аида", False)
    closed = r["task"]["closed_at"]
    assert closed is not None
    r = await proc.submit(upd(t["id"], "status", "Done", "Cancelled"), "Аида", False)
    assert r["task"]["closed_at"] == closed  # final → final keeps the original time
    r = await proc.submit(upd(t["id"], "status", "Cancelled", "In Progress"), "Аида", False)
    assert r["task"]["closed_at"] is None
    r = await proc.submit(upd(t["id"], "status", "In Progress", None), "Аида", False)
    assert r["task"]["closed_at"] is None and r["task"]["status"] is None
    # final flag comes from the dictionary
    await proc.submit(new_cmd("dict.upsert", kind="status", value="Review", patch={"final": True}), "Аида", True)
    r = await proc.submit(upd(t["id"], "status", None, "Review"), "Аида", False)
    assert r["task"]["closed_at"] is not None


# ─── task.delete ─────────────────────────────────────────────────────────────

async def test_delete(proc, settings):
    t1 = await create(proc, title="A")
    t2 = await create(proc, title="B")
    await expect_error(proc.submit(new_cmd("task.delete", task_id=t2["id"]), "Аида", False), 403)
    r = await proc.submit(new_cmd("task.delete", task_id=t2["id"]), "Аида", True)
    assert r["result"] == "applied" and r["task"] is None
    assert r["event"]["type"] == "task.deleted" and r["event"]["payload"]["task"]["id"] == "T-2"
    await expect_error(proc.submit(new_cmd("task.delete", task_id=t2["id"]), "Аида", True), 404)
    t3 = await create(proc, title="C")
    assert t3["id"] == "T-3"  # ids are never reused
    with db.read_conn(settings.db_path) as conn:
        assert [t["id"] for t in db.list_tasks(conn)] == [t1["id"], "T-3"]


# ─── idempotency ─────────────────────────────────────────────────────────────

async def test_idempotent_duplicate(proc, settings):
    c = new_cmd("task.create", data={"title": "Once"})
    r1 = await proc.submit(c, "Аида", False)
    r2 = await proc.submit(dict(c), "Аида", False)
    assert r2["result"] == "duplicate" and r2["seq"] == r1["seq"] and r2["event"] == r1["event"]
    assert r2["task"]["id"] == r1["task"]["id"]
    u = upd("T-1", "comment", None, "x")
    r1 = await proc.submit(u, "Аида", False)
    await proc.submit(upd("T-1", "comment", "x", "y"), "Аида", False)
    r2 = await proc.submit(u, "Аида", False)
    assert r2["result"] == "duplicate" and r2["event"]["seq"] == r1["seq"]
    assert r2["task"]["comment"] == "y"  # CURRENT snapshot
    assert [e["seq"] for e in all_events(settings)] == [1, 2, 3]
    # deleted task: duplicate returns task=None
    d = new_cmd("task.delete", task_id="T-1")
    await proc.submit(d, "Аида", True)
    r = await proc.submit(d, "Аида", True)
    assert r["result"] == "duplicate" and r["task"] is None


async def test_conflict_is_reevaluated_on_retry(proc):
    t = await create(proc, title="T")
    c = upd(t["id"], "comment", "old", "new")
    assert (await proc.submit(c, "Аида", False))["result"] == "conflict"
    await proc.submit(upd(t["id"], "comment", None, "old"), "Андрей", False)
    assert (await proc.submit(c, "Аида", False))["result"] == "applied"


# ─── dictionaries ────────────────────────────────────────────────────────────

async def test_dict_upsert(proc, settings):
    r = await proc.submit(new_cmd("dict.upsert", kind="stream", value=" Новый стрим ",
                                  patch={"color": "#aabbcc"}), "Аида", True)
    assert r["result"] == "applied" and r["task"] is None
    item = r["event"]["payload"]["items"][0]
    assert r["event"]["type"] == "dict.changed" and r["event"]["payload"]["kind"] == "stream"
    assert item == {"kind": "stream", "value": "Новый стрим", "color": "#AABBCC", "sort_order": 14.0,
                    "active": True, "final": False, "extra": {}}
    r = await proc.submit(new_cmd("dict.upsert", kind="stream", value="Новый стрим",
                                  patch={"color": "#aabbcc"}), "Аида", True)
    assert r["result"] == "noop" and r["event"] is None
    r = await proc.submit(new_cmd("dict.upsert", kind="person", value="Иван",
                                  patch={"extra": {"login": "i.ivanov"}, "active": False}), "Аида", True)
    it = r["event"]["payload"]["items"][0]
    assert it["extra"] == {"era": "reputation", "login": "i.ivanov"} and it["active"] is False
    await expect_error(proc.submit(new_cmd("dict.upsert", kind="stream", value="x", patch={"color": "red"}), "Аида", True), 422)
    await expect_error(proc.submit(new_cmd("dict.upsert", kind="nope", value="x", patch={}), "Аида", True), 422)
    await expect_error(proc.submit(new_cmd("dict.upsert", kind="stream", value="  ", patch={}), "Аида", True), 422)
    # inactive values stay valid for tasks that use them
    r = await proc.submit(new_cmd("task.create", data={"title": "x", "owner": "Иван"}), "Аида", True)
    assert r["task"]["owner"] == "Иван"


async def test_dict_rename_cascades(proc, settings):
    t1 = await create(proc, title="A", stream="КЧ ММ")
    t2 = await create(proc, title="B", stream="КЧ ММ")
    t3 = await create(proc, title="C", stream="КЧ МК")
    r = await proc.submit(new_cmd("dict.rename", kind="stream", old="КЧ ММ", new="КЧ Магазины"), "Андрей", True)
    ev = r["event"]
    assert r["result"] == "applied" and ev["type"] == "dict.renamed"
    p = ev["payload"]
    assert p["kind"] == "stream" and p["old"] == "КЧ ММ" and p["new"] == "КЧ Магазины"
    assert p["item"]["value"] == "КЧ Магазины" and p["item"]["color"] == "#F4A9A8"
    assert [t["id"] for t in p["tasks"]] == [t1["id"], t2["id"]]
    assert all(t["stream"] == "КЧ Магазины" and t["version"] == 2 and t["updated_by"] == "Андрей" for t in p["tasks"])
    with db.read_conn(settings.db_path) as conn:
        assert db.get_task(conn, t3["id"])["version"] == 1
        assert db.get_dict_item(conn, "stream", "КЧ ММ") is None
        assert db.get_dict_item(conn, "stream", "КЧ Магазины")["sort_order"] == 2.0
    await expect_error(proc.submit(new_cmd("dict.rename", kind="stream", old="КЧ МК", new="КЧ Магазины"), "Аида", True), 409, "dict_conflict")
    await expect_error(proc.submit(new_cmd("dict.rename", kind="stream", old="Нет", new="Да"), "Аида", True), 404)
    r = await proc.submit(new_cmd("dict.rename", kind="stream", old="КЧ МК", new="КЧ МК"), "Аида", True)
    assert r["result"] == "noop"
    # person rename cascades to owner
    await create(proc, title="D", owner="Юля")
    r = await proc.submit(new_cmd("dict.rename", kind="person", old="Юля", new="Юлия"), "Аида", True)
    assert [t["owner"] for t in r["event"]["payload"]["tasks"]] == ["Юлия"]


async def test_dict_reorder(proc):
    r = await proc.submit(new_cmd("dict.reorder", kind="priority", values=["3 - Низкий", "1 - Высокий"]), "Аида", True)
    items = {i["value"]: i["sort_order"] for i in r["event"]["payload"]["items"]}
    assert items == {"3 - Низкий": 1.0, "1 - Высокий": 2.0, "2 - Средний": 3.0}
    r = await proc.submit(new_cmd("dict.reorder", kind="priority", values=["3 - Низкий", "1 - Высокий"]), "Аида", True)
    assert r["result"] == "noop"
    await expect_error(proc.submit(new_cmd("dict.reorder", kind="priority", values=["X"]), "Аида", True), 422)
    await expect_error(proc.submit(new_cmd("dict.reorder", kind="priority", values="X"), "Аида", True), 400)


async def test_dict_delete(proc):
    await create(proc, title="A", type="BugFix")
    e = await expect_error(proc.submit(new_cmd("dict.delete", kind="type", value="BugFix"), "Аида", True), 409, "dict_in_use")
    assert e.details["count"] == 1
    r = await proc.submit(new_cmd("dict.delete", kind="type", value="Сверка"), "Аида", True)
    assert r["event"]["type"] == "dict.deleted" and r["event"]["payload"] == {"kind": "type", "value": "Сверка"}
    await expect_error(proc.submit(new_cmd("dict.delete", kind="type", value="Сверка"), "Аида", True), 404)


async def test_person_prefs(proc):
    r = await proc.submit(new_cmd("person.prefs", patch={"era": "folklore"}), "Иван", False)
    it = r["event"]["payload"]["items"][0]
    assert it["value"] == "Иван" and it["extra"]["era"] == "folklore" and r["event"]["actor"] == "Иван"
    assert (await proc.submit(new_cmd("person.prefs", patch={"era": "folklore"}), "Иван", False))["result"] == "noop"
    await expect_error(proc.submit(new_cmd("person.prefs", patch={"era": "bogus"}), "Иван", False), 422)
    await expect_error(proc.submit(new_cmd("person.prefs", patch={"color": "#000000"}), "Иван", False), 422)
    await expect_error(proc.submit(new_cmd("person.prefs", patch={"era": "red"}), "Чужой", False), 404)


# ─── import.replace ──────────────────────────────────────────────────────────

def fake_import_result():
    dicts = domain.default_dicts()
    dicts["stream"] = dicts["stream"][:3]
    del dicts["priority"]  # missing kind → defaults
    tasks = [
        {"id": "T-01", "title": "Первая", "status": "Done", "stream": "КЧ МК", "rank": 1,
         "start_date": "2026-07-01", "end_date": "2026-07-03", "created_at": "2026-06-30T09:00:00Z",
         "created_by": "Аида"},
        {"id": "T-7", "title": "Вторая", "status": "In Progress", "owner": "Иван", "stream": "Новый",
         "archived": True, "rank": 2, "created_at": "2026-07-02T10:00:00.000Z"},
        {"id": "T-7", "title": "Дубликат", "status": "Cancelled", "rank": 3},
        {"id": None, "title": "   ", "rank": 4},
        {"title": "Без id", "start_date": "не дата", "rank": 5},
    ]
    return SimpleNamespace(tasks=tasks, dicts=dicts, warnings=["w1"], drift=[], summary={"tasks": 4, "source": "x"})


async def test_import_replace(proc, settings):
    await create(proc, title="Будет удалена")
    r = await proc.submit_internal("import.replace", fake_import_result(), "Аида")
    assert r["result"] == "applied" and r["event"]["type"] == "import.done"
    assert r["event"]["payload"]["summary"] == r["summary"]
    assert r["summary"]["tasks"] == 4 and r["summary"]["archived"] == 1 and r["summary"]["source"] == "x"
    assert any("Новый" in w for w in r["warnings"]) and any("T-7" in w for w in r["warnings"])
    tasks, dicts, seq = db.snapshot(settings.db_path)
    by_id = {t["id"]: t for t in tasks}
    assert set(by_id) == {"T-01", "T-7", "T-8", "T-9"}
    t1 = by_id["T-01"]
    assert t1["num"] == 1 and t1["version"] == 1 and t1["updated_at"] == t1["created_at"] == "2026-06-30T09:00:00.000Z"
    assert t1["updated_by"] == t1["created_by"] == "Аида"
    assert t1["closed_at"] == "2026-07-03T09:00:00.000Z"  # end_date 12:00 Moscow
    assert by_id["T-7"]["closed_at"] is None and by_id["T-7"]["archived"] is True
    dup = by_id["T-8"]
    assert dup["title"] == "Дубликат" and dup["status"] == "Cancelled"
    assert dup["closed_at"] == dup["created_at"]  # final without end_date → created_at
    assert by_id["T-9"]["title"] == "Без id" and by_id["T-9"]["start_date"] is None
    assert [i["value"] for i in dicts["stream"]] == ["КЧ МК", "КЧ ММ", "Марафон", "Новый"]
    assert len(dicts["priority"]) == 3
    with db.read_conn(settings.db_path) as conn:
        assert db.get_meta(conn, "next_task_num") == "10"
    t = await create(proc, title="После импорта")
    assert t["id"] == "T-10"
    assert [e["seq"] for e in all_events(settings)] == list(range(1, seq + 2))


async def test_import_accepts_mapping(proc, settings):
    r = await proc.submit_internal("import.replace", {"tasks": [{"id": "T-3", "title": "x"}], "dicts": {}}, "Аида")
    assert r["summary"]["tasks"] == 1
    with pytest.raises(CommandError):
        await proc.submit_internal("nope", {}, "Аида")


# ─── queue behaviour ─────────────────────────────────────────────────────────

async def test_queue_full_503_and_drain_on_stop(settings):
    hub = Hub()
    await hub.start()
    p = EventProcessor(settings, hub, queue_maxsize=2, batch_max=1)
    await p.start()
    gate = threading.Event()
    loop = asyncio.get_running_loop()
    blocker = loop.run_in_executor(p._executor, gate.wait)  # occupy the writer thread
    first = asyncio.ensure_future(p.submit(new_cmd("task.create", data={"title": "1"}), "Аида", True))
    await asyncio.sleep(0.05)  # worker takes #1 and waits for the executor
    queued = [asyncio.ensure_future(p.submit(new_cmd("task.create", data={"title": str(i)}), "Аида", True))
              for i in (2, 3)]
    await asyncio.sleep(0.01)
    assert p.queue_size == 2
    e = await expect_error(p.submit(new_cmd("task.create", data={"title": "4"}), "Аида", True), 503, "busy")
    assert "перегружен" in e.message
    gate.set()
    await blocker
    stop = asyncio.ensure_future(p.stop())
    results = await asyncio.gather(first, *queued)
    await stop
    assert [r["task"]["id"] for r in results] == ["T-1", "T-2", "T-3"]
    await expect_error(p.submit(new_cmd("task.create", data={"title": "5"}), "Аида", True), 503, "unavailable")
    hub.close()


async def test_publish_after_commit_then_resolve(settings):
    seen = []

    class SpyHub(Hub):
        def publish(self, event):
            with db.read_conn(settings.db_path) as conn:  # must already be committed
                seen.append((event["seq"], db.max_seq(conn)))
            super().publish(event)

    hub = SpyHub()
    await hub.start()
    p = EventProcessor(settings, hub)
    await p.start()
    try:
        r = await p.submit(new_cmd("task.create", data={"title": "x"}), "Аида", True)
        assert seen == [(1, 1)] and r["seq"] == 1
    finally:
        hub.close()
        await p.stop()


async def test_cancelled_caller_still_processed(proc, settings):
    c = new_cmd("task.create", data={"title": "x"})
    fut = asyncio.ensure_future(proc.submit(c, "Аида", True))
    await asyncio.sleep(0)
    fut.cancel()
    await asyncio.sleep(0.2)
    r = await proc.submit(c, "Аида", True)
    assert r["result"] == "duplicate"


# ─── regressions (adversarial review) ────────────────────────────────────────

def history(settings, task_id):
    with db.read_conn(settings.db_path) as conn:
        return db.task_history(conn, task_id)


async def test_dict_upsert_rejects_non_finite_extra(proc, settings):
    import math
    for bad in (math.nan, math.inf, 10**400):
        e = await expect_error(proc.submit(new_cmd("dict.upsert", kind="stream", value="КЧ ММ",
                                                   patch={"extra": {"x": bad}}), "Аида", True), 422, "validation")
        assert "extra.x" in e.details
    await expect_error(proc.submit(new_cmd("dict.upsert", kind="stream", value="КЧ ММ",
                                           patch={"sort_order": 10**400}), "Аида", True), 422)
    assert all_events(settings) == []  # nothing committed
    db.snapshot(settings.db_path)


async def test_import_sanitizes_extra_bools_and_numbers(proc, settings):
    import math
    dicts = domain.default_dicts()
    dicts["status"][0].update(extra={"era": "red", "x": math.nan, "deep": {"a": 1}})
    dicts["status"].append({"value": "S", "final": "false", "active": "false", "sort_order": math.nan})
    dicts["status"].append({"value": "F", "final": "да", "sort_order": 10**400})
    dicts["person"][0]["extra"] = {"era": "bogus", "login": "i.ivanov"}
    r = await proc.submit_internal("import.replace", {"tasks": [], "dicts": dicts,
                                                      "summary": {"bad": math.nan, "ok": 1}}, "Аида")
    assert r["summary"]["ok"] == 1 and "bad" not in r["summary"]
    assert any("Backlog" in w and "x" in w and "deep" in w for w in r["warnings"])
    _, d, _ = db.snapshot(settings.db_path)  # would raise if anything non-finite were stored
    st = {i["value"]: i for i in d["status"]}
    assert st["Backlog"]["extra"] == {"era": "red"}
    assert st["S"]["final"] is False and st["S"]["active"] is False and st["S"]["sort_order"] == 7.0
    assert st["F"]["final"] is True and st["F"]["sort_order"] == 8.0
    assert d["person"][0]["extra"] == {"login": "i.ivanov"}


async def test_import_out_of_range_ids_get_new_ids(proc, settings):
    tasks = [{"id": "T-99999999999999999999", "title": "огромный id"},
             {"id": "T-5", "num": 10**30, "title": "огромный num"},
             {"id": "T-" + "9" * 5000, "title": "очень длинный id"},
             {"id": "T-3", "title": "обычная", "rank": 10**400}]
    r = await proc.submit_internal("import.replace", {"tasks": tasks, "dicts": {}}, "Аида")
    assert r["summary"]["tasks"] == 4
    assert sum("присвоен новый" in w for w in r["warnings"]) == 3
    by_title = {t["title"]: t for t in db.snapshot(settings.db_path)[0]}
    assert by_title["обычная"]["id"] == "T-3" and by_title["обычная"]["rank"] == 4.0
    assert sorted(by_title[k]["num"] for k in ("огромный id", "огромный num", "очень длинный id")) == [4, 5, 6]


async def test_import_never_reuses_ids_and_scopes_history(proc, settings):
    """Regression: import used to reset next_task_num to max(file)+1, so ids created
    after the export were reused and their history mixed two unrelated tasks."""
    for i in range(3):
        await create(proc, title=f"t{i}")
    exported = {"tasks": [{"id": "T-1", "title": "t0"}, {"id": "T-2", "title": "t1"}], "dicts": {}}
    await create(proc, title="секретная старая задача")  # T-4
    await proc.submit(upd("T-4", "comment", None, "old comment"), "Аида", False)
    c1 = new_cmd("task.create", data={"title": "created before the import"})  # T-5
    await proc.submit(c1, "Аида", False)
    assert [e["type"] for e in history(settings, "T-1")] == ["task.created"]
    await proc.submit_internal("import.replace", exported, "Аида")
    with db.read_conn(settings.db_path) as conn:
        assert db.get_meta(conn, "next_task_num") == "6"
    t = await create(proc, title="brand new")
    assert t["id"] == "T-6"
    assert [e["type"] for e in history(settings, "T-6")] == ["task.created"]
    # events of a previous incarnation of an imported id are not its history
    assert history(settings, "T-1") == []
    await proc.submit(upd("T-1", "comment", None, "после импорта"), "Аида", False)
    assert [e["type"] for e in history(settings, "T-1")] == ["task.updated"]
    # a retried pre-import command is a duplicate, but must not return another task
    r = await proc.submit(c1, "Аида", False)
    assert r["result"] == "duplicate" and r["task"] is None
    # an import whose file has no ids continues after everything ever allocated
    r = await proc.submit_internal("import.replace", {"tasks": [{"title": "без id"}], "dicts": {}}, "Аида")
    assert [t["id"] for t in db.snapshot(settings.db_path)[0]] == ["T-7"]


async def test_import_created_at_rules(proc, settings):
    from datetime import date, datetime
    tasks = [
        {"id": "T-1", "title": "будущее", "status": "Done", "end_date": "2026-01-01",
         "created_at": "2099-01-01T10:00:00Z"},
        {"id": "T-2", "title": "дата", "created_at": date(2026, 3, 2)},
        {"id": "T-3", "title": "наивное время", "created_at": datetime(2026, 3, 2, 12, 0)},
        {"id": "T-4", "title": "мусор", "created_at": "вчера"},
    ]
    now = domain.now_iso()
    await proc.submit_internal("import.replace", {"tasks": tasks, "dicts": {}}, "Аида")
    by_id = {t["id"]: t for t in db.snapshot(settings.db_path)[0]}
    assert by_id["T-1"]["created_at"] <= domain.now_iso() and by_id["T-1"]["created_at"] >= now
    assert by_id["T-1"]["closed_at"] <= domain.now_iso()  # never in the future
    assert by_id["T-2"]["created_at"] == "2026-03-01T21:00:00.000Z"  # midnight Moscow
    assert by_id["T-3"]["created_at"] == "2026-03-02T09:00:00.000Z"  # naive = TRACKER_TZ
    assert by_id["T-4"]["created_at"] >= now


async def test_import_keeps_someone_able_to_log_in(proc, settings):
    dicts = {"person": [{"value": "Аида", "active": False}, {"value": "Иван", "active": "нет"}]}
    r = await proc.submit_internal("import.replace", {"tasks": [], "dicts": dicts}, "Аида")
    assert any("активного исполнителя" in w for w in r["warnings"])
    assert all(p["active"] for p in db.snapshot(settings.db_path)[1]["person"])


async def test_dict_rename_emits_task_events(proc, settings):
    """Regression: the cascade bumped versions without any task event (history gaps)."""
    t1 = await create(proc, title="A", stream="Наем")
    await create(proc, title="B", stream="КЧ МК")
    r = await proc.submit(new_cmd("dict.rename", kind="stream", old="Наем", new="Найм"), "Андрей", True)
    evs = all_events(settings)
    assert [e["type"] for e in evs[-2:]] == ["dict.renamed", "task.updated"]
    assert r["seq"] == evs[-2]["seq"] and [e["seq"] for e in evs] == list(range(1, len(evs) + 1))
    tu = evs[-1]
    assert tu["entity_id"] == t1["id"] and tu["version"] == 2 and tu["cmd_id"] is None
    assert tu["payload"]["changes"] == {"stream": ["Наем", "Найм"]} and tu["payload"]["task"]["stream"] == "Найм"
    hist = history(settings, t1["id"])
    assert [(e["type"], e["version"]) for e in hist] == [("task.updated", 2), ("task.created", 1)]
    # the history route serves tasks only, never dict entities
    assert history(settings, "stream:Найм") == []


async def test_person_lockout_guards(settings):
    hub = Hub()
    await hub.start()
    p = EventProcessor(dataclasses.replace(settings, admins=frozenset({"Андрей"})), hub)
    await p.start()
    try:
        def deact(value):
            return new_cmd("dict.upsert", kind="person", value=value, patch={"active": False})
        e = await expect_error(p.submit(deact("Андрей"), "Андрей", True), 409, "lockout")
        assert "самого себя" in e.message
        await expect_error(p.submit(new_cmd("dict.delete", kind="person", value="Андрей"), "Андрей", True), 409, "lockout")
        # the last TRACKER_ADMINS name can't be switched off or renamed away by someone else either
        await expect_error(p.submit(deact("Андрей"), "Аида", True), 409, "lockout")
        e = await expect_error(p.submit(new_cmd("dict.rename", kind="person", old="Андрей", new="Андрей К."),
                                        "Аида", True), 409, "lockout")
        assert "TRACKER_ADMINS" in e.message
        # others: fine; renaming yourself is fine too (you log in under the new name)
        assert (await p.submit(deact("Иван"), "Андрей", True))["result"] == "applied"
        assert (await p.submit(new_cmd("dict.rename", kind="person", old="Аида", new="Аида А."),
                               "Аида", True))["result"] == "applied"
        # an already inactive person can be deleted / renamed freely
        assert (await p.submit(new_cmd("dict.delete", kind="person", value="Иван"), "Андрей", True))["result"] == "applied"
    finally:
        hub.close()
        await p.stop()


async def test_last_active_person_guard(proc):
    names = [n for n in domain.DEFAULT_ERA_MAP if n != "Аида"]
    for n in names:
        r = await proc.submit(new_cmd("dict.upsert", kind="person", value=n, patch={"active": False}), "Аида", True)
        assert r["result"] == "applied"
    # «Аида» is the last active person: nobody (not even a CLI/other actor) may switch her off
    e = await expect_error(proc.submit(new_cmd("dict.upsert", kind="person", value="Аида",
                                               patch={"active": False}), "cli", True), 409, "lockout")
    assert "хотя бы один" in e.message
