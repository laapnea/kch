"""Regressions of the final security / concurrency review (stream caps, presence coalescing,
revocation, login budget, import id collisions, persisted conflicts, SSO proxy secret,
file permissions, deploy config)."""

from __future__ import annotations

import asyncio
import json
import os
import re
import sqlite3
import time
from pathlib import Path

import httpx
import pytest

from kch_tracker import api as api_mod
from kch_tracker import db, domain
from kch_tracker.auth import PROXY_SECRET_HEADER
from kch_tracker.hub import Hub
from kch_tracker.ratelimit import RateLimiter
from tests.conftest import login, new_cmd, next_frame, sse_frames, upd

pytestmark = pytest.mark.anyio

ROOT = Path(__file__).resolve().parents[1]


async def drain(q: asyncio.Queue) -> list:
    out = []
    while not q.empty():
        out.append(q.get_nowait())
    return out


async def next_item(q: asyncio.Queue, kind: str, timeout: float = 3.0):
    async def _get():
        while True:
            item = await q.get()
            if item[0] == kind:
                return item
    return await asyncio.wait_for(_get(), timeout)


# ─── #1 stream caps ──────────────────────────────────────────────────────────

async def test_per_user_stream_cap_closes_the_oldest_with_resync():
    hub = Hub(max_streams_per_user=3)
    await hub.start()
    subs = [hub.subscribe("Аида", f"a{i}") for i in range(3)]
    other = hub.subscribe("Иван", "i1")
    assert hub.streams_of("Аида") == 3 and hub.subscriber_count == 4
    fourth = hub.subscribe("Аида", "a3")
    assert hub.streams_of("Аида") == 3 and hub.subscriber_count == 4 and hub.evicted == 1
    assert subs[0].dropped and [k for k, *_ in await drain(subs[0].queue)] == ["resync", "close"]
    assert not any(s.dropped for s in (subs[1], subs[2], fourth, other))
    # the next one evicts the next oldest, never someone else's stream
    hub.subscribe("Аида", "a4")
    assert subs[1].dropped and not subs[2].dropped and not other.dropped
    hub.unsubscribe(subs[0])  # the generator's finally for an evicted stream: harmless
    assert hub.streams_of("Аида") == 3 and hub.subscriber_count == 4
    hub.close()
    assert hub.streams_of("Аида") == 0


async def test_global_stream_cap():
    hub = Hub(max_streams_per_user=2, max_streams=3)
    await hub.start()
    hub.subscribe("Аида", "a1")
    hub.subscribe("Иван", "i1")
    assert hub.can_subscribe("Катя")
    hub.subscribe("Катя", "k1")
    assert not hub.can_subscribe("Андрей") and not hub.can_subscribe("Аида")  # server full
    hub.subscribe("Аида", "a2")  # (a race past the check: tolerated, bounded)
    assert hub.streams_of("Аида") == 2
    assert hub.can_subscribe("Аида")  # at her own cap: a new stream replaces her oldest
    hub.close()


async def test_stream_caps_over_http(live_server):
    srv = live_server(max_streams_per_user=2, max_streams=3)
    a = httpx.AsyncClient(base_url=srv.url, timeout=httpx.Timeout(10.0, read=30.0))
    b = httpx.AsyncClient(base_url=srv.url, timeout=httpx.Timeout(10.0, read=30.0))
    c = httpx.AsyncClient(base_url=srv.url, timeout=httpx.Timeout(10.0, read=30.0))
    await login(a, "Аида")
    await login(b, "Иван")
    await login(c, "Катя")
    import contextlib
    async with contextlib.AsyncExitStack() as stack:
        async def open_stream(cl, cid):
            r = await stack.enter_async_context(cl.stream("GET", "/api/stream", params={"client_id": cid}))
            assert r.status_code == 200
            it = sse_frames(r)
            await next_frame(it, "hello", timeout=15)
            return it

        first = await open_stream(a, "a1")
        keep = [await open_stream(a, "a2"), await open_stream(b, "b1")]  # a GC'd iterator closes its stream
        # server full (3): another person gets 503 stream_limit (the client falls back to polling)
        r = await c.get("/api/stream", params={"client_id": "k1"})
        assert r.status_code == 503 and r.json()["error"] == "stream_limit"
        assert r.headers["retry-after"] == str(api_mod.STREAM_LIMIT_RETRY_AFTER)
        assert r.json()["details"]["retry_after"] == api_mod.STREAM_LIMIT_RETRY_AFTER
        # Аида at her own cap (2): the new stream closes her OLDEST with resync
        keep.append(await open_stream(a, "a3"))

        async def rest():
            return [fr.get("event") async for fr in first if "event" in fr]
        events = await asyncio.wait_for(rest(), 10)
        assert events[-1] == "resync", events
        assert (await a.get("/api/health")).json()["subscribers"] == 3 and len(keep) == 3
    for cl in (a, b, c):
        await cl.aclose()


async def test_one_user_flooding_streams_cannot_knock_others_off(live_server):
    """Regression (sse_flood2): one cookie opening hundreds of streams made presence O(n²) and
    dropped other users. Now the flood only churns that user's own streams (cap 20)."""
    srv = live_server()
    victim = httpx.AsyncClient(base_url=srv.url, timeout=httpx.Timeout(10.0, read=60.0))
    attacker = httpx.AsyncClient(base_url=srv.url, timeout=10.0)
    await login(victim, "Катя")
    await login(attacker, "Иван")
    cookie = attacker.cookies["kch_session"]
    got: list[str] = []

    async def watch():
        async with victim.stream("GET", "/api/stream", params={"client_id": "victim"}) as r:
            async for fr in sse_frames(r):
                if "event" in fr:
                    got.append(fr["event"])
                    if fr["event"] == "resync":
                        return
    w = asyncio.create_task(watch())
    await asyncio.sleep(0.5)
    socks = []
    t0 = time.monotonic()
    for i in range(300):
        _, wr = await asyncio.open_connection("127.0.0.1", srv.port)
        wr.write(f"GET /api/stream?since=0&client_id=g{i} HTTP/1.1\r\nHost: x\r\n"
                 f"Cookie: kch_session={cookie}\r\n\r\n".encode())
        socks.append(wr)
    lat = []
    for _ in range(5):
        t = time.monotonic()
        h = (await victim.get("/api/health")).json()
        lat.append(time.monotonic() - t)
        await asyncio.sleep(0.2)
    assert max(lat) < 1.0, lat
    assert h["subscribers"] <= 21, h  # the attacker's 20 + the victim
    await asyncio.sleep(1.0)
    assert "resync" not in got and not w.done(), got  # the victim stays connected
    assert got.count("presence") < 40, got.count("presence")  # coalesced, not one frame per stream
    for wr in socks:
        wr.close()
    w.cancel()
    await victim.aclose()
    await attacker.aclose()
    assert time.monotonic() - t0 < 30


# ─── #1 / #5 presence coalescing + heartbeat rate limit ─────────────────────

async def test_presence_changes_are_coalesced():
    hub = Hub(presence_delay=0.2)
    await hub.start()
    watcher = hub.subscribe("Аида", "w")
    await next_item(watcher.queue, "presence")  # its own subscribe
    t0 = time.perf_counter()
    subs = [hub.subscribe(f"u{i % 50}", f"c{i}") for i in range(1000)]
    for i in range(500):
        hub.heartbeat(f"u{i % 50}", f"h{i}", f"T-{i}")
    burst = time.perf_counter() - t0
    assert burst < 1.0, burst  # O(n): no snapshot per change
    assert await drain(watcher.queue) == []  # nothing yet: one flush later
    kind, _, data = await next_item(watcher.queue, "presence", timeout=2)
    users = {u["name"]: u for u in json.loads(data)["users"]}
    assert len(users) == 51 and users["u7"]["clients"] == 20 + 10  # 20 streams + 10 heartbeats (cap 20/user)
    await asyncio.sleep(0.4)
    assert await drain(watcher.queue) == []  # exactly one frame for the whole burst
    assert hub.heartbeat("u1", "h1", "T-1") is False  # a refresh changes nothing → no frame
    await asyncio.sleep(0.3)
    assert await drain(watcher.queue) == []
    for s in subs:
        hub.unsubscribe(s)
    hub.close()


async def test_presence_frame_rate_is_bounded_under_heartbeat_spam(live_server):
    """Regression (presence_spam): every heartbeat was a frame to every client."""
    srv = live_server()
    watcher = httpx.AsyncClient(base_url=srv.url, timeout=httpx.Timeout(10.0, read=30.0))
    spam = httpx.AsyncClient(base_url=srv.url, timeout=10.0)
    await login(watcher, "Катя")
    await login(spam, "Иван")
    frames = 0
    codes: list[int] = []
    async with watcher.stream("GET", "/api/stream", params={"client_id": "w"}) as r:
        it = sse_frames(r)
        await next_frame(it, "presence")

        async def count():
            nonlocal frames
            async for fr in it:
                if fr.get("event") == "presence":
                    frames += 1
        counter = asyncio.create_task(count())
        t0 = time.monotonic()
        i = 0
        while time.monotonic() - t0 < 2.0:
            rr = await spam.post("/api/presence", json={"client_id": f"c{i % 20}", "viewing": f"T-{i}"})
            codes.append(rr.status_code)
            i += 1
        await asyncio.sleep(0.5)
        counter.cancel()
    # per-person burst (30) + refill (5/s) over the ~2.5 s — everything beyond is refused
    assert 429 in codes and codes.count(200) <= api_mod.PRESENCE_USER_BURST + 13, codes.count(200)
    assert frames <= 12, frames  # ≤ ~1 frame per 0.3 s, whatever the heartbeat rate
    await watcher.aclose()
    await spam.aclose()


async def test_heartbeat_rate_limits(asgi):
    app, c = await asgi()
    await login(c, "Аида")
    for i in range(api_mod.PRESENCE_BURST):
        r = await c.post("/api/presence", json={"client_id": "tab", "viewing": f"T-{i}"})
        assert r.status_code == 200
    r = await c.post("/api/presence", json={"client_id": "tab", "viewing": "T-9"})
    assert r.status_code == 429 and r.json()["error"] == "rate_limited"
    assert int(r.headers["retry-after"]) >= 1 and r.json()["details"]["retry_after"] >= 1
    assert "присутствия" in r.json()["message"]
    # the refused heartbeat changed nothing; `leave` is never limited
    assert app.state.hub.presence()["users"][0]["viewing"] == ["T-4"]
    r = await c.post("/api/presence", json={"client_id": "tab", "leave": True})
    assert r.status_code == 200 and r.json()["presence"] == {"users": []}
    # per person: new client ids do not help beyond PRESENCE_USER_BURST
    codes = [(await c.post("/api/presence", json={"client_id": f"x{i}"})).status_code
             for i in range(api_mod.PRESENCE_USER_BURST + 5)]
    assert codes.count(200) <= api_mod.PRESENCE_USER_BURST and codes.count(429) >= 3, codes
    # other people (same app) are not affected
    c2 = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
    await login(c2, "Иван")
    assert (await c2.post("/api/presence", json={"client_id": "t"})).status_code == 200
    await c2.aclose()


def test_rate_limiter_token_bucket():
    now = [0.0]
    rl = RateLimiter(3, 1.0, max_keys=2, clock=lambda: now[0])
    assert [rl.acquire("a") for _ in range(3)] == [0.0, 0.0, 0.0]
    assert rl.acquire("a") == pytest.approx(1.0)
    now[0] += 0.5
    assert rl.acquire("a") == pytest.approx(0.5)
    now[0] += 0.5
    assert rl.acquire("a") == 0.0
    rl.refund("a")
    assert rl.remaining("a") == pytest.approx(1.0)
    rl.acquire("b")
    rl.acquire("c")  # bounded memory: the least recently used bucket is forgotten (= full again)
    assert len(rl) <= 2
    rl.reset("c")
    assert rl.remaining("c") == 3


# ─── #2 revocation ───────────────────────────────────────────────────────────

async def test_hub_revoke_closes_streams_and_heartbeats():
    hub = Hub(presence_delay=0)
    await hub.start()
    gone = hub.subscribe("Андрей", "a1")
    stays = hub.subscribe("Аида", "b1")
    hub.heartbeat("Андрей", "poll-tab", "T-1")
    for s in (gone, stays):
        await drain(s.queue)
    assert hub.revoke({"Аида", "Иван"}) == 1
    assert [k for k, *_ in await drain(gone.queue)] == ["logout", "resync", "close"]
    assert hub.presence()["users"] == [{"name": "Аида", "clients": 1, "viewing": []}]
    kind, _, data = stays.queue.get_nowait()
    assert kind == "presence" and "Андрей" not in data
    assert hub.revoke({"Аида"}) == 0 and hub.revoked == 1
    hub.close()


@pytest.mark.parametrize("how", ["deactivate", "delete", "rename", "import"])
async def test_person_changes_revoke_live_streams(asgi, how):
    app, c = await asgi()
    await login(c, "Аида")
    hub = app.state.hub
    victim = hub.subscribe("Юля", "y1")
    bystander = hub.subscribe("Иван", "i1")
    hub.heartbeat("Юля", "y-poll", None)
    await drain(victim.queue)
    if how == "deactivate":
        cmd = new_cmd("dict.upsert", kind="person", value="Юля", patch={"active": False})
    elif how == "delete":
        cmd = new_cmd("dict.delete", kind="person", value="Юля")
    elif how == "rename":
        cmd = new_cmd("dict.rename", kind="person", old="Юля", new="Юлия")
    if how == "import":
        dicts = domain.default_dicts()
        dicts["person"] = [p for p in dicts["person"] if p["value"] != "Юля"]
        r = await app.state.processor.submit_internal("import.replace", {"tasks": [], "dicts": dicts}, "Аида")
        assert r["result"] == "applied"
    else:
        r = await c.post("/api/commands", json=cmd)
        assert r.json()["result"] == "applied", r.text
    kinds = [k for k, *_ in await drain(victim.queue)]
    assert kinds[-3:] == ["logout", "resync", "close"] and "tx" not in kinds, kinds
    assert victim.dropped and not bystander.dropped
    assert all(u["name"] != "Юля" for u in hub.presence()["users"])
    # the bystander received the event itself, and keeps receiving
    assert (await next_item(bystander.queue, "tx"))[0] == "tx"
    await c.post("/api/commands", json=new_cmd("task.create", data={"title": "после отключения"}))
    assert victim.queue.empty()
    hub.unsubscribe(victim)
    hub.unsubscribe(bystander)


async def test_unrelated_dict_changes_revoke_nothing(asgi):
    app, c = await asgi()
    await login(c, "Аида")
    s = app.state.hub.subscribe("Юля", "y1")
    await c.post("/api/commands", json=new_cmd("dict.upsert", kind="stream", value="КЧ ММ", patch={"active": False}))
    await c.post("/api/commands", json=new_cmd("dict.upsert", kind="person", value="Юля", patch={"color": "#FF0000"}))
    await c.post("/api/commands", json=new_cmd("person.prefs", patch={"era": "red"}))
    assert not s.dropped
    app.state.hub.unsubscribe(s)


async def test_deactivated_person_stream_ends_over_http(live_server):
    """Regression (revoke.py): a deactivated person's open stream kept receiving every event."""
    srv = live_server(password="team")
    admin = httpx.AsyncClient(base_url=srv.url, timeout=httpx.Timeout(10.0, read=30.0))
    victim = httpx.AsyncClient(base_url=srv.url, timeout=httpx.Timeout(10.0, read=30.0))
    await login(admin, "Аида", "team")
    await login(victim, "Андрей", "team")
    async with victim.stream("GET", "/api/stream", params={"client_id": "v"}) as r:
        it = sse_frames(r)
        await next_frame(it, "hello")
        resp = await admin.post("/api/commands", json=new_cmd("dict.upsert", kind="person", value="Андрей",
                                                                patch={"active": False}))
        assert resp.json()["result"] == "applied"

        async def rest():
            return [(fr.get("event"), fr.get("json")) async for fr in it if "event" in fr]
        frames = await asyncio.wait_for(rest(), 10)  # the stream ENDS
        assert [e for e, _ in frames if e in ("logout", "resync")] == ["logout", "resync"]
        assert all(e != "tx" or j["type"] != "task.created" for e, j in frames)
    await admin.post("/api/commands", json=new_cmd("task.create", data={"title": "после"}))
    assert (await victim.get("/api/me")).status_code == 401
    assert (await victim.get("/api/stream")).status_code == 401
    pres = (await admin.post("/api/presence", json={"client_id": "a"})).json()["presence"]["users"]
    assert [u["name"] for u in pres] == ["Аида"]
    await admin.aclose()
    await victim.aclose()


# ─── #3 login failure budget ─────────────────────────────────────────────────

async def test_login_failure_budget_per_ip(asgi):
    app, c = await asgi(password="s3cret")
    guard = app.state.login_guard
    guard.delay = 0.01
    now = [1000.0]
    guard.per_ip = RateLimiter(10, 1 / 30, clock=lambda: now[0])
    for i in range(10):
        r = await c.post("/api/login", json={"name": "Аида", "password": f"guess{i}"})
        assert r.status_code == 401
    r = await c.post("/api/login", json={"name": "Аида", "password": "guess"})
    body = r.json()
    assert r.status_code == 429 and body["error"] == "rate_limited" and body["ok"] is False
    assert "Слишком много неудачных попыток входа" in body["message"] and "секунд" in body["message"]
    assert r.headers["retry-after"] == str(body["details"]["retry_after"]) == "30"
    # while locked out, even the right password is not checked (no oracle for the brute force)
    assert (await c.post("/api/login", json={"name": "Аида", "password": "s3cret"})).status_code == 429
    # another address is not affected
    other = httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=("10.9.8.7", 1234)),
                              base_url="http://test")
    await login(other, "Аида", "s3cret")
    await other.aclose()
    # the budget refills (1 per 30 s): one more attempt after 30 s — the right password then works
    now[0] += 30
    await login(c, "Аида", "s3cret")
    # …without using that attempt up, but also without wiping the earlier failures
    assert guard.per_ip.remaining("127.0.0.1") == pytest.approx(1.0)
    assert (await c.post("/api/login", json={"name": "Аида", "password": "x"})).status_code == 401
    assert (await c.post("/api/login", json={"name": "Аида", "password": "x"})).status_code == 429


async def test_login_failure_budget_global_and_serialized(asgi):
    app, _ = await asgi(password="s3cret")
    guard = app.state.login_guard
    guard.delay = 0.2
    guard.total = RateLimiter(3, 0.001)

    def client(ip):
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=app, client=(ip, 1)), base_url="http://test")
    clients = [client(f"10.0.0.{i}") for i in range(5)]
    t0 = time.monotonic()
    rs = await asyncio.gather(*(cl.post("/api/login", json={"name": "Аида", "password": "x"}) for cl in clients[:3]))
    assert [r.status_code for r in rs] == [401, 401, 401]
    assert time.monotonic() - t0 >= 0.55  # the three 0.2 s delays ran one after another
    r = await clients[3].post("/api/login", json={"name": "Аида", "password": "s3cret"})
    assert r.status_code == 429 and "на сервер" in r.json()["message"]
    assert guard.per_ip.remaining("10.0.0.3") == 10  # the refused attempt did not cost that IP anything
    for cl in clients:
        await cl.aclose()


async def test_successful_login_does_not_use_the_budget(asgi):
    app, c = await asgi(password="s3cret")
    app.state.login_guard.delay = 0.0
    for _ in range(30):
        await login(c, "Аида", "s3cret")
    assert app.state.login_guard.total.remaining("*") == 100


# ─── #6 import id collisions ─────────────────────────────────────────────────

async def create(proc, **data):
    r = await proc.submit(new_cmd("task.create", data=data), "Аида", True)
    return r["task"]


def snapshot_ids(settings):
    return {t["id"]: t for t in db.snapshot(settings.db_path)[0]}


async def test_import_renumbers_ids_the_tracker_allocated_since_last_import(proc, settings):
    await proc.submit_internal("import.replace", {"tasks": [{"id": "T-1", "title": "из таблицы"}], "dicts": {}}, "Аида")
    t = await create(proc, title="Трекер: аудит", status="In Progress")
    assert t["id"] == "T-2"
    queued = upd("T-2", "status", "In Progress", "Done")  # built offline for the tracker's T-2
    sheet = {"tasks": [{"id": "T-1", "title": "из таблицы"},
                       {"id": "T-2", "title": "Таблица: чужая задача", "status": "In Progress"}], "dicts": {}}
    r = await proc.submit_internal("import.replace", sheet, "Аида")
    assert r["summary"]["id_collisions"] == 1
    assert any("T-2" in w and "трекер уже выдал" in w for w in r["warnings"])
    by_id = snapshot_ids(settings)
    assert set(by_id) == {"T-1", "T-3"} and by_id["T-3"]["title"] == "Таблица: чужая задача"
    # the stale queued command no longer lands on the sheet's task
    with pytest.raises(Exception) as ei:
        await proc.submit(queued, "Иван", False)
    assert getattr(ei.value, "status", None) == 404
    assert snapshot_ids(settings)["T-3"]["status"] == "In Progress"
    assert (await create(proc, title="дальше"))["id"] == "T-4"


async def test_import_round_trip_keeps_the_trackers_ids(proc, settings):
    await proc.submit_internal("import.replace", {"tasks": [{"id": "T-1", "title": "a"}], "dicts": {}}, "Аида")
    t2 = await create(proc, title="Трекер: две")
    t3 = await create(proc, title="Трекер: три")
    t4 = await create(proc, title="Трекер: удалена")
    await proc.submit(new_cmd("task.delete", task_id=t4["id"]), "Аида", True)
    sec = t3["created_at"][:19] + ".000Z"  # a sheet that lost the milliseconds
    sheet = {"tasks": [{"id": "T-1", "title": "a"},
                       {"id": "T-2", "title": "Трекер: две (правка в таблице)", "created_at": t2["created_at"]},
                       {"id": "T-03", "title": "Трекер: три", "created_at": sec},  # T-03 = T-3
                       {"id": "T-4", "title": "Трекер: удалена", "created_at": t4["created_at"]}], "dicts": {}}
    r = await proc.submit_internal("import.replace", sheet, "Аида")
    by_id = snapshot_ids(settings)
    assert by_id["T-2"]["title"] == "Трекер: две (правка в таблице)"  # exact created_at: the same task
    assert by_id["T-03"]["title"] == "Трекер: три" and by_id["T-03"]["num"] == 3  # same second + same title
    assert "T-4" not in by_id and r["summary"]["id_collisions"] == 1  # deleted: cannot be proven → new id
    assert by_id["T-5"]["title"] == "Трекер: удалена"


async def test_import_guard_reconstructs_base_for_older_databases(proc, settings):
    await proc.submit_internal("import.replace", {"tasks": [{"id": "T-1", "title": "a"}], "dicts": {}}, "Аида")
    with db.read_conn(settings.db_path) as conn:
        assert db.get_meta(conn, "import_next_num") == "2"
    conn = db.connect(settings.db_path)  # a database from before this meta key existed
    conn.execute("DELETE FROM meta WHERE key='import_next_num'")
    conn.close()
    await create(proc, title="трекер")  # T-2
    with db.read_conn(settings.db_path) as conn:
        assert db.import_base_num(conn) == 2
    r = await proc.submit_internal("import.replace", {"tasks": [{"id": "T-2", "title": "таблица"}], "dicts": {}}, "Аида")
    assert r["summary"]["id_collisions"] == 1 and set(snapshot_ids(settings)) == {"T-3"}


async def test_first_import_is_authoritative(proc, settings):
    """Before any import, the sheet's ids win (a migration into a tracker somebody tried out)."""
    await create(proc, title="проба")
    r = await proc.submit_internal("import.replace", {"tasks": [{"id": "T-1", "title": "из таблицы"}], "dicts": {}},
                                   "Аида")
    assert r["summary"]["id_collisions"] == 0 and snapshot_ids(settings)["T-1"]["title"] == "из таблицы"


async def test_real_workbook_round_trip_keeps_ids(asgi):
    """export.xlsx → import: the tracker's own tasks come back under their ids, no warnings about ids."""
    app, c = await asgi()
    await login(c, "Аида")
    from kch_tracker import demo
    await asyncio.to_thread(demo.seed, app.state.settings.db_path)
    await c.post("/api/commands", json=new_cmd("task.create", data={"title": "Трекер: новая"}))
    before = {t["id"]: t["title"] for t in (await c.get("/api/bootstrap")).json()["tasks"]}
    xlsx = (await c.get("/api/export.xlsx")).content
    r = await c.post("/api/admin/import", content=xlsx, headers={"content-type": api_mod.XLSX_MIME})
    assert r.status_code == 200, r.text
    assert r.json()["summary"]["id_collisions"] == 0
    assert not [w for w in r.json()["warnings"] if "присвоен" in w]
    boot = (await c.get("/api/bootstrap")).json()
    assert {t["id"]: t["title"] for t in boot["tasks"]} == before
    assert boot["last_import_seq"] == r.json()["seq"]


# ─── #7 conflicts survive a retry ────────────────────────────────────────────

async def test_duplicate_of_a_partial_result_returns_its_conflicts(proc, settings):
    t = await create(proc, title="cas", progress="a", comment="x")
    await proc.submit(upd(t["id"], "comment", "x", "theirs"), "Иван", False)
    cmd = new_cmd("task.update", task_id=t["id"], changes={"progress": {"from": "a", "to": "b"},
                                                         "comment": {"from": "x", "to": "mine"}})
    first = await proc.submit(cmd, "Аида", False)
    assert first["result"] == "partial" and [c["field"] for c in first["conflicts"]] == ["comment"]
    again = await proc.submit(cmd, "Аида", False)  # the first response was lost
    assert again["result"] == "duplicate" and again["seq"] == first["seq"]
    assert again["conflicts"] == first["conflicts"]
    # a plain applied command has none; conflicts are not part of the broadcast event
    assert (await proc.submit(cmd | {"cmd_id": "other"}, "Аида", False))["conflicts"][0]["field"] == "comment"
    ok = new_cmd("task.update", task_id=t["id"], changes={"title": {"from": "cas", "to": "cas2"}})
    await proc.submit(ok, "Аида", False)
    assert (await proc.submit(ok, "Аида", False))["conflicts"] == []
    assert "conflicts" not in first["event"]["payload"]


def test_schema_v1_database_is_migrated(tmp_path):
    path = tmp_path / "old.sqlite3"
    conn = sqlite3.connect(path)
    for stmt in db.SCHEMA_V1.split(";"):
        if stmt.strip():
            conn.execute(stmt)
    conn.execute("INSERT INTO meta VALUES('schema_version','1')")
    conn.execute("INSERT INTO events(ts, type, payload, cmd_id, result) VALUES('t','task.updated','{}','c1','partial')")
    conn.commit()
    conn.close()
    db.init_db(path)
    with db.read_conn(path) as conn:
        assert db.get_meta(conn, "schema_version") == "2"
        assert "conflicts" in [r[1] for r in conn.execute("PRAGMA table_info(events)")]
        ev, result, conflicts = db.event_by_cmd_id(conn, "c1")
        assert result == "partial" and conflicts == []
    db.init_db(path)  # idempotent


# ─── #8 SSO proxy secret ─────────────────────────────────────────────────────

def H(login_: str, secret: str | None = None) -> list:
    """Raw header bytes, as a proxy sends them (UTF-8)."""
    h = [(b"X-Remote-User", login_.encode("utf-8"))]
    if secret is not None:
        h.append((PROXY_SECRET_HEADER.encode(), secret.encode("utf-8")))
    return h


async def test_sso_header_requires_the_proxy_secret(asgi):
    _, c = await asgi(auth_header="X-Remote-User", auth_header_secret="proxy-s3cret")
    r = await c.get("/api/me", headers=H("Аида"))
    assert r.status_code == 401 and "не от доверенного прокси" in r.json()["message"]
    assert (await c.get("/api/me", headers=H("Аида", "wrong"))).status_code == 401
    r = await c.get("/api/me", headers=H("Аида", "proxy-s3cret"))
    assert r.status_code == 200 and r.json()["name"] == "Аида"
    assert (await c.get("/api/me")).status_code == 401  # no header at all


async def test_sso_untrusted_header_falls_back_to_cookie_login(asgi):
    app, c = await asgi(auth_header="X-Remote-User", auth_header_secret="proxy-s3cret", password="pw")
    await login(c, "Иван", "pw")
    # a forged header without the secret neither wins over the cookie nor ends the cookie session
    r = await c.get("/api/me", headers=H("Аида"))
    assert r.status_code == 200 and r.json()["name"] == "Иван"
    with_secret = await c.get("/api/me", headers=H("Аида", "proxy-s3cret"))
    assert with_secret.json()["name"] == "Аида"


async def test_sso_without_secret_setting_keeps_trusting_the_header(asgi):
    _, c = await asgi(auth_header="X-Remote-User")
    assert (await c.get("/api/me", headers=H("Катя"))).json()["name"] == "Катя"


async def test_sso_proxy_secret_in_real_process(tmp_path):
    """The proxy secret header works through uvicorn (bytes → latin-1 str) with a UTF-8 secret."""
    from tests.conftest import LiveServer, free_port
    from kch_tracker.config import load_settings
    s = load_settings(data_dir=tmp_path / "d", secret="x" * 32, auth_header="X-Remote-User",
                      auth_header_secret="секрет-прокси")
    srv = LiveServer(api_mod.create_app(s), free_port()).start()
    try:
        async with httpx.AsyncClient(base_url=srv.url) as c:
            hdr = [(b"X-Remote-User", "Аида".encode()), (PROXY_SECRET_HEADER.encode(), "секрет-прокси".encode())]
            assert (await c.get("/api/me", headers=hdr)).json()["name"] == "Аида"
            assert (await c.get("/api/me", headers=hdr[:1])).status_code == 401
    finally:
        srv.stop()


# ─── #9 file permissions ─────────────────────────────────────────────────────

def test_database_files_are_private(tmp_path):
    old = os.umask(0o022)
    try:
        path = tmp_path / "t.sqlite3"
        db.init_db(path)
        conn = db.connect(path)
        with db.write_tx(conn):
            db.set_meta(conn, "x", "1")
        files = [path, Path(str(path) + "-wal"), Path(str(path) + "-shm")]
        for f in files:
            assert f.exists() and (f.stat().st_mode & 0o777) == 0o600, (f, oct(f.stat().st_mode))
        conn.close()
        legacy = tmp_path / "legacy.sqlite3"  # created 0644 by an older version
        sqlite3.connect(legacy).close()
        os.chmod(legacy, 0o644)
        db.init_db(legacy)
        assert (legacy.stat().st_mode & 0o777) == 0o640
    finally:
        os.umask(old)


# ─── deploy files ────────────────────────────────────────────────────────────

def test_nginx_config_hardening():
    conf = (ROOT / "deploy" / "nginx.conf").read_text(encoding="utf-8")
    live = "\n".join(ln.split("#", 1)[0] for ln in conf.splitlines())
    # body limit a bit ABOVE the app's: an oversized import gets the tracker's JSON 413
    m = re.search(r"client_max_body_size\s+(\d+)m;", live)
    assert m and int(m.group(1)) * 1024 * 1024 > api_mod.XLSX_BODY_MAX
    assert re.search(r'add_header Strict-Transport-Security "max-age=\d+" always;', live)
    assert re.search(r"limit_req_zone \$binary_remote_addr zone=kch_login:\S+ rate=\d+r/m;", live)
    login_block = re.search(r"location = /api/login \{(.*?)\}", live, re.S).group(1)
    assert "limit_req zone=kch_login" in login_block and "limit_req_status 429" in login_block
    assert "proxy_set_header" not in login_block  # inherits the server-level headers (incl. the SSO blanking)
    json_429 = re.search(r"location @kch_login_429 \{(.*?)\n    \}", live, re.S).group(1)
    body = re.search(r"return 429 '(.*)';", json_429).group(1)
    assert json.loads(body)["error"] == "rate_limited" and "Retry-After" in json_429
    stream_block = re.search(r"location = /api/stream \{(.*?)\}", live, re.S).group(1)
    assert "limit_conn kch_streams" in stream_block
    # the SSO header and the proxy secret are blanked wherever proxy headers are set
    for block in [live.split("location")[0]] + [stream_block]:
        assert re.search(r'proxy_set_header X-Remote-User\s+"";', block)
        assert re.search(r'proxy_set_header X-Tracker-Proxy-Secret\s+"";', block)


def test_docs_cover_new_settings_and_codes():
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    api_doc = (ROOT / "docs" / "API.md").read_text(encoding="utf-8")
    arch = (ROOT / "ARCHITECTURE.md").read_text(encoding="utf-8")
    for name in ("TRACKER_ALLOW_OPEN", "TRACKER_AUTH_HEADER_SECRET", "TRACKER_MAX_STREAMS_PER_USER",
                 "TRACKER_MAX_STREAMS"):
        assert name in readme, name
    for token in ("rate_limited", "stream_limit", "last_import_seq", "X-Tracker-Proxy-Secret", "Retry-After"):
        assert token in api_doc, token
    for token in ("X-Tracker-Proxy-Secret", "TRACKER_ALLOW_OPEN", "429"):
        assert token in arch, token
