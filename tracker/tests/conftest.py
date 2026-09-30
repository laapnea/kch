"""Shared fixtures: settings, in-process processor, ASGI client, real uvicorn server."""

from __future__ import annotations

import asyncio
import json
import os
import socket
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from kch_tracker.api import create_app  # noqa: E402
from kch_tracker.config import load_settings  # noqa: E402
from kch_tracker.hub import Hub  # noqa: E402
from kch_tracker.processor import EventProcessor  # noqa: E402

# Port range assigned to the backend tests (the frontend/e2e agents use others).
TEST_PORTS = range(18170, 18180)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for key in list(os.environ):
        if key.startswith("TRACKER_"):
            monkeypatch.delenv(key, raising=False)


@pytest.fixture
def settings_factory(tmp_path):
    counter = {"n": 0}

    def make(**kw: Any):
        counter["n"] += 1
        kw.setdefault("data_dir", tmp_path / f"data{counter['n']}")
        kw.setdefault("secret", "test-secret-0123456789")
        return load_settings(**kw)

    return make


@pytest.fixture
def settings(settings_factory):
    return settings_factory()


def new_cmd(ctype: str, **fields: Any) -> dict:
    return {"cmd_id": uuid.uuid4().hex, "type": ctype, **fields}


def upd(task_id: str, field: str, frm: Any, to: Any, **kw: Any) -> dict:
    return new_cmd("task.update", task_id=task_id, changes={field: {"from": frm, "to": to}}, **kw)


@pytest.fixture
async def proc(settings):
    hub = Hub()
    await hub.start()
    p = EventProcessor(settings, hub)
    await p.start()
    p.test_hub = hub  # type: ignore[attr-defined]
    try:
        yield p
    finally:
        hub.close()
        await p.stop()


@pytest.fixture
async def asgi(settings_factory):
    """make(**settings) -> (app, client) with lifespan running (ASGITransport)."""
    opened: list[tuple[Any, httpx.AsyncClient]] = []

    async def make(**kw: Any):
        s = settings_factory(**kw)
        app = create_app(s)
        cm = app.router.lifespan_context(app)
        await cm.__aenter__()
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")
        opened.append((cm, client))
        return app, client

    try:
        yield make
    finally:
        for cm, client in reversed(opened):
            await client.aclose()
            await cm.__aexit__(None, None, None)


def free_port() -> int:
    for port in TEST_PORTS:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", port))
            except OSError:
                continue
            return port
    with socket.socket() as s:  # fallback: ephemeral
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class LiveServer:
    """uvicorn in a background thread (ASGITransport cannot stream SSE)."""

    def __init__(self, app, port: int):
        import uvicorn

        self.app = app
        self.port = port
        self.url = f"http://127.0.0.1:{port}"
        config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning",
                                lifespan="on", timeout_graceful_shutdown=5)
        self.server = uvicorn.Server(config)
        self.thread = threading.Thread(target=self.server.run, name=f"uvicorn-{port}", daemon=True)

    def start(self) -> LiveServer:
        self.thread.start()
        deadline = time.monotonic() + 15
        while not self.server.started:
            if not self.thread.is_alive() or time.monotonic() > deadline:
                raise RuntimeError("uvicorn failed to start")
            time.sleep(0.02)
        return self

    def call_in_loop(self, fn, *args) -> None:
        loop = getattr(self.app.state, "loop", None)
        if loop is not None and loop.is_running():
            loop.call_soon_threadsafe(fn, *args)

    def stop(self, timeout: float = 15) -> float:
        t0 = time.monotonic()
        self.call_in_loop(self.app.state.begin_shutdown)
        self.server.should_exit = True
        self.thread.join(timeout)
        return time.monotonic() - t0


@pytest.fixture
def live_server(settings_factory):
    servers: list[LiveServer] = []

    def make(**kw: Any) -> LiveServer:
        s = settings_factory(**kw)
        srv = LiveServer(create_app(s), free_port()).start()
        srv.settings = s  # type: ignore[attr-defined]
        servers.append(srv)
        return srv

    try:
        yield make
    finally:
        for srv in servers:
            srv.stop()


async def login(client: httpx.AsyncClient, name: str = "Аида", password: str | None = None) -> dict:
    body = {"name": name}
    if password is not None:
        body["password"] = password
    r = await client.post("/api/login", json=body)
    assert r.status_code == 200, r.text
    return r.json()


async def sse_frames(response: httpx.Response):
    """Parse an SSE byte stream into frames: {"event","id","data"} or {"comment"}."""
    frame: dict[str, Any] = {}
    async for line in response.aiter_lines():
        if line == "":
            if frame:
                if "data" in frame:
                    try:
                        frame["json"] = json.loads(frame["data"])
                    except ValueError:
                        pass
                yield frame
                frame = {}
            continue
        if line.startswith(":"):
            yield {"comment": line[1:].strip()}
            continue
        key, _, value = line.partition(":")
        if value.startswith(" "):
            value = value[1:]
        if key == "data":
            frame["data"] = frame["data"] + "\n" + value if "data" in frame else value
        else:
            frame[key] = value


async def next_frame(it, event: str | None = None, timeout: float = 5.0) -> dict:
    """Next frame (optionally of a given event type), with a timeout."""
    async def _get():
        async for fr in it:
            if event is None or fr.get("event") == event:
                return fr
        raise AssertionError("stream ended")
    return await asyncio.wait_for(_get(), timeout)
