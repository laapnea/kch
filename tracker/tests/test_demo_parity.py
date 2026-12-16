"""The static demo's in-browser backend (demo/src/processor.js) against the server's command processor
(kch_tracker/processor.py): the same ~80 commands — valid and invalid, every command type, CAS conflicts,
duplicates, closed_at, dictionary cascades and lock-outs — on the same demo database must give the same
responses (results, error codes, Russian messages, details) and the same final tasks, dictionaries, meta and
event log. Also checks that scripts/demo_data.py is deterministic for an anchor date.

Needs `node` (skipped otherwise). Run: python -m pytest -q tests/test_demo_parity.py
"""

from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
from datetime import date
from pathlib import Path

import pytest

from kch_tracker import db
from kch_tracker.processor import CommandError, execute_command

TRACKER = Path(__file__).resolve().parents[1]
NODE = shutil.which("node")
ANCHOR = date(2026, 10, 1)

RUNNER = r"""
import { readFileSync } from 'node:fs';
const { executeCommand, CommandError } = await import(process.argv[1]);
const input = JSON.parse(readFileSync(0, 'utf8'));
let db = input.db;
const results = [];
for (const step of input.steps) {
  const copy = JSON.parse(JSON.stringify(db)); // like the browser: a fresh copy, kept only on success
  try {
    const [resp] = executeCommand(copy, step.cmd, step.actor, true, { now: step.now });
    db = copy;
    results.push({ ok: resp });
  } catch (e) {
    if (!(e instanceof CommandError)) throw e;
    results.push({ status: e.status, body: e.body() });
  }
}
process.stdout.write(JSON.stringify({ results, db }));
"""


def _demo_data():
    spec = importlib.util.spec_from_file_location("kch_demo_data", TRACKER / "scripts" / "demo_data.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


demo_data = _demo_data()


def steps_for(seed: dict) -> list[tuple[str, object]]:
    """(actor, command) — written against the seed's known values."""
    t = {x["id"]: x for x in seed["tasks"]}
    s: list[tuple[str, object]] = []

    def add(cmd, actor="Аида"):
        s.append((actor, cmd))

    n = iter(range(1, 1000))

    def cid():
        return f"p-{next(n):03d}"

    # envelope
    add({})
    add({"cmd_id": "", "type": "task.create"})
    add({"cmd_id": "x" * 65, "type": "task.create"})
    add({"cmd_id": cid(), "type": "task.nope"})
    add({"cmd_id": cid()})
    add([1, 2])
    # task.create
    add({"cmd_id": cid(), "type": "task.create"})
    add({"cmd_id": cid(), "type": "task.create", "data": []})
    add({"cmd_id": cid(), "type": "task.create", "data": {}})
    add({"cmd_id": cid(), "type": "task.create", "data": {"title": "   "}})
    add({"cmd_id": cid(), "type": "task.create", "data": {"title": "я" * 501}})
    add({"cmd_id": cid(), "type": "task.create", "data": {
        "title": "ok", "status": "Nope", "owner": "Никто", "deadline": "2026-13-01", "start_date": "01.10.2026",
        "archived": "может быть", "rank": "abc", "id": "T-1", "jira": True}})
    add({"cmd_id": "create-1", "type": "task.create", "data": {
        "title": "Новая\r\nстрока\u0007 😀", "jira": 12345, "progress": 5.0, "comment": "  ", "status": None, "rank": None,
        "depends_on": "T-1, T-2"}})
    add({"cmd_id": cid(), "type": "task.create", "data": {"title": "Сразу готово", "status": "Done", "archived": "да",
                                                          "rank": 0.5, "owner": "Иван", "stream": "Наем"}}, "Иван")
    add({"cmd_id": "create-1", "type": "task.create", "data": {"title": "повтор"}})
    add({"cmd_id": cid(), "type": "task.create", "data": {"title": "по умолчанию", "end_date": "2026-02-29"}})
    add({"cmd_id": cid(), "type": "task.create", "data": {"title": "високосный", "end_date": "2028-02-29", "rank": 1e3}})
    # task.update: shapes
    add({"cmd_id": cid(), "type": "task.update", "changes": {"title": {"to": "x"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"title": "x"}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"title": {"from": "x"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "force": "yes", "changes": {"title": {"to": "x"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-9999", "changes": {"id": {"to": "x"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"id": {"to": "x"}, "version": {"to": 3}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"deadline": {"from": None, "to": "31.12.2026"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"status": {"from": "Backlog", "to": "Nope"}}})
    # task.update: CAS
    t5 = t["T-5"]
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"status": {"from": "Review", "to": "In Progress"}}}, "Юля")
    add({"cmd_id": "partial-1", "type": "task.update", "task_id": "T-5", "changes": {
        "status": {"from": "Review", "to": "In Progress"}, "progress": {"from": t5["progress"], "to": "Половина"}}}, "Юля")
    add({"cmd_id": "partial-1", "type": "task.update", "task_id": "T-5", "changes": {"title": {"to": "что угодно"}}}, "Юля")
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"progress": {"from": "x", "to": "Половина"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"status": {"from": " Backlog ", "to": "In Progress"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"priority": {"to": "1 - Высокий"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "force": True, "changes": {"priority": {"to": "1 - Высокий"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"status": {"from": "In Progress", "to": "Done"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"status": {"from": "Done", "to": "Cancelled"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"status": {"from": "Cancelled", "to": "Backlog"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {
        "archived": {"from": False, "to": "да"}, "rank": {"from": t5["rank"], "to": -3}, "jira": {"from": None, "to": 1.5}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-1", "changes": {"progress": {"from": "старое", "to": "моё"}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-2", "changes": {
        "start_date": {"from": t["T-2"]["start_date"], "to": "  "}, "deadline": {"from": "garbage", "to": None}}})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-3", "changes": {"owner": {"from": t["T-3"]["owner"], "to": None}}})
    # task.delete
    add({"cmd_id": cid(), "type": "task.delete"})
    add({"cmd_id": cid(), "type": "task.delete", "task_id": "T-404"})
    add({"cmd_id": "del-1", "type": "task.delete", "task_id": "T-7"})
    add({"cmd_id": "del-1", "type": "task.delete", "task_id": "T-7"})
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-7", "changes": {"title": {"to": "x"}}})
    # dict.upsert
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "nope", "value": "x"})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "stream", "value": "  "})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "stream", "value": "x", "patch": []})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "stream", "value": "x", "patch": {"foo": 1}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "stream", "value": "x", "patch": {"color": "red"}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "stream", "value": "x", "patch": {"active": "yes"}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "stream", "value": "x", "patch": {"sort_order": "1"}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "stream", "value": " Новый стрим ", "patch": {"color": "#abcdef"}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "stream", "value": "Новый стрим", "patch": {"color": "#ABCDEF"}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "type", "value": "Ещё тип", "patch": {"sort_order": 0.5, "extra": {"note": "x"}}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "status", "value": "Архивировано", "patch": {"final": True, "color": None}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "person", "value": "Иван", "patch": {"extra": {"login": " ivan "}}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "person", "value": "Иван", "patch": {"extra": {"login": None}}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "person", "value": "Иван", "patch": {"extra": {"era": "nope"}}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "person", "value": "Иван",
         "patch": {"extra": {f"k{i}": i for i in range(33)}}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "person", "value": "Иван", "patch": {"extra": {"x": [1]}}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "person", "value": "Аида", "patch": {"active": False}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "person", "value": "Саша", "patch": {"active": False}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "person", "value": "Саша", "patch": {"active": False}})
    add({"cmd_id": cid(), "type": "dict.upsert", "kind": "person", "value": "Гость", "patch": {}})
    # dict.rename
    add({"cmd_id": cid(), "type": "dict.rename", "kind": "stream", "old": "Нет такого", "new": "x"})
    add({"cmd_id": cid(), "type": "dict.rename", "kind": "stream", "old": "Наем", "new": "Наем"})
    add({"cmd_id": cid(), "type": "dict.rename", "kind": "stream", "old": "Наем", "new": "КЧ ММ"})
    add({"cmd_id": cid(), "type": "dict.rename", "kind": "stream", "old": "Наем", "new": "  Найм "})
    add({"cmd_id": cid(), "type": "dict.rename", "kind": "person", "old": "Юля", "new": "Юлия"})
    add({"cmd_id": cid(), "type": "dict.rename", "kind": "person", "old": "Даня", "new": "Даниил"}, "Даня")
    add({"cmd_id": cid(), "type": "dict.rename", "kind": "status", "old": "Review", "new": ""})
    # dict.reorder
    add({"cmd_id": cid(), "type": "dict.reorder", "kind": "priority", "values": "3 - Низкий"})
    add({"cmd_id": cid(), "type": "dict.reorder", "kind": "priority", "values": ["3 - Низкий", "3 - Низкий"]})
    add({"cmd_id": cid(), "type": "dict.reorder", "kind": "priority", "values": ["4 - Нет"]})
    add({"cmd_id": cid(), "type": "dict.reorder", "kind": "priority", "values": ["3 - Низкий", "1 - Высокий"]})
    add({"cmd_id": cid(), "type": "dict.reorder", "kind": "priority", "values": ["3 - Низкий", "1 - Высокий"]})
    add({"cmd_id": cid(), "type": "dict.reorder", "kind": "status", "values": []})
    # dict.delete
    add({"cmd_id": cid(), "type": "dict.delete", "kind": "stream", "value": "КЧ ММ"})
    add({"cmd_id": cid(), "type": "dict.delete", "kind": "stream", "value": "Нет такого"})
    add({"cmd_id": cid(), "type": "dict.delete", "kind": "stream", "value": "Новый стрим"})
    add({"cmd_id": cid(), "type": "dict.delete", "kind": "person", "value": "Гость"}, "Гость")
    add({"cmd_id": cid(), "type": "dict.delete", "kind": "person", "value": "Гость"})
    # person.prefs
    add({"cmd_id": cid(), "type": "person.prefs", "patch": {}})
    add({"cmd_id": cid(), "type": "person.prefs", "patch": {"color": "x"}})
    add({"cmd_id": cid(), "type": "person.prefs", "patch": {"era": "nope"}})
    add({"cmd_id": cid(), "type": "person.prefs", "patch": {"era": "folklore"}})
    add({"cmd_id": cid(), "type": "person.prefs", "patch": {"era": "folklore"}})
    add({"cmd_id": cid(), "type": "person.prefs", "patch": {"era": None}})
    add({"cmd_id": cid(), "type": "person.prefs", "patch": {"era": "1989"}}, "Призрак")
    # the renamed / deleted values afterwards
    add({"cmd_id": cid(), "type": "task.update", "task_id": "T-5", "changes": {"owner": {"from": "Юля", "to": "Юлия"}}})
    add({"cmd_id": cid(), "type": "task.create", "data": {"title": "после переименования", "owner": "Юля"}})
    return s


@pytest.fixture(scope="module")
def seeded(tmp_path_factory):
    path = tmp_path_factory.mktemp("parity") / "demo.sqlite3"
    demo_data.seed_db(path, ANCHOR)
    return path, demo_data.dump(path, ANCHOR)


def _normalized(obj):
    return json.loads(json.dumps(obj, ensure_ascii=False))


@pytest.mark.skipif(NODE is None, reason="node is not installed")
def test_demo_processor_matches_the_server_processor(seeded):
    path, seed = seeded
    steps = steps_for(seed)
    nows = [f"2026-10-01T10:{i // 60:02d}:{i % 60:02d}.000Z" for i in range(len(steps))]

    # the server's processor
    py_results = []
    conn = db.connect(path)
    try:
        for (actor, cmd), now in zip(steps, nows, strict=True):
            try:
                with db.write_tx(conn):
                    resp, _events = execute_command(conn, cmd, actor, True, now=now)
                py_results.append({"ok": resp})
            except CommandError as e:
                py_results.append({"status": e.status, "body": e.body()})
    finally:
        conn.close()
    py_final = demo_data.dump(path, ANCHOR)

    # the demo's processor (node), from the dump of the same seed
    js_db = {**seed, "seq": seed["events"][-1]["seq"]}
    payload = json.dumps({"db": js_db, "steps": [{"actor": a, "cmd": c, "now": now} for (a, c), now in zip(steps, nows, strict=True)]},
                         ensure_ascii=False)
    proc = subprocess.run([NODE, "--input-type=module", "-e", RUNNER, (TRACKER / "demo/src/processor.js").as_uri()],
                          input=payload, capture_output=True, text=True, timeout=60, check=False)
    assert proc.returncode == 0, proc.stderr
    out = json.loads(proc.stdout)
    js_results, js_final = out["results"], out["db"]

    assert len(js_results) == len(py_results)
    py_results = _normalized(py_results)
    for i, (py, jsr) in enumerate(zip(py_results, js_results, strict=True)):
        assert jsr == py, f"step {i}: {steps[i]}\n  server: {py}\n  demo:   {jsr}"
    kinds = {r.get("ok", {}).get("result") or r.get("body", {}).get("error") for r in py_results}
    assert {"applied", "partial", "conflict", "noop", "duplicate", "malformed", "validation", "not_found",
            "dict_conflict", "dict_in_use", "lockout"} <= kinds

    py_final = _normalized(py_final)
    assert js_final["tasks"] == py_final["tasks"]
    assert js_final["dicts"] == py_final["dicts"]
    assert js_final["events"] == py_final["events"]
    assert js_final["meta"]["next_task_num"] == py_final["meta"]["next_task_num"]
    assert js_final["seq"] == py_final["events"][-1]["seq"]


def test_demo_data_is_deterministic_and_synthetic(seeded):
    _path, seed = seeded
    again = demo_data.build(ANCHOR)
    assert json.dumps(again, ensure_ascii=False) == json.dumps(seed, ensure_ascii=False)
    assert seed["anchor"] == "2026-10-01" and seed["events"][0]["type"] == "import.done"
    assert seed["events"][0]["payload"]["summary"]["source"] == "demo"
    # every scripted edit went through the processor (gapless seqs, one per command, all after the import)
    assert [e["seq"] for e in seed["events"]] == list(range(1, len(seed["events"]) + 1))
    assert all(e["cmd_id"].startswith("demo-") for e in seed["events"][1:])
    assert max(e["ts"] for e in seed["events"]) < "2026-10-01"  # nothing «in the future» of the anchor day
