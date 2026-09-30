"""EventProcessor unit tests: every command type, CAS branches, idempotency, import."""

from __future__ import annotations

import asyncio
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
                               "by": "Андрей", "at": r["task"]["updated_at"]}]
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
