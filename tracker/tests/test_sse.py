"""SSE against a REAL uvicorn server (ASGITransport cannot stream)."""

from __future__ import annotations

import asyncio
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

from kch_tracker import api as api_mod
from tests.conftest import free_port, login, new_cmd, next_frame, sse_frames, upd

pytestmark = pytest.mark.anyio

ROOT = Path(__file__).resolve().parents[1]


async def client_for(srv, name="Аида") -> httpx.AsyncClient:
    c = httpx.AsyncClient(base_url=srv.url, timeout=httpx.Timeout(10.0, read=30.0))
    await login(c, name)
    return c


async def create_n(c, n, prefix="t"):
    out = []
    for i in range(n):
        r = await c.post("/api/commands", json=new_cmd("task.create", data={"title": f"{prefix}{i}"}))
        assert r.status_code == 200, r.text
        out.append(r.json())
    return out


async def wait_subscribers(c, n, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if (await c.get("/api/health")).json()["subscribers"] == n:
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"subscribers != {n}")


async def test_hello_live_and_headers(live_server):
    srv = live_server()
    c = await client_for(srv)
    await create_n(c, 2)
    async with c.stream("GET", "/api/stream", params={"client_id": "tab-1"}) as r:
        assert r.status_code == 200
        assert r.headers["content-type"].startswith("text/event-stream")
        assert r.headers["cache-control"] == "no-cache" and r.headers["x-accel-buffering"] == "no"
        assert r.headers["content-security-policy"].startswith("default-src 'self'")
        it = sse_frames(r)
        hello = await next_frame(it)
        assert hello["event"] == "hello" and "id" not in hello and hello["retry"] == "3000"
        assert hello["json"]["seq"] == 2 and hello["json"]["client_id"] == "tab-1"
        assert hello["json"]["server_time"].endswith("Z")
        pres = await next_frame(it)
        assert pres["event"] == "presence" and "id" not in pres
        assert pres["json"] == {"users": [{"name": "Аида", "clients": 1, "viewing": []}]}
        # no replay without since: next tx is a live one
        resp = (await c.post("/api/commands", json=upd("T-1", "comment", None, "live"))).json()
        fr = await next_frame(it, "tx")
        assert fr["id"] == "3" and fr["json"]["seq"] == 3 and fr["json"] == resp["event"]
        assert fr["json"]["payload"]["task"]["comment"] == "live"
    await wait_subscribers(c, 0)
    await c.aclose()


@pytest.mark.parametrize("mode", ["header", "query"])
async def test_resume_replays_exactly_missed(live_server, mode):
    srv = live_server()
    c = await client_for(srv)
    await create_n(c, 8)
    kw = {"headers": {"Last-Event-ID": "5"}} if mode == "header" else {"params": {"since": "5"}}
    async with c.stream("GET", "/api/stream", **kw) as r:
        it = sse_frames(r)
        assert (await next_frame(it))["event"] == "hello"
        seqs = [int((await next_frame(it, "tx"))["id"]) for _ in range(3)]
        assert seqs == [6, 7, 8]
        await c.post("/api/commands", json=new_cmd("task.create", data={"title": "after"}))
        assert int((await next_frame(it, "tx"))["id"]) == 9
    await c.aclose()


async def test_resync_frames(live_server, monkeypatch):
    srv = live_server()
    c = await client_for(srv)
    await create_n(c, 6)
    async with c.stream("GET", "/api/stream", params={"since": "100"}) as r:  # future seq → resync
        it = sse_frames(r)
        assert (await next_frame(it))["event"] == "hello"
        assert (await next_frame(it, "resync"))["data"] == "{}"
    monkeypatch.setattr(api_mod, "REPLAY_LIMIT", 3)
    async with c.stream("GET", "/api/stream", params={"since": "1"}) as r:  # gap 5 > 3 → resync
        it = sse_frames(r)
        await next_frame(it, "resync")
    await c.aclose()


async def test_ping(live_server, monkeypatch):
    monkeypatch.setattr(api_mod, "SSE_PING_INTERVAL", 0.2)
    srv = live_server()
    c = await client_for(srv)
    async with c.stream("GET", "/api/stream") as r:
        it = sse_frames(r)

        async def ping():
            async for fr in it:
                if fr.get("comment") == "ping":
                    return True
        assert await asyncio.wait_for(ping(), 3)
    await c.aclose()


async def test_presence_frames(live_server):
    srv = live_server()
    a = await client_for(srv, "Аида")
    b = await client_for(srv, "Андрей")
    async with a.stream("GET", "/api/stream", params={"client_id": "a1"}) as r:
        it = sse_frames(r)
        await next_frame(it, "presence")
        async with b.stream("GET", "/api/stream", params={"client_id": "b1"}) as rb:
            itb = sse_frames(rb)
            await next_frame(itb, "hello")
            fr = await next_frame(it, "presence")
            assert fr["json"]["users"] == [{"name": "Аида", "clients": 1, "viewing": []},
                                           {"name": "Андрей", "clients": 1, "viewing": []}]
            await b.post("/api/presence", json={"client_id": "b1", "viewing": "T-12"})
            fr = await next_frame(it, "presence")
            assert fr["json"]["users"][1] == {"name": "Андрей", "clients": 1, "viewing": ["T-12"]}
            # second tab of Аида via heartbeat only
            await a.post("/api/presence", json={"client_id": "a2", "viewing": None})
            fr = await next_frame(it, "presence")
            assert fr["json"]["users"][0] == {"name": "Аида", "clients": 2, "viewing": []}
        # b's stream closed; its heartbeat (b1) is still alive (TTL) → still present with viewing
        await b.post("/api/presence", json={"client_id": "b1", "leave": True})
        fr = await next_frame(it, "presence")
        assert [u["name"] for u in fr["json"]["users"]] == ["Аида"]
    await a.aclose()
    await b.aclose()


async def test_presence_expiry():
    from kch_tracker.hub import Hub

    hub = Hub(presence_ttl=0.2, sweep_interval=0.05)
    await hub.start()
    sub = hub.subscribe("Аида", "s1")
    hub.heartbeat("Иван", "i1", "T-1")
    frames = []
    while not sub.queue.empty():
        frames.append(sub.queue.get_nowait())
    assert frames[-1][0] == "presence" and '"Иван"' in frames[-1][2]
    await asyncio.sleep(0.4)
    kind, _, data = sub.queue.get_nowait()
    assert kind == "presence" and '"Иван"' not in data
    hub.close()
    assert sub.queue.get_nowait()[0] == "close"


async def test_slow_consumer_dropped_with_resync():
    from kch_tracker.hub import Hub

    hub = Hub(queue_size=5)
    await hub.start()
    slow = hub.subscribe("Аида", "slow")
    while not slow.queue.empty():
        slow.queue.get_nowait()
    for seq in range(1, 20):
        hub.publish({"seq": seq, "type": "task.updated", "payload": {}})  # never blocks
    assert slow.dropped and hub.subscriber_count == 0
    assert [slow.queue.get_nowait()[0] for _ in range(2)] == ["resync", "close"]
    hub.close()


async def test_no_gaps_no_dups_across_replay_live_boundary(live_server):
    srv = live_server()
    c = await client_for(srv)
    writer = await client_for(srv, "Андрей")
    await create_n(c, 20)
    total = 20 + 300
    stop_writing = asyncio.Event()

    async def write():
        sem = asyncio.Semaphore(20)

        async def one(i):
            async with sem:
                r = await writer.post("/api/commands", json=new_cmd("task.create", data={"title": f"w{i}"}))
                assert r.status_code == 200
        await asyncio.gather(*(one(i) for i in range(300)))
        stop_writing.set()

    wtask = asyncio.create_task(write())
    await asyncio.sleep(0.05)  # connect while writes are in flight
    seen = []
    async with c.stream("GET", "/api/stream", params={"since": "10"}) as r:
        it = sse_frames(r)
        while not seen or seen[-1] < total:
            fr = await next_frame(it, "tx", timeout=20)
            seen.append(int(fr["id"]))
    await wtask
    assert seen == list(range(11, total + 1))
    await c.aclose()
    await writer.aclose()


async def test_disconnect_unsubscribes_and_shutdown_is_prompt(live_server):
    srv = live_server()
    c = await client_for(srv)
    async with c.stream("GET", "/api/stream") as r:
        it0 = sse_frames(r)  # keep a reference: a GC'd generator closes the stream
        await next_frame(it0, "hello")
        await wait_subscribers(c, 1)
    await wait_subscribers(c, 0)  # client disconnect detected promptly
    # server shutdown with open streams finishes quickly
    streams = []
    for _ in range(3):
        cm = c.stream("GET", "/api/stream")
        r = await cm.__aenter__()
        it = sse_frames(r)
        await next_frame(it, "hello")
        streams.append((cm, it))
    loop = asyncio.get_running_loop()
    elapsed = await loop.run_in_executor(None, srv.stop)
    assert elapsed < 3.0, elapsed
    for cm, it in streams:
        async def drain(it=it):  # the stream must END (buffered frames are fine)
            try:
                async for _ in it:
                    pass
            except httpx.HTTPError:
                pass
        await asyncio.wait_for(drain(), 2)
        try:
            await cm.__aexit__(None, None, None)
        except Exception:
            pass
    await c.aclose()


def test_sigterm_with_open_stream_real_process(tmp_path):
    """python -m kch_tracker serve + an open SSE stream: SIGTERM → exit in ≤5 s."""
    port = free_port()
    env = dict(os.environ, TRACKER_DATA_DIR=str(tmp_path / "data"), TRACKER_SECRET="x" * 32,
               PYTHONPATH=str(ROOT))
    proc = subprocess.Popen([sys.executable, "-m", "kch_tracker", "serve", "--demo", "--host", "127.0.0.1",
                             "--port", str(port)], cwd=str(ROOT), env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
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
        with httpx.Client(base_url=base, timeout=httpx.Timeout(5, read=30)) as c:
            assert c.post("/api/login", json={"name": "Иван"}).status_code == 200
            assert len(c.get("/api/bootstrap").json()["tasks"]) == 80
            with c.stream("GET", "/api/stream", params={"since": "0"}) as r:
                lines = r.iter_lines()
                assert next(lines).startswith("retry:")
                t0 = time.monotonic()
                proc.send_signal(signal.SIGTERM)
                rest = list(lines)  # stream must END (not hang) after SIGTERM
                assert any("import.done" in ln for ln in rest)  # replay happened before the close
            proc.wait(timeout=10)
            elapsed = time.monotonic() - t0
        assert elapsed <= 5.0, elapsed
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


# ─── regressions (adversarial review) ────────────────────────────────────────

@pytest.mark.parametrize("kw", [{"headers": {"Last-Event-ID": "abc"}}, {"headers": {"Last-Event-ID": "1e3"}},
                                {"headers": {"Last-Event-ID": "-3"}}, {"params": {"since": "x"}},
                                {"headers": {"Last-Event-ID": "9" * 40}}])
async def test_garbage_resume_point_gets_resync(live_server, kw):
    """Regression: an unparseable resume point silently became 'live from now' (gap)."""
    srv = live_server()
    c = await client_for(srv)
    await create_n(c, 3)
    async with c.stream("GET", "/api/stream", **kw) as r:
        it = sse_frames(r)
        assert (await next_frame(it))["event"] == "hello"
        assert (await next_frame(it))["event"] == "presence"
        assert (await next_frame(it))["event"] == "resync"
    await c.aclose()


async def test_garbage_header_falls_back_to_valid_since(live_server):
    srv = live_server()
    c = await client_for(srv)
    await create_n(c, 4)
    async with c.stream("GET", "/api/stream", headers={"Last-Event-ID": "abc"}, params={"since": "2"}) as r:
        it = sse_frames(r)
        assert [int((await next_frame(it, "tx"))["id"]) for _ in range(2)] == [3, 4]
    await c.aclose()


async def test_surrogate_presence_cannot_kill_streams(live_server):
    """Regression: POST api/presence with viewing "\\ud800" aborted every SSE stream
    and leaked subscribers."""
    srv = live_server()
    victim = await client_for(srv, "Аида")
    attacker = await client_for(srv, "Катя")
    async with victim.stream("GET", "/api/stream", params={"client_id": "v1"}) as r:
        it = sse_frames(r)
        await next_frame(it, "presence")
        r2 = await attacker.post("/api/presence", content=b'{"client_id":"evil","viewing":"\\ud800"}',
                                 headers={"Content-Type": "application/json"})
        assert r2.status_code == 400 and r2.json()["error"] == "malformed"
        resp = (await attacker.post("/api/commands", json=new_cmd("task.create", data={"title": "жив"}))).json()
        fr = await next_frame(it, "tx")
        assert fr["json"]["seq"] == resp["seq"]  # the stream is still alive
        assert (await victim.post("/api/presence", json={"client_id": "v1", "viewing": None})).status_code == 200
    await wait_subscribers(victim, 0)  # no leaked subscriber
    await victim.aclose()
    await attacker.aclose()


async def test_presence_clients_capped_per_user():
    from kch_tracker.hub import Hub

    hub = Hub(max_clients_per_user=5)
    await hub.start()
    for i in range(50):
        hub.heartbeat("Аида", f"z{i}", f"T-{i}")
    hub.heartbeat("Иван", "i1", None)
    users = {u["name"]: u for u in hub.presence()["users"]}
    assert users["Аида"]["clients"] == 5 and users["Аида"]["viewing"] == [f"T-{i}" for i in range(45, 50)]
    assert users["Иван"]["clients"] == 1
    hub.heartbeat("Аида", "z49", "T-1")  # refreshing an existing client never evicts
    assert {u["name"]: u for u in hub.presence()["users"]}["Аида"]["clients"] == 5
    hub.close()
