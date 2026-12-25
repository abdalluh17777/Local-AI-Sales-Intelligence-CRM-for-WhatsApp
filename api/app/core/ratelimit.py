"""A reusable in-process sliding-window rate limiter.

```python
limiter = RateLimiter("intake", [(20, 60), (200, 86400)])  # 20 a minute and 200 a day per key
limiter.hit(f"token:{token_id}")  # raises RateLimited -> 429 rate_limited with Retry-After
```

Every accepted call counts (a refused one does not). The windows are checked from the shortest; the
answer says which one was exceeded and how many seconds until a call is accepted again. State lives in
the API process: a restart forgets it (acceptable for abuse control; the 10-minute intake dedupe is in
the database). Tests reset a limiter with ``reset()`` or replace its ``clock``.
"""

from __future__ import annotations

import threading
import time
from collections import deque
from collections.abc import Callable

from app.core.errors import AppError

WINDOW_NAMES = {60: "minute", 3600: "hour", 86400: "day"}


class RateLimited(AppError):
    """429 ``rate_limited`` with ``Retry-After`` and ``detail = {limiter, limit, max, window_s,
    retry_after}``."""

    def __init__(self, name: str, limit: int, window_s: float, retry_after: int, message_ar: str) -> None:
        window = WINDOW_NAMES.get(int(window_s), f"{int(window_s)}s")
        detail = {"limiter": name, "limit": window, "max": limit, "window_s": window_s}
        super().__init__(
            "rate_limited",
            message_ar,
            429,
            {**detail, "retry_after": retry_after},
            headers={"Retry-After": str(retry_after)},
        )
        self.retry_after = retry_after
        self.window = window


class RateLimiter:
    def __init__(
        self,
        name: str,
        windows: list[tuple[int, float]],
        *,
        message_ar: str = "طلبات كثيرة؛ حاول لاحقاً",
        clock: Callable[[], float] = time.time,
    ) -> None:
        if not windows:
            raise ValueError("at least one (limit, seconds) window")
        self.name = name
        self.windows = sorted(windows, key=lambda w: w[1])
        self.message_ar = message_ar
        self.clock = clock
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str) -> None:
        """Count one call of ``key`` or raise :class:`RateLimited` (the refused call is not counted)."""

        now = self.clock()
        longest = self.windows[-1][1]
        with self._lock:
            hits = self._hits.setdefault(key, deque())
            while hits and hits[0] <= now - longest:
                hits.popleft()
            for limit, seconds in self.windows:
                inside = [t for t in hits if t > now - seconds]
                if len(inside) >= limit:
                    retry = max(1, int(inside[0] + seconds - now) + 1)
                    raise RateLimited(self.name, limit, seconds, retry, self.message_ar)
            hits.append(now)

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
