"""SSE subscriber hub + presence (SPEC §5).

Everything here runs on the event-loop thread (no locks needed):
- the processor calls `publish(event)` after each COMMIT;
- each SSE generator owns one `Subscriber` with a bounded queue. A slow
  consumer whose queue overflows is dropped with a `resync` frame, so it can
  never block the writer (backpressure by disconnection, client re-bootstraps);
- stream caps: at most `max_streams_per_user` live streams per person — a new
  one closes that person's OLDEST stream with `resync` (a sleeping laptop's
  dead connection, a forgotten tab; the client re-bootstraps and reconnects) —
  and `can_subscribe()` tells api/stream when the global `max_streams` is
  reached (→ 503, the client falls back to polling). One user can therefore
  never pile up thousands of streams;
- presence = connected SSE clients + heartbeats (`POST api/presence`) that
  expire after `presence_ttl` seconds. Changes are COALESCED: a change only
  marks presence dirty and schedules one flush `presence_delay` seconds later
  (default 0.3 s), which computes the snapshot once and broadcasts a
  `presence` frame only if it actually changed. N subscribes / heartbeats in
  a burst therefore cost O(N) plus one O(N) broadcast — not O(N²) — and every
  client gets at most ~3 presence frames per second whatever the heartbeat rate;
- logout: sessions are stateless signed cookies, so every subscriber and
  heartbeat carries `session` = a hash of the cookie it was opened with
  (auth.session_fingerprint — never the cookie itself). `end_session(tag)`
  (POST api/logout) sends `logout` + `resync` frames to those streams, closes
  them and forgets their heartbeats, so presence drops the user at once;
- revocation: `revoke(active_names)` does the same for every stream and
  heartbeat of a person who is no longer an active person (deactivated,
  deleted, renamed, or gone after an import) — api.py calls it from a hub
  listener on person dict.* / import.done events.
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
# Presence changes are broadcast at most once per this many seconds (coalesced).
PRESENCE_FLUSH_DELAY = 0.3
# Live SSE streams (TRACKER_MAX_STREAMS_PER_USER / TRACKER_MAX_STREAMS defaults).
MAX_STREAMS_PER_USER = 20
MAX_STREAMS = 1000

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
                 max_clients_per_user: int = PRESENCE_MAX_CLIENTS_PER_USER,
                 presence_delay: float = PRESENCE_FLUSH_DELAY,
                 max_streams_per_user: int = MAX_STREAMS_PER_USER,
                 max_streams: int = MAX_STREAMS):
        self.queue_size = max(3, queue_size)  # room for [logout, resync, close] after a drain
        self.presence_ttl = presence_ttl
        self.max_clients_per_user = max(1, max_clients_per_user)
        self.sweep_interval = sweep_interval
        self.presence_delay = presence_delay  # <= 0: broadcast synchronously (no coalescing)
        self.max_streams_per_user = max(1, max_streams_per_user)
        self.max_streams = max(1, max_streams)
        self._subs: dict[int, Subscriber] = {}
        # name -> {sid: Subscriber} in subscription order (oldest first)
        self._by_name: dict[str, dict[int, Subscriber]] = {}
        self._flush_handle: asyncio.TimerHandle | None = None
        self._ids = itertools.count(1)
        # (name, client_id) -> (viewing | None, expires_at monotonic, session tag | None)
        self._beats: dict[tuple[str, str], tuple[str | None, float, str | None]] = {}
        self._presence_json = dumps({"users": []})
        self._listeners: list[Callable[[dict], Any]] = []
        self._sweeper: asyncio.Task | None = None
        self.closed = False
        self.published = 0
        self.dropped = 0
        self.evicted = 0   # streams closed by the per-user cap
        self._evict_logged = 0.0
        self.revoked = 0   # streams closed because their person is no longer active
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
        self._by_name.clear()
        if self._flush_handle is not None:
            self._flush_handle.cancel()
            self._flush_handle = None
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

    def streams_of(self, name: str) -> int:
        return len(self._by_name.get(name, ()))

    def can_subscribe(self, name: str) -> bool:
        """May `name` open one more stream? Always while below their per-user cap
        and the global cap; at their own cap too (subscribe closes their oldest,
        so the total does not grow). False only when the server is full."""
        if self.closed or self.streams_of(name) >= self.max_streams_per_user:
            return True
        return len(self._subs) < self.max_streams

    def subscribe(self, name: str, client_id: str | None = None, *, session: str | None = None) -> Subscriber:
        sub = Subscriber(next(self._ids), name, client_id or uuid.uuid4().hex, self.queue_size, session)
        if self.closed:
            sub.dropped = True
            sub.queue.put_nowait((CLOSE, None, None))
            return sub
        self._subs[sub.sid] = sub
        mine = self._by_name.setdefault(name, {})
        mine[sub.sid] = sub
        while len(mine) > self.max_streams_per_user:  # per-user cap: close the OLDEST with resync
            oldest = next(iter(mine.values()))
            self._drop(oldest, RESYNC)
            self.evicted += 1
            now = time.monotonic()
            if now - self._evict_logged > 60:  # one line a minute, not one per stream
                self._evict_logged = now
                log.info("SSE: у %s больше %d потоков — самый старый закрыт (всего закрыто по лимиту: %d)",
                         name, self.max_streams_per_user, self.evicted)
        self._presence_changed()
        return sub

    def unsubscribe(self, sub: Subscriber) -> None:
        if self._remove(sub):
            self._presence_changed()

    def _remove(self, sub: Subscriber) -> bool:
        """Forget a subscriber (both indexes); False if it was not subscribed."""
        if self._subs.pop(sub.sid, None) is None:
            return False
        mine = self._by_name.get(sub.name)
        if mine is not None:
            mine.pop(sub.sid, None)
            if not mine:
                del self._by_name[sub.name]
        return True

    def _drop(self, sub: Subscriber, *final_kinds: str) -> None:
        self._remove(sub)
        self._terminate(sub, *final_kinds)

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
            self._drop(sub, RESYNC)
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
            self._presence_changed()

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
            self._drop(sub, LOGOUT, RESYNC)
        tabs = {(s.name, s.client_id) for s in subs}
        for key in [k for k, (_, _, tag) in self._beats.items() if tag == session or k in tabs]:
            del self._beats[key]
        self._presence_changed()
        return len(subs)

    def revoke(self, active_names: set[str] | frozenset[str]) -> int:
        """Access revoked: every live stream of a name NOT in `active_names` (a
        person deactivated, deleted, renamed away, or dropped by an import) gets
        `logout` + `resync` and is closed; their heartbeats are forgotten, so
        they leave presence at once. Returns the number of streams closed."""
        if self.closed:
            return 0
        closed = 0
        for name in [n for n in self._by_name if n not in active_names]:
            for sub in list(self._by_name.get(name, {}).values()):
                self._drop(sub, LOGOUT, RESYNC)
                closed += 1
        stale = [k for k in self._beats if k[0] not in active_names]
        for key in stale:
            del self._beats[key]
        if closed or stale:
            log.info("access revoked: %d stream(s) closed, %d heartbeat(s) dropped", closed, len(stale))
            self._presence_changed()
        self.revoked += closed
        return closed

    # ── presence ───────────────────────────────────────────────────────────
    def heartbeat(self, name: str, client_id: str, viewing: str | None, *, session: str | None = None) -> bool:
        """Register/refresh a presence heartbeat. Returns True if it changed the
        presence state (new client / other `viewing`); the `presence` frame then
        follows within `presence_delay` (coalesced), if the snapshot changed."""
        key = (name, client_id)
        now = time.monotonic()
        prev = self._beats.get(key)
        if prev is None:
            self._expire()
            mine = [(exp, k) for k, (_, exp, _) in self._beats.items() if k[0] == name]
            if len(mine) >= self.max_clients_per_user:
                mine.sort()
                for _, k in mine[: len(mine) - self.max_clients_per_user + 1]:
                    del self._beats[k]
        self._beats[key] = (viewing, now + self.presence_ttl, session)
        changed = prev is None or prev[0] != viewing or prev[1] <= now
        if changed:
            self._presence_changed()
        return changed

    def leave(self, name: str, client_id: str) -> bool:
        if self._beats.pop((name, client_id), None) is None:
            return False
        self._presence_changed()
        return True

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

    def _presence_changed(self) -> None:
        """Presence may have changed: broadcast once, `presence_delay` s from now
        (all changes until then share that one computation and frame)."""
        if self.closed:
            return
        if self.presence_delay <= 0:
            self._broadcast_presence_if_changed()
            return
        if self._flush_handle is not None:
            return  # a flush is already scheduled
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:  # no event loop (synchronous use): broadcast now
            self._broadcast_presence_if_changed()
            return
        self._flush_handle = loop.call_later(self.presence_delay, self._scheduled_flush)

    def _scheduled_flush(self) -> None:
        self._flush_handle = None
        self._broadcast_presence_if_changed()

    @property
    def presence_pending(self) -> bool:
        return self._flush_handle is not None

    def flush_presence(self) -> bool:
        """Broadcast a pending presence change right now; True if a frame went out."""
        if self._flush_handle is not None:
            self._flush_handle.cancel()
            self._flush_handle = None
        return self._broadcast_presence_if_changed()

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
