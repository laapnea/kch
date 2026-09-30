"""SSE subscriber hub + presence (SPEC §5).

Everything here runs on the event-loop thread (no locks needed):
- the processor calls `publish(event)` after each COMMIT;
- each SSE generator owns one `Subscriber` with a bounded queue. A slow
  consumer whose queue overflows is dropped with a `resync` frame, so it can
  never block the writer (backpressure by disconnection, client re-bootstraps);
- presence = connected SSE clients + heartbeats (`POST api/presence`) that
  expire after `presence_ttl` seconds; a `presence` frame is broadcast only
  when the computed snapshot actually changes;
- logout: sessions are stateless signed cookies, so every subscriber and
  heartbeat carries `session` = a hash of the cookie it was opened with
  (auth.session_fingerprint — never the cookie itself). `end_session(tag)`
  (POST api/logout) sends `logout` + `resync` frames to those streams, closes
  them and forgets their heartbeats, so presence drops the user at once.
"""

from __future__ import annotations

import asyncio
import itertools
import logging
import time
import uuid
from typing import Any
from collections.abc import Callable

from .db import dumps

log = logging.getLogger("kch_tracker.hub")

SUBSCRIBER_QUEUE_SIZE = 1000
PRESENCE_TTL = 75.0
PRESENCE_SWEEP_INTERVAL = 5.0
# Heartbeat entries kept per user (tabs/devices); beyond it the entry closest
# to expiry is evicted. Bounds the cost of presence() and the frame size no
# matter how many client_ids one user invents.
PRESENCE_MAX_CLIENTS_PER_USER = 20

# queue item kinds
TX = "tx"
PRESENCE = "presence"
RESYNC = "resync"
LOGOUT = "logout"
CLOSE = "close"


class Subscriber:
    __slots__ = ("sid", "name", "client_id", "session", "queue", "dropped", "created")

    def __init__(self, sid: int, name: str, client_id: str, maxsize: int, session: str | None = None):
        self.sid = sid
        self.name = name
        self.client_id = client_id
        self.session = session  # hash of the session cookie (None: SSO header / unknown)
        # items: (kind, seq | None, data_json | None)
        self.queue: asyncio.Queue[tuple[str, int | None, str | None]] = asyncio.Queue(maxsize)
        self.dropped = False
        self.created = time.monotonic()


class Hub:
    def __init__(self, *, queue_size: int = SUBSCRIBER_QUEUE_SIZE,
                 presence_ttl: float = PRESENCE_TTL,
                 sweep_interval: float = PRESENCE_SWEEP_INTERVAL,
                 max_clients_per_user: int = PRESENCE_MAX_CLIENTS_PER_USER):
        self.queue_size = max(3, queue_size)  # room for [logout, resync, close] after a drain
        self.presence_ttl = presence_ttl
        self.max_clients_per_user = max(1, max_clients_per_user)
        self.sweep_interval = sweep_interval
        self._subs: dict[int, Subscriber] = {}
        self._ids = itertools.count(1)
        # (name, client_id) -> (viewing | None, expires_at monotonic, session tag | None)
        self._beats: dict[tuple[str, str], tuple[str | None, float, str | None]] = {}
        self._presence_json = dumps({"users": []})
        self._listeners: list[Callable[[dict], Any]] = []
        self._sweeper: asyncio.Task | None = None
        self.closed = False
        self.published = 0
        self.dropped = 0
        self._shutdown: asyncio.Event | None = None

    # ── lifecycle ──────────────────────────────────────────────────────────
    async def start(self) -> None:
        self.closed = False
        self._shutdown = asyncio.Event()
        if self._sweeper is None:
            self._sweeper = asyncio.create_task(self._sweep_loop(), name="kch-presence-sweeper")

    def close(self) -> None:
        """Server shutdown: wake every SSE generator so it ends promptly."""
        if self.closed:
            return
        self.closed = True
        if self._shutdown is not None:
            self._shutdown.set()
        for sub in list(self._subs.values()):
            self._terminate(sub)
        self._subs.clear()
        if self._sweeper is not None:
            self._sweeper.cancel()
            self._sweeper = None

    @property
    def shutdown_event(self) -> asyncio.Event:
        if self._shutdown is None:
            self._shutdown = asyncio.Event()
        return self._shutdown

    # ── subscribers ────────────────────────────────────────────────────────
    @property
    def subscriber_count(self) -> int:
        return len(self._subs)

    def subscribe(self, name: str, client_id: str | None = None, *, session: str | None = None) -> Subscriber:
        sub = Subscriber(next(self._ids), name, client_id or uuid.uuid4().hex, self.queue_size, session)
        if self.closed:
            sub.dropped = True
            sub.queue.put_nowait((CLOSE, None, None))
            return sub
        self._subs[sub.sid] = sub
        self._broadcast_presence_if_changed()
        return sub

    def unsubscribe(self, sub: Subscriber) -> None:
        if self._subs.pop(sub.sid, None) is not None:
            self._broadcast_presence_if_changed()

    def _terminate(self, sub: Subscriber, *final_kinds: str) -> None:
        """Empty the queue and leave [final frames…], CLOSE in it."""
        sub.dropped = True
        q = sub.queue
        while True:
            try:
                q.get_nowait()
            except asyncio.QueueEmpty:
                break
        for kind in final_kinds:
            q.put_nowait((kind, None, "{}"))
        q.put_nowait((CLOSE, None, None))

    def _offer(self, sub: Subscriber, item: tuple[str, int | None, str | None]) -> bool:
        try:
            sub.queue.put_nowait(item)
            return True
        except asyncio.QueueFull:
            log.warning("SSE subscriber %s (%s) overflowed — dropping with resync", sub.sid, sub.name)
            self.dropped += 1
            self._subs.pop(sub.sid, None)
            self._terminate(sub, RESYNC)
            return False

    def publish(self, event: dict) -> None:
        """Fan an event out to every subscriber (never blocks)."""
        self.published += 1
        for fn in list(self._listeners):
            try:
                fn(event)
            except Exception:  # pragma: no cover - listener bugs must not break the writer
                log.exception("hub listener failed")
        if not self._subs:
            return
        item = (TX, int(event["seq"]), dumps(event))
        overflowed = False
        for sub in list(self._subs.values()):
            if not self._offer(sub, item):
                overflowed = True
        if overflowed:
            self._broadcast_presence_if_changed()

    def add_listener(self, fn: Callable[[dict], Any]) -> None:
        self._listeners.append(fn)

    def end_session(self, session: str | None) -> int:
        """Logout of one session (cookie hash): its live streams get `logout`
        then `resync` (a client that does not know `logout` re-bootstraps, gets
        401 and shows the login screen) and are closed; its heartbeats — and
        those of the closed tabs — are dropped. Returns the number of streams."""
        if not session or self.closed:
            return 0
        subs = [s for s in self._subs.values() if s.session == session]
        for sub in subs:
            self._subs.pop(sub.sid, None)
            self._terminate(sub, LOGOUT, RESYNC)
        tabs = {(s.name, s.client_id) for s in subs}
        for key in [k for k, (_, _, tag) in self._beats.items() if tag == session or k in tabs]:
            del self._beats[key]
        self._broadcast_presence_if_changed()
        return len(subs)

    # ── presence ───────────────────────────────────────────────────────────
    def heartbeat(self, name: str, client_id: str, viewing: str | None, *, session: str | None = None) -> bool:
        """Register/refresh a presence heartbeat; returns True if presence changed."""
        key = (name, client_id)
        if key not in self._beats:
            self._expire()
            mine = [(exp, k) for k, (_, exp, _) in self._beats.items() if k[0] == name]
            if len(mine) >= self.max_clients_per_user:
                mine.sort()
                for _, k in mine[: len(mine) - self.max_clients_per_user + 1]:
                    del self._beats[k]
        self._beats[key] = (viewing, time.monotonic() + self.presence_ttl, session)
        return self._broadcast_presence_if_changed()

    def leave(self, name: str, client_id: str) -> bool:
        self._beats.pop((name, client_id), None)
        return self._broadcast_presence_if_changed()

    def presence(self) -> dict:
        now = time.monotonic()
        users: dict[str, dict[str, set]] = {}
        for sub in self._subs.values():
            u = users.setdefault(sub.name, {"clients": set(), "viewing": set()})
            u["clients"].add(sub.client_id)
        for (name, client_id), (viewing, expires, _) in self._beats.items():
            if expires <= now:
                continue
            u = users.setdefault(name, {"clients": set(), "viewing": set()})
            u["clients"].add(client_id)
            if viewing:
                u["viewing"].add(viewing)
        return {"users": [
            {"name": name, "clients": len(u["clients"]), "viewing": sorted(u["viewing"])}
            for name, u in sorted(users.items())
        ]}

    def _expire(self) -> None:
        now = time.monotonic()
        for key in [k for k, (_, exp, _) in self._beats.items() if exp <= now]:
            del self._beats[key]

    def _broadcast_presence_if_changed(self) -> bool:
        if self.closed:
            return False
        self._expire()
        data = dumps(self.presence())
        if data == self._presence_json:
            return False
        self._presence_json = data
        item = (PRESENCE, None, data)
        for sub in list(self._subs.values()):
            self._offer(sub, item)
        return True

    @property
    def presence_json(self) -> str:
        return self._presence_json

    async def _sweep_loop(self) -> None:
        try:
            while not self.closed:
                await asyncio.sleep(self.sweep_interval)
                self._broadcast_presence_if_changed()
        except asyncio.CancelledError:
            pass
