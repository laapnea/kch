"""Token buckets for abuse limits (login failures, presence heartbeats).

Everything runs on the event-loop thread (no locks). A bucket holds up to
`capacity` tokens and refills at `rate` tokens per second; `acquire(key)`
takes one token or tells how long to wait. Memory is bounded: at most
`max_keys` buckets are kept (least recently used ones are forgotten — a
forgotten bucket is simply full again, which only ever errs on the side of
letting a request through).
"""

from __future__ import annotations

import math
import time
from collections import OrderedDict
from collections.abc import Callable, Hashable


class RateLimiter:
    def __init__(self, capacity: float, rate: float, *, max_keys: int = 10_000,
                 clock: Callable[[], float] = time.monotonic):
        if capacity < 1 or rate <= 0:
            raise ValueError("capacity must be >= 1 and rate > 0")
        self.capacity = float(capacity)
        self.rate = float(rate)
        self.max_keys = max(1, int(max_keys))
        self.clock = clock
        self._buckets: OrderedDict[Hashable, tuple[float, float]] = OrderedDict()  # key -> (tokens, at)

    def _tokens(self, key: Hashable, now: float) -> float:
        cur = self._buckets.get(key)
        if cur is None:
            return self.capacity
        tokens, at = cur
        return min(self.capacity, tokens + max(0.0, now - at) * self.rate)

    def _store(self, key: Hashable, tokens: float, now: float) -> None:
        if tokens >= self.capacity:
            self._buckets.pop(key, None)  # a full bucket is the default: nothing to remember
            return
        self._buckets[key] = (tokens, now)
        self._buckets.move_to_end(key)
        while len(self._buckets) > self.max_keys:
            self._buckets.popitem(last=False)

    def acquire(self, key: Hashable) -> float:
        """Take one token: 0.0 if allowed, else the seconds until one is available."""
        now = self.clock()
        tokens = self._tokens(key, now)
        if tokens >= 1.0:
            self._store(key, tokens - 1.0, now)
            return 0.0
        return (1.0 - tokens) / self.rate

    def refund(self, key: Hashable) -> None:
        """Give one token back (e.g. the attempt turned out fine)."""
        now = self.clock()
        self._store(key, min(self.capacity, self._tokens(key, now) + 1.0), now)

    def reset(self, key: Hashable) -> None:
        self._buckets.pop(key, None)

    def remaining(self, key: Hashable) -> float:
        return self._tokens(key, self.clock())

    def __len__(self) -> int:
        return len(self._buckets)


def retry_after_seconds(wait: float) -> int:
    """Seconds for a Retry-After header: a whole number, at least 1."""
    return max(1, math.ceil(wait))
