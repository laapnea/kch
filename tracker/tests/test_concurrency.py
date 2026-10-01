"""Concurrency guarantees of the single-writer queue (in-process and over real HTTP)."""

from __future__ import annotations

import asyncio
import time

import httpx
import pytest

from kch_tracker import db
from tests.conftest import login, new_cmd, next_frame, sse_frames, upd

pytestmark = pytest.mark.anyio

# every editable field with a (from, to) pair valid for a fresh task
FIELD_CHANGES = {
    "title": ("Исходная", "Новая"), "stream": (None, "КЧ ММ"), "jira": (None, "https://jira.example.local/browse/DEMO-1"),
    "type": (None, "Change"), "status": ("Backlog", "In Progress"), "owner": (None, "Аида"),
    "priority": (None, "1 - Высокий"), "start_date": (None, "2026-08-01"), "end_date": (None, "2026-08-10"),
    "deadline": (None, "2026-08-12"), "depends_on": (None, "T-1"), "progress": (None, "50%"),
    "comment": (None, "коммент"), "archived": (False, True), "rank": (1.0, 7.0),
}
TEXT_FIELDS = ["title", "jira", "depends_on", "progress", "comment"]


def events_seqs(settings) -> list[int]:
    with db.read_conn(settings.db_path) as conn:
        return [r[0] for r in conn.execute("SELECT seq FROM events ORDER BY seq")]


async def _seed_task(proc):
    r = await proc.submit(new_cmd("task.create", data={"title": "Исходная"}), "Аида", True)
    return r["task"]


async def test_distinct_fields_all_applied(proc, settings):
    t = await _seed_task(proc)
    cmds = [upd(t["id"], f, frm, to) for f, (frm, to) in FIELD_CHANGES.items()]
    results = await asyncio.gather(*(proc.submit(c, "Аида", False) for c in cmds))
    assert all(r["result"] == "applied" for r in results)
    with db.read_conn(settings.db_path) as conn:
        final = db.get_task(conn, t["id"])
    assert final["version"] == 1 + len(FIELD_CHANGES)
    for f, (_, to) in FIELD_CHANGES.items():
        assert final[f] == to, f  # no lost update
    assert final["closed_at"] is None


async def test_200_concurrent_updates_one_task_per_field_count(proc, settings):
    """200 concurrent single-field updates spread over the text fields, all with
    from = the initial value: exactly ONE applied per field, the rest conflict;
    version = 1 + number of fields; each field holds the value of its winner."""
    t = await _seed_task(proc)
    initial = {"title": "Исходная", "jira": None, "depends_on": None, "progress": None, "comment": None}
    cmds = []
    for i in range(200):
        f = TEXT_FIELDS[i % len(TEXT_FIELDS)]
        cmds.append(upd(t["id"], f, initial[f], f"{f}-{i}"))
    results = await asyncio.gather(*(proc.submit(c, "Андрей", False) for c in cmds))
    winners = {}
    for c, r in zip(cmds, results, strict=True):
        (f, ch), = c["changes"].items()
        if r["result"] == "applied":
            assert f not in winners
            winners[f] = ch["to"]
        else:
            assert r["result"] == "conflict" and r["conflicts"][0]["field"] == f
    assert set(winners) == set(TEXT_FIELDS)
    with db.read_conn(settings.db_path) as conn:
        final = db.get_task(conn, t["id"])
    assert final["version"] == 1 + len(TEXT_FIELDS)
    assert {f: final[f] for f in TEXT_FIELDS} == winners
    seqs = events_seqs(settings)
    assert seqs == list(range(1, 2 + len(TEXT_FIELDS)))


async def test_200_concurrent_chained_updates_no_lost_update(proc, settings):
    """200 concurrent writers each append to their OWN task (rank CAS chain per task)
    while all share the queue: every one of the 200 commands is applied."""
    tasks = [(await proc.submit(new_cmd("task.create", data={"title": f"t{i}"}), "Аида", True))["task"]
             for i in range(200)]
    cmds = [upd(t["id"], "comment", None, f"c{i}") for i, t in enumerate(tasks)]
    results = await asyncio.gather(*(proc.submit(c, "Аида", False) for c in cmds))
    assert [r["result"] for r in results] == ["applied"] * 200
    assert events_seqs(settings) == list(range(1, 401))


async def test_50_same_field_same_from_exactly_one_wins(proc, settings):
    t = await _seed_task(proc)
    cmds = [upd(t["id"], "status", "Backlog", s) for s in
            (["In Progress", "Review", "Blocked", "Done", "Cancelled"] * 10)]
    results = await asyncio.gather(*(proc.submit(c, "Аида", False) for c in cmds))
    applied = [r for r in results if r["result"] == "applied"]
    conflicts = [r for r in results if r["result"] == "conflict"]
    noops = [r for r in results if r["result"] == "noop"]
    # the winner's value repeats in 9 other commands: those are idempotent skips, not conflicts
    assert len(applied) == 1 and len(noops) == 9 and len(conflicts) == 40
    winner = applied[0]["task"]["status"]
    assert all(r["conflicts"][0]["theirs"] == winner for r in conflicts)
    # strictly distinct target values → exactly 1 applied + 49 conflicts
    t2 = (await proc.submit(new_cmd("task.create", data={"title": "B"}), "Аида", True))["task"]
    cmds = [upd(t2["id"], "comment", None, f"v{i}") for i in range(50)]
    results = await asyncio.gather(*(proc.submit(c, "Аида", False) for c in cmds))
    assert sum(r["result"] == "applied" for r in results) == 1
    assert sum(r["result"] == "conflict" for r in results) == 49
    with db.read_conn(settings.db_path) as conn:
        assert db.get_task(conn, t2["id"])["version"] == 2


async def test_100_concurrent_creates_contiguous_ids(proc, settings):
    results = await asyncio.gather(*(proc.submit(new_cmd("task.create", data={"title": f"n{i}"}), "Аида", False)
                                     for i in range(100)))
    nums = sorted(r["task"]["num"] for r in results)
    assert nums == list(range(1, 101))
    assert len({r["task"]["id"] for r in results}) == 100
    assert sorted(r["seq"] for r in results) == list(range(1, 101))
    with db.read_conn(settings.db_path) as conn:
        assert db.get_meta(conn, "next_task_num") == "101"


async def test_concurrent_same_cmd_id_is_applied_once(proc, settings):
    c = new_cmd("task.create", data={"title": "once"})
    results = await asyncio.gather(*(proc.submit(dict(c), "Аида", False) for _ in range(20)))
    assert sorted(r["result"] for r in results) == ["applied"] + ["duplicate"] * 19
    assert len({r["seq"] for r in results}) == 1
    assert events_seqs(settings) == [1]


async def test_http_concurrency_and_sse_sees_every_event_once_in_order(live_server):
    """Real server: 10 users × concurrent HTTP commands (creates + CAS updates on one
    task); an SSE subscriber sees every event exactly once, in seq order, no gaps."""
    srv = live_server()
    people = ["Иван", "Аида", "Катя", "Андрей", "Юля", "Артем", "Соня", "Данила", "Даня", "Саша"]
    clients = []
    for name in people:
        c = httpx.AsyncClient(base_url=srv.url, timeout=httpx.Timeout(20.0, read=60.0),
                              limits=httpx.Limits(max_connections=50))
        await login(c, name)
        clients.append(c)
    first = (await clients[0].post("/api/commands", json=new_cmd("task.create", data={"title": "общая"}))).json()
    tid = first["task"]["id"]
    watcher = clients[1]
    seen: list[int] = []
    async with watcher.stream("GET", "/api/stream", params={"since": "0"}) as r:
        it = sse_frames(r)
        await next_frame(it, "hello")

        async def run(i):
            c = clients[i % len(clients)]
            if i % 2:
                cmd = new_cmd("task.create", data={"title": f"http-{i}", "owner": people[i % 10]})
            else:
                cmd = upd(tid, TEXT_FIELDS[(i // 2) % 4 + 1], None, f"v{i}")
            resp = await c.post("/api/commands", json=cmd)
            assert resp.status_code == 200, resp.text
            return resp.json()

        results = await asyncio.gather(*(run(i) for i in range(400)))
        applied = [x for x in results if x["seq"] is not None]
        expected_max = max(x["seq"] for x in applied)
        creates = [x for x in results if x["event"] and x["event"]["type"] == "task.created"]
        assert len(creates) == 200
        # 4 fields updated with from=None by 50 writers each → exactly 4 applied
        updates = [x for x in results if x["event"] and x["event"]["type"] == "task.updated"]
        assert len(updates) == 4
        assert expected_max == 1 + 200 + 4
        while not seen or seen[-1] < expected_max:
            fr = await next_frame(it, "tx", timeout=20)
            seen.append(int(fr["id"]))
    assert seen == list(range(1, expected_max + 1))
    boot = (await clients[0].get("/api/bootstrap")).json()
    assert boot["seq"] == expected_max
    assert sorted(t["num"] for t in boot["tasks"]) == list(range(1, 202))
    shared = next(t for t in boot["tasks"] if t["id"] == tid)
    assert shared["version"] == 5
    for c in clients:
        await c.aclose()


@pytest.mark.slow
async def test_throughput_in_process(proc, settings, capsys):
    """Measure commands/s through the queue (in-process, no HTTP)."""
    n = 5000
    t0 = time.perf_counter()
    await asyncio.gather(*(proc.submit(new_cmd("task.create", data={"title": f"p{i}"}), "Аида", False)
                           for i in range(n)))
    dt = time.perf_counter() - t0
    creates = n / dt
    tid = "T-1"
    t0 = time.perf_counter()
    await asyncio.gather(*(proc.submit(upd(tid, "comment", None, f"x{i}"), "Аида", False) for i in range(n)))
    dt2 = time.perf_counter() - t0
    with capsys.disabled():
        print(f"\n[throughput] task.create: {creates:,.0f} cmd/s; conflicting task.update: {n / dt2:,.0f} cmd/s "
              f"(queue → single writer, {n} commands each)")
    assert creates > 300
    assert events_seqs(settings)[-1] == n + 1


@pytest.mark.slow
async def test_throughput_http(tmp_path, capsys):
    """HTTP POST api/commands against a real server PROCESS (the in-thread server
    shares the GIL with the test client and would measure the harness, not us)."""
    import json
    import os
    import subprocess
    import sys
    import uuid
    from pathlib import Path

    from tests.conftest import free_port

    root = Path(__file__).resolve().parents[1]
    port = free_port()
    # a password-less throwaway server: the start-up check wants that to be explicit
    env = dict(os.environ, TRACKER_DATA_DIR=str(tmp_path / "data"), TRACKER_SECRET="s" * 32, PYTHONPATH=str(root),
               TRACKER_ALLOW_OPEN="1")
    proc = subprocess.Popen([sys.executable, "-m", "kch_tracker", "serve", "--host", "127.0.0.1", "--port", str(port)],
                            cwd=str(root), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as c:
            for _ in range(200):
                try:
                    if (await c.get("/api/health")).status_code == 200:
                        break
                except httpx.HTTPError:
                    await asyncio.sleep(0.1)
            r = await c.post("/api/login", json={"name": "Аида"})
            cookie = r.headers["set-cookie"].split(";")[0]

        async def conn_worker(n: int, lat: list):
            reader, writer = await asyncio.open_connection("127.0.0.1", port)
            for i in range(n):
                body = json.dumps({"cmd_id": uuid.uuid4().hex, "type": "task.create",
                                   "data": {"title": f"h{i}"}}).encode()
                writer.write((f"POST /api/commands HTTP/1.1\r\nHost: t\r\nCookie: {cookie}\r\n"
                              f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n").encode() + body)
                t0 = time.perf_counter()
                await writer.drain()
                head = await reader.readuntil(b"\r\n\r\n")
                assert head.startswith(b"HTTP/1.1 200"), head[:80]
                length = next(int(h.split(b":")[1]) for h in head.split(b"\r\n") if h.lower().startswith(b"content-length"))
                await reader.readexactly(length)
                lat.append(time.perf_counter() - t0)
            writer.close()

        conns, per_conn = 32, 50
        lat: list[float] = []
        t0 = time.perf_counter()
        await asyncio.gather(*(conn_worker(per_conn, lat) for _ in range(conns)))
        dt = time.perf_counter() - t0
        lat.sort()
        rps = len(lat) / dt
        with capsys.disabled():
            print(f"\n[throughput] HTTP POST api/commands (server process, {conns} keep-alive conns, "
                  f"{len(lat)} task.create): {rps:,.0f} req/s, p50 {lat[len(lat) // 2] * 1000:.1f} ms, "
                  f"p99 {lat[int(len(lat) * 0.99)] * 1000:.1f} ms")
        assert rps > 100
    finally:
        proc.terminate()
        proc.wait(timeout=10)
