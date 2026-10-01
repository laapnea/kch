"""Sync core in a real browser, through the headless harness (static/dev/sync.html → window.__kch):
live updates, CAS merge / conflicts, offline outbox (+ reload), server restart catch-up,
SSE blocked → polling, import / resync → re-bootstrap, server history going back, 401.

Run: python -m pytest -q -m e2e tests/e2e/test_sync_core.py
"""

from __future__ import annotations

import shutil
import time

import httpx
import pytest

from .helpers import js_function, open_harness, shot, wait_js

pytestmark = pytest.mark.e2e

E2E_PORTS = range(18100, 18105)
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


# ─── helpers ─────────────────────────────────────────────────────────────────

def js(page, expr: str, arg=None):
    """Evaluate an expression (or a `(arg) => …` function) in the page."""
    return page.evaluate(js_function(expr), arg)


def status(page) -> dict:
    return js(page, "window.__kch.status()")


def vtask(page, task_id: str) -> dict:
    return js(page, "(id) => window.__kch.task(id)", task_id)


def update(page, task_id: str, patch: dict, *, wait: bool = False):
    """actions.updateTask in the page. wait=False: fire and forget (it may stay queued offline)."""
    if wait:
        return js(page, "([id, p]) => window.__kch.actions.updateTask(id, p)", [task_id, patch])
    js(page, "([id, p]) => { window.__kch.actions.updateTask(id, p); return true; }", [task_id, patch])
    return None


def wait_task(page, task_id: str, field: str, value, timeout: float = 10000):
    wait_js(page, "([id, f, v]) => { const t = window.__kch.task(id); return t && t[f] === v; }",
            arg=[task_id, field, value], timeout=timeout)


def other_value(values: list[str], current) -> str:
    return next(v for v in values if v != current)


def history_cmd_ids(api, task_id: str) -> list[str]:
    return [e["cmd_id"] for e in api.history(task_id)]


# ─── tests ───────────────────────────────────────────────────────────────────

def test_live_update_reaches_other_context_under_1s(server, users):
    aida, andrey = users("Аида", "Андрей")
    pa, pb = open_harness(aida), open_harness(andrey)
    tid = js(pa, "window.__kch.sel.visibleTasks(window.__kch.store.getState()).find(t => !t.archived).id")
    js(pa, """(id) => { window.__seenAt = null;
        window.__kch.store.subscribe(() => { const t = window.__kch.task(id);
          if (!window.__seenAt && t && t.title === 'LIVE-1') window.__seenAt = Date.now(); }); return true; }""", tid)
    t0 = js(pb, "(id) => { const t0 = Date.now(); window.__kch.actions.updateTask(id, {title: 'LIVE-1'}); return t0; }", tid)
    seen_at = wait_js(pa, "window.__seenAt", timeout=5000)
    assert seen_at - t0 < 1000, f"live update took {seen_at - t0} ms"
    # the receiver flashes the row (changed by someone else); the author does not
    assert js(pa, "(id) => window.__kch.recent(id)", tid) is True
    wait_task(pb, tid, "title", "LIVE-1")
    assert js(pb, "(id) => window.__kch.recent(id)", tid) is False
    ev = js(pa, "window.__kch.txLog[window.__kch.txLog.length - 1]")
    assert ev["actor"] == "Андрей" and ev["entity_id"] == tid
    # presence: both people are online in both tabs
    wait_js(pa, "window.__kch.store.getState().presence.map(u => u.name).sort().join() === 'Аида,Андрей'")
    shot(pa, "shell-harness-live")


def test_concurrent_edits_of_different_fields_merge(server, users):
    aida, andrey = users("Аида", "Андрей")
    pa, pb = open_harness(aida), open_harness(andrey)
    api = server.api("Аида")
    t = api.first_task()
    tid = t["id"]
    new_status = other_value(api.dict_values("status"), t["status"])
    new_prio = other_value(api.dict_values("priority"), t["priority"])

    aida.context.set_offline(True)
    wait_js(pa, "window.__kch.conn().status === 'offline'")
    update(pa, tid, {"status": new_status})               # built on the OLD snapshot, queued
    wait_js(pa, "window.__kch.conn().pending === 1")
    r = update(pb, tid, {"priority": new_prio}, wait=True)  # lands first
    assert r["result"] == "applied"
    aida.context.set_offline(False)

    for p in (pa, pb):
        wait_task(p, tid, "status", new_status)
        wait_task(p, tid, "priority", new_prio)
    wait_js(pa, "window.__kch.conn().pending === 0")
    assert status(pa)["conflicts"] == 0
    final = api.task(tid)
    assert (final["status"], final["priority"]) == (new_status, new_prio)
    assert final["version"] == t["version"] + 2


def test_same_field_conflict_recorded_once_and_mine_forces(server, users):
    aida, andrey = users("Аида", "Андрей")
    pa, pb = open_harness(aida), open_harness(andrey)
    api = server.api("Аида")
    t = api.first_task()
    tid = t["id"]
    statuses = [s for s in api.dict_values("status") if s != t["status"]]
    mine, theirs = statuses[0], statuses[1]

    aida.context.set_offline(True)
    wait_js(pa, "window.__kch.conn().status === 'offline'")
    update(pa, tid, {"status": mine})
    assert update(pb, tid, {"status": theirs}, wait=True)["result"] == "applied"
    aida.context.set_offline(False)

    wait_js(pa, "window.__kch.store.getState().conflicts.length > 0", timeout=15000)
    wait_js(pa, "window.__kch.conn().status === 'online' && window.__kch.conn().pending === 0")
    time.sleep(0.5)  # no second copy may appear (SSE replay + command response)
    conflicts = js(pa, "window.__kch.store.getState().conflicts")
    assert len(conflicts) == 1, conflicts
    c = conflicts[0]
    assert c["taskId"] == tid
    assert [(x["field"], x["yours"], x["theirs"], x["by"]) for x in c["conflicts"]] == [("status", mine, theirs, "Андрей")]
    assert vtask(pa, tid)["status"] == theirs          # theirs is shown until resolved
    assert api.task(tid)["status"] == theirs

    assert js(pa, "(id) => window.__kch.actions.resolveConflict(id, 'mine')", c["id"]) is True
    assert js(pa, "window.__kch.store.getState().conflicts.length") == 0
    assert api.task(tid)["status"] == mine
    wait_task(pb, tid, "status", mine)
    hist = api.history(tid)
    assert [e["actor"] for e in hist[:2]] == ["Аида", "Андрей"]
    assert hist[0]["payload"]["changes"]["status"] == [theirs, mine]


def test_offline_edits_queue_survive_reload_and_flush_once(server, user):
    aida = user("Аида")
    pa = open_harness(aida)
    api = server.api("Аида")
    t = api.first_task()
    tid = t["id"]
    new_status = other_value(api.dict_values("status"), t["status"])
    before = history_cmd_ids(api, tid)

    aida.context.set_offline(True)
    wait_js(pa, "window.__kch.conn().status === 'offline'")
    update(pa, tid, {"title": "Офлайн-правка"})
    update(pa, tid, {"status": new_status})
    update(pa, tid, {"comment": "написано без сети"})
    wait_js(pa, "window.__kch.conn().pending === 3")
    vt = vtask(pa, tid)
    assert (vt["title"], vt["status"], vt["comment"]) == ("Офлайн-правка", new_status, "написано без сети")
    assert sorted(vt["_optimistic"]) == ["comment", "status", "title"]
    queued = js(pa, "JSON.parse(localStorage.getItem('kch_outbox'))")
    assert [c["type"] for c in queued] == ["task.update"] * 3
    cmd_ids = [c["cmd_id"] for c in queued]
    assert len(set(cmd_ids)) == 3
    time.sleep(1.5)  # a few retries while offline must not send / duplicate anything
    shot(pa, "shell-harness-offline")

    # reload while the server is still unreachable (static files load, api/* fails)
    pa.route("**/api/**", lambda route: route.abort())
    aida.context.set_offline(False)
    pa.reload()
    wait_js(pa, "window.__kch && window.__kch.status().boot === 'offline'", timeout=10000)
    assert [c["cmd_id"] for c in js(pa, "JSON.parse(localStorage.getItem('kch_outbox'))")] == cmd_ids
    assert js(pa, "window.__kch.ready") is False

    pa.unroute("**/api/**")
    js(pa, "window.dispatchEvent(new Event('online')) || true")  # skip the boot backoff wait
    wait_js(pa, "window.__kch.ready === true && window.__kch.conn().pending === 0", timeout=15000)
    wait_js(pa, "localStorage.getItem('kch_outbox') === null")

    after = history_cmd_ids(api, tid)
    new = after[: len(after) - len(before)]
    assert sorted(new) == sorted(cmd_ids), (new, cmd_ids)          # each command applied exactly once
    assert list(reversed(new)) == cmd_ids                          # in order
    final = api.task(tid)
    assert (final["title"], final["status"], final["comment"]) == ("Офлайн-правка", new_status, "написано без сети")
    wait_task(pa, tid, "comment", "написано без сети")
    assert "_optimistic" not in vtask(pa, tid)


def test_server_restart_reconnects_and_catches_up_without_reload(server, user):
    aida = user("Аида")
    pa = open_harness(aida)
    boot_id = js(pa, "window.__kch.bootId")
    seq0 = status(pa)["seq"]
    server.stop()
    wait_js(pa, "window.__kch.conn().status !== 'online'", timeout=10000)
    server.start()
    api = server.api("Андрей")
    tasks = api.tasks()[:3]
    for i, t in enumerate(tasks):   # made right after the restart, before the page reconnects
        api.update(t["id"], "title", f"После рестарта {i}")
    target = api.seq()
    wait_js(pa, f"window.__kch.status().seq >= {target}", timeout=30000)
    wait_js(pa, "window.__kch.conn().status === 'online'", timeout=15000)
    for i, t in enumerate(tasks):
        assert vtask(pa, t["id"])["title"] == f"После рестарта {i}"
    assert js(pa, "window.__kch.bootId") == boot_id, "the page reloaded"
    seqs = js(pa, "window.__kch.txLog.map(e => e.seq)")
    assert [s for s in seqs if s > seq0] == list(range(seq0 + 1, target + 1)), "missed or duplicated events"
    info = js(pa, "window.__kch.sync.info()")
    assert info["errors"] >= 1 and info["bootstraps"] == 1


def test_eventsource_blocked_falls_back_to_polling(server, user):
    aida = user("Аида")
    aida.context.route("**/api/stream*", lambda route: route.abort())
    t_open = time.monotonic()
    pa = open_harness(aida, timeout=20000)
    wait_js(pa, "window.__kch.conn().mode === 'polling' && window.__kch.conn().status === 'online'", timeout=20000)
    assert time.monotonic() - t_open < 15
    api = server.api("Андрей")
    t = api.first_task()
    t0 = time.monotonic()
    api.update(t["id"], "title", "Через опрос")
    wait_task(pa, t["id"], "title", "Через опрос", timeout=8000)
    assert time.monotonic() - t0 < 6
    # own commands still work (they never used the stream)
    t2 = api.tasks()[1]
    assert update(pa, t2["id"], {"comment": "из режима опроса"}, wait=True)["result"] == "applied"
    assert api.task(t2["id"])["comment"] == "из режима опроса"
    info = js(pa, "window.__kch.sync.info()")
    assert info["mode"] == "polling" and info["polls"] >= 1 and info["hellos"] == 0
    # presence still reported through the heartbeat
    wait_js(pa, "window.__kch.store.getState().presence.some(u => u.name === 'Аида')")


def test_import_and_resync_rebootstrap(server, user):
    aida = user("Аида")
    pa = open_harness(aida)
    api = server.api("Аида")
    assert js(pa, "window.__kch.bootstraps") == 1

    # import.done (tx) → needsResync → re-bootstrap (the stream stays up)
    xlsx = api.http.get("api/export.xlsx").content
    changed = api.first_task()
    api.update(changed["id"], "title", "Будет перезаписано импортом")
    r = api.http.post("api/admin/import?mode=replace", content=xlsx, headers={"Content-Type": XLSX_MIME}, timeout=60)
    assert r.status_code == 200, r.text
    wait_js(pa, "window.__kch.bootstraps === 2 && !window.__kch.store.getState().needsResync", timeout=15000)
    server_seq = api.seq()
    wait_js(pa, f"window.__kch.status().seq === {server_seq}")
    assert vtask(pa, changed["id"])["title"] == changed["title"]
    assert status(pa)["tasks"] == len(api.bootstrap()["tasks"])

    # SSE `resync` frame (resume point ahead of the server) → re-bootstrap → stream re-opened
    js(pa, "window.__kch.sync.reconnect({since: window.__kch.store.getState().seq + 1000}) || true")
    wait_js(pa, "window.__kch.bootstraps === 3", timeout=15000)
    wait_js(pa, "window.__kch.conn().status === 'online' && window.__kch.conn().mode === 'sse'", timeout=15000)
    assert status(pa)["seq"] == server_seq
    t = api.first_task()
    api.update(t["id"], "title", "После ресинка")
    wait_task(pa, t["id"], "title", "После ресинка", timeout=5000)


def test_server_history_going_back_triggers_hard_resync(server, user):
    """A restored backup (server seq < client seq) must not loop on `resync`."""
    aida = user("Аида")
    pa = open_harness(aida)
    db = server.data_dir / "tracker.sqlite3"
    backup = server.data_dir / "backup"
    backup.mkdir()
    server.stop()
    for f in server.data_dir.glob("tracker.sqlite3*"):
        shutil.copy2(f, backup / f.name)
    server.start()
    api = server.api("Андрей")
    t = api.first_task()
    for i in range(3):
        api.update(t["id"], "title", f"Будет потеряно {i}")
    wait_task(pa, t["id"], "title", "Будет потеряно 2", timeout=30000)
    high = status(pa)["seq"]
    server.stop()
    for f in server.data_dir.glob("tracker.sqlite3*"):
        f.unlink()
    for f in backup.glob("tracker.sqlite3*"):
        shutil.copy2(f, db.parent / f.name)
    server.start()
    api2 = server.api("Андрей")
    low = api2.seq()
    assert low < high
    wait_js(pa, f"window.__kch.status().seq === {low} && window.__kch.conn().status === 'online'", timeout=30000)
    assert vtask(pa, t["id"])["title"] == t["title"]
    info = js(pa, "window.__kch.sync.info()")
    assert info["hardResyncs"] >= 1
    time.sleep(1.0)
    assert js(pa, "window.__kch.sync.info().bootstraps") == info["bootstraps"], "resync loop"
    api2.update(t["id"], "title", "Новая история")
    wait_task(pa, t["id"], "title", "Новая история", timeout=8000)


def test_401_sets_unauthenticated_and_keeps_the_outbox_for_relogin(server, user):
    aida = user("Аида")
    pa = open_harness(aida)
    api = server.api("Аида")
    t = api.first_task()
    aida.context.clear_cookies()
    update(pa, t["id"], {"title": "После перелогина"})
    wait_js(pa, "window.__kch.store.getState().auth === 'unauthenticated'", timeout=10000)
    st = status(pa)
    assert st["pending"] == 1 and st["conn"] == "offline"
    assert js(pa, "window.__kch.sync.active") is False
    assert len(js(pa, "JSON.parse(localStorage.getItem('kch_outbox'))")) == 1
    assert api.task(t["id"])["title"] == t["title"]
    # a stream / poll after the 401 does not bring the session back by itself
    time.sleep(1.0)
    assert js(pa, "window.__kch.store.getState().auth") == "unauthenticated"

    r = js(pa, "window.__kch.actions.login('Аида')")
    assert r["ok"] is True
    wait_js(pa, "window.__kch.store.getState().auth === 'authenticated' && window.__kch.conn().pending === 0", timeout=15000)
    wait_js(pa, "window.__kch.conn().status === 'online'")
    assert api.task(t["id"])["title"] == "После перелогина"
    assert sum(1 for e in api.history(t["id"]) if e["payload"].get("changes", {}).get("title")) == 1


def test_login_wrong_password_and_presence_viewing(server_factory, user):
    srv = server_factory(env={"TRACKER_PASSWORD": "секрет"})
    anon = user(None, srv=srv)
    page = anon.goto("dev/sync.html")
    wait_js(page, "window.__kch && window.__kch.store.getState().auth === 'unauthenticated'")
    bad = js(page, "window.__kch.actions.login('Аида', 'не тот')")
    assert bad["ok"] is False and "пароль" in bad["message"].lower()
    assert js(page, "window.__kch.store.getState().auth") == "unauthenticated"
    good = js(page, "window.__kch.actions.login('Аида', 'секрет')")
    assert good["ok"] is True and good["me"]["name"] == "Аида"
    wait_js(page, "window.__kch.conn().status === 'online'")
    # ?task= in the hash → presence "viewing" (what the side peek does in the app)
    api = srv.api("Андрей")
    t = api.first_task()
    js(page, "(id) => { window.__kch.router.openTask(id); return true; }", t["id"])
    deadline = time.monotonic() + 5
    users: list = []
    while time.monotonic() < deadline:
        r = api.http.post("api/presence", json={"client_id": "probe-e2e"})
        if r.status_code == 429:  # heartbeats are rate-limited per tab: wait as the server says
            time.sleep(float(r.headers.get("retry-after", "1")))
            continue
        users = r.json()["presence"]["users"]
        if any(u["name"] == "Аида" and t["id"] in u["viewing"] for u in users):
            break
        time.sleep(0.25)
    else:
        pytest.fail(f"viewing not reported: {users}")
    js(page, "window.__kch.router.closeTask() || true")
    wait_js(page, "!window.__kch.router.getRoute().taskId")
    assert httpx.get(srv.url + "api/health").json()["ok"] is True


def test_refused_command_rolls_back_with_exactly_one_toast(server, user):
    aida = user("Аида")
    pa = open_harness(aida)
    api = server.api("Аида")
    t = api.first_task()
    r = js(pa, """async (id) => { const r = await window.__kch.actions.updateTask(id, {status: 'Нет такого статуса'});
                  return {result: r.result, status: r.error && r.error.status}; }""", t["id"])
    assert r == {"result": "error", "status": 422}
    assert vtask(pa, t["id"])["status"] == t["status"]          # rolled back
    toasts = js(pa, "window.__kch.store.getState().toasts")
    assert len(toasts) == 1 and toasts[0]["kind"] == "error", toasts
    assert toasts[0]["message"].startswith("Изменение не сохранено: Проверьте значения полей: Статус"), toasts
    # client-side validation: nothing is sent
    seq = api.seq()
    assert js(pa, "window.__kch.actions.createTask({title: '   '}).then(t => t === null)") is True
    assert js(pa, "window.__kch.store.getState().toasts.length") == 2
    assert api.seq() == seq and status(pa)["pending"] == 0


def test_router_history_open_close_and_temp_id_follow(server, user):
    aida = user("Аида")
    pa = open_harness(aida)
    r = "window.__kch.router"
    hash_ = lambda: js(pa, "location.hash")  # noqa: E731
    assert hash_() == "#/backlog"                                  # default route written to the URL
    js(pa, f"{r}.navigate('#/kanban') || true")
    assert hash_() == "#/kanban"
    n = js(pa, "history.length")
    js(pa, f"{r}.openTask('T-1') || true")
    assert hash_() == "#/kanban?task=T-1" and js(pa, "history.length") == n + 1
    js(pa, f"{r}.openTask('T-2') || true")                         # switching task replaces
    assert hash_() == "#/kanban?task=T-2" and js(pa, "history.length") == n + 1
    js(pa, f"{r}.closeTask() || true")                             # = Back
    wait_js(pa, "location.hash === '#/kanban'")
    js(pa, f"{r}.openTask('T-3', {{full: true}}) || true")
    assert js(pa, f"{r}.getRoute().full") is True
    js(pa, "history.back() || true")                              # browser Back closes the peek
    wait_js(pa, f"location.hash === '#/kanban' && {r}.getRoute().taskId === null")
    js(pa, f"{r}.openTask('T-1') || true")
    js(pa, f"{r}.setQuery({{owner: 'Аида'}}) || true")             # something changed meanwhile
    js(pa, f"{r}.closeTask() || true")                             # → no Back, just drop the param
    wait_js(pa, "location.hash === '#/kanban?owner=' + encodeURIComponent('Аида')")
    js(pa, "(location.hash = '#/nope/zzz') && true")
    wait_js(pa, "location.hash === '#/backlog'")                   # unknown → backlog
    # a peek opened on a task that is still being created follows it to its real id
    real = js(pa, f"""async () => {{ const p = window.__kch.actions.createTask({{title: 'Из роутер-теста'}});
                      {r}.openTask(p.tempId); const t = await p; return t && t.id; }}""")
    assert real and real.startswith("T-")
    wait_js(pa, f"{r}.getRoute().taskId === '{real}'")
    assert js(pa, "(id) => window.__kch.task(id).title", real) == "Из роутер-теста"


# ─── review fixes (wave 2): outbox safety across users / tabs, conflicts, stuck commands ─────────────

def test_other_user_login_after_401_never_sends_the_previous_users_edits(server, user):
    """Аида's session dies (401) with an edit queued; Андрей logs in on the same tab: her edit is
    dropped — it must never reach the server under his cookie (review: falsified audit trail)."""
    aida = user("Аида")
    pa = open_harness(aida)
    api = server.api("Андрей")
    t = api.tasks()[2]
    aida.context.clear_cookies()
    update(pa, t["id"], {"comment": "Аида написала это офлайн"})
    wait_js(pa, "window.__kch.store.getState().auth === 'unauthenticated'", timeout=10000)
    assert status(pa)["pending"] == 1
    r = js(pa, "window.__kch.actions.login('Андрей')")
    assert r["ok"] is True and r["me"]["name"] == "Андрей"
    wait_js(pa, "window.__kch.store.getState().auth === 'authenticated' && window.__kch.conn().status === 'online'", timeout=15000)
    time.sleep(1.5)
    st = status(pa)
    assert st["me"] == "Андрей" and st["pending"] == 0
    assert api.task(t["id"])["comment"] == t["comment"], "the previous user's edit was sent"
    assert not any(e["payload"].get("changes", {}).get("comment") for e in api.history(t["id"]))
    assert vtask(pa, t["id"])["comment"] == t["comment"]          # her optimistic value is gone too
    assert js(pa, "localStorage.getItem('kch_outbox')") is None


def test_burst_of_offline_edits_losing_to_one_remote_change_gives_one_conflict(server, users):
    aida, andrey = users("Аида", "Андрей")
    pa = open_harness(aida)
    api = server.api("Андрей")
    t = api.first_task()
    tid = t["id"]
    statuses = [s for s in api.dict_values("status") if s != t["status"]]
    mine, theirs = statuses[:3], statuses[3]
    aida.context.set_offline(True)
    wait_js(pa, "window.__kch.conn().status === 'offline'")
    for v in mine:
        update(pa, tid, {"status": v})
    api.update(tid, "status", theirs)
    aida.context.set_offline(False)
    wait_js(pa, "window.__kch.conn().status === 'online' && window.__kch.conn().pending === 0", timeout=20000)
    time.sleep(0.8)
    conflicts = js(pa, "window.__kch.store.getState().conflicts")
    assert len(conflicts) == 1, conflicts
    assert [(c["field"], c["yours"], c["theirs"]) for c in conflicts[0]["conflicts"]] == [("status", mine[-1], theirs)]
    assert vtask(pa, tid)["status"] == theirs                      # no stale optimistic value left
    assert js(pa, "(id) => window.__kch.actions.resolveConflict(id, 'mine')", conflicts[0]["id"]) is True
    assert api.task(tid)["status"] == mine[-1]                     # the LATEST intent wins, not the oldest
    assert js(pa, "window.__kch.store.getState().conflicts.length") == 0


def test_refused_command_does_not_make_the_chained_edits_conflict(server, user):
    aida = user("Аида")
    aida.errors.allow(r"api/commands")
    pa = open_harness(aida)
    api = server.api("Аида")
    t = api.first_task()
    n = {"c": 0}

    def handler(route):
        n["c"] += 1
        if n["c"] == 1:
            route.fulfill(status=422, content_type="application/json",
                          body='{"ok":false,"error":"validation","message":"Ошибка проверки","details":{"progress":"плохо"}}')
        else:
            route.continue_()
    pa.route("**/api/commands", handler)
    for v in ("c1", "c2", "c3"):
        update(pa, t["id"], {"progress": v})
    wait_js(pa, "window.__kch.conn().pending === 0", timeout=15000)
    time.sleep(0.5)
    assert js(pa, "window.__kch.store.getState().conflicts.length") == 0
    assert api.task(t["id"])["progress"] == "c3"
    toasts = js(pa, "window.__kch.store.getState().toasts")
    assert len(toasts) == 1 and toasts[0]["kind"] == "error"


def test_a_command_the_server_keeps_failing_on_is_reported_and_can_be_discarded(server, user):
    aida = user("Аида")
    aida.errors.allow(r"api/commands", r"500")
    pa = open_harness(aida)
    api = server.api("Аида")
    t1, t2 = api.tasks()[:2]

    def handler(route):
        if t1["id"] in (route.request.post_data or ""):
            route.fulfill(status=500, content_type="application/json", body='{"ok":false,"error":"internal","message":"Внутренняя ошибка"}')
        else:
            route.continue_()
    pa.route("**/api/commands", handler)
    update(pa, t1["id"], {"progress": "яд"})
    update(pa, t2["id"], {"progress": "невиновный"})
    toast = wait_js(pa, "window.__kch.store.getState().toasts.find(t => String(t.id).startsWith('kch-stuck-'))", timeout=20000)
    assert toast["kind"] == "error" and toast["timeout"] == 0
    assert "Не удаётся сохранить изменение" in toast["message"] and t1["id"] in toast["message"]
    assert toast["action"]["label"] == "Отменить изменение"
    assert api.task(t2["id"])["progress"] == t2["progress"]        # still blocked behind it
    js(pa, "() => { const t = window.__kch.store.getState().toasts.find(t => String(t.id).startsWith('kch-stuck-')); t.action.onClick(); return true; }")
    wait_js(pa, "window.__kch.conn().pending === 0", timeout=10000)
    for _ in range(50):
        if api.task(t2["id"])["progress"] == "невиновный":
            break
        time.sleep(0.1)
    assert api.task(t2["id"])["progress"] == "невиновный"
    assert vtask(pa, t1["id"])["progress"] == t1["progress"]       # rolled back
    assert api.task(t1["id"])["progress"] == t1["progress"]


def test_commands_left_by_a_closed_tab_are_sent_by_another_tab(server, user):
    aida = user("Аида")
    pa = open_harness(aida)
    pb = aida.new_page()
    pb.goto(server.url + "dev/sync.html")
    pb.wait_for_function("() => window.__kch && window.__kch.ready === true", timeout=15000)
    api = server.api("Аида")
    t = api.first_task()
    pa.route("**/api/commands", lambda r: r.abort())
    update(pa, t["id"], {"comment": "из закрытой вкладки"})
    wait_js(pa, "(JSON.parse(localStorage.getItem('kch_outbox') || '[]')).length === 1")
    wait_js(pb, "(JSON.parse(localStorage.getItem('kch_outbox_lease') || '{}')) && true")
    assert js(pb, "window.__kch.conn().pending") == 0              # tab A is alive: its command stays with it
    pa.close()                                                     # pagehide → A gives up its lease
    for _ in range(100):
        if api.task(t["id"])["comment"] == "из закрытой вкладки":
            break
        time.sleep(0.1)
    assert api.task(t["id"])["comment"] == "из закрытой вкладки"
    wait_js(pb, "window.__kch.conn().pending === 0 && localStorage.getItem('kch_outbox') === null")


def test_sse_logout_frame_goes_straight_to_the_login_screen(server, user):
    """A window that shares the session cookie but not localStorage (no 'storage' broadcast reaches it, e.g. a
    second browser window profile with the cookie copied): POST api/logout elsewhere → its stream gets
    `event: logout` → login screen at once, without the resync → bootstrap → 401 detour; queued edits stay."""
    aida = user("Аида")
    pa = open_harness(aida)
    twin = user(None)
    twin.context.add_cookies(aida.context.cookies())
    pb = open_harness(twin)
    app = twin.new_page()
    app.goto(server.url + "#/backlog")
    app.wait_for_selector(".app .main", timeout=20000)
    app.wait_for_selector('.conn-status[data-conn="online"]', timeout=20000)
    app.wait_for_selector(".app[data-views-ready]", timeout=20000)
    before = js(pb, "window.__kch.sync.info()")
    t = server.api("Андрей").first_task()
    pb.route("**/api/commands", lambda r: r.abort())
    update(pb, t["id"], {"comment": "ждёт после выхода"})
    wait_js(pb, "window.__kch.conn().pending === 1")
    js(pa, "window.__kch.actions.logout().then(() => true)")
    wait_js(pb, "window.__kch.store.getState().auth === 'unauthenticated'", timeout=5000)
    info = js(pb, "window.__kch.sync.info()")
    assert info["logouts"] == 1 and info["active"] is False
    assert info["bootstraps"] == before["bootstraps"], "went straight to the login screen (no re-bootstrap)"
    assert status(pb)["pending"] == 1                                  # the outbox is paused, not dropped
    # the full app of that window: the login page replaces the data at once
    app.wait_for_selector(".auth-card", timeout=5000)
    assert app.locator(".nt-row").count() == 0 and app.locator(".sidebar").count() == 0


def test_logout_in_one_tab_logs_out_the_others_and_keeps_their_queued_edits(server, user):
    aida = user("Аида")
    pa = open_harness(aida)
    pb = aida.new_page()
    pb.goto(server.url + "dev/sync.html")
    pb.wait_for_function("() => window.__kch && window.__kch.ready === true", timeout=15000)
    api = server.api("Андрей")
    t1, t2 = api.tasks()[:2]
    pa.route("**/api/commands", lambda r: r.abort())
    update(pa, t1["id"], {"comment": "ждёт во вкладке A"})
    wait_js(pa, "(JSON.parse(localStorage.getItem('kch_outbox') || '[]')).length === 1")
    js(pb, "window.__kch.actions.logout().then(() => true)")
    # tab A follows at once (not ~30 s later at its next heartbeat) and stops streaming
    wait_js(pa, "window.__kch.store.getState().auth === 'unauthenticated'", timeout=5000)
    assert js(pa, "window.__kch.sync.active") is False
    api.update(t2["id"], "progress", "после выхода")
    time.sleep(1.2)
    assert vtask(pa, t2["id"])["progress"] != "после выхода"
    # tab B's logout did not wipe tab A's queued command from the shared storage
    assert len(js(pa, "JSON.parse(localStorage.getItem('kch_outbox') || '[]')")) == 1
    assert status(pa)["pending"] == 1
    # the same person logs in again in tab B: tab A (logged out by the broadcast) follows by itself and
    # its queued command finally goes out
    pa.unroute("**/api/commands")
    assert js(pb, "window.__kch.actions.login('Аида')")["ok"] is True
    wait_js(pa, "window.__kch.store.getState().auth === 'authenticated'", timeout=10000)
    wait_js(pa, "window.__kch.conn().pending === 0 && window.__kch.conn().status === 'online'", timeout=15000)
    assert api.task(t1["id"])["comment"] == "ждёт во вкладке A"
    assert [e["actor"] for e in api.history(t1["id"])[:1]] == ["Аида"]
