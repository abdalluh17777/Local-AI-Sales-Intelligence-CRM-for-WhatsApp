"""Small in-memory state shared by the webhook handlers and the senders.

* ``failures``: consecutive send failures per account (auto-pause after ``consecutive_failures_pause``). The
  running campaign also records the count in ``stats_json`` so it survives a restart for display.
* ``pending_statuses``: ``message.status`` events that arrived before the sender stored the ``wa_message_id``
  (the gateway may report ``sent`` a few ms after ``/send`` returns). They are applied when the id is stored.
* ``seen_events``: ring of the last 20 000 webhook event ids (deduplication; handlers are idempotent anyway).
  The ids of the last 30 minutes are flushed to ``data\\wa_seen_events.json`` every 5 s and loaded at startup,
  so an API restart does not reopen the replay window (the signed timestamp limits it to 10 minutes).
* ``connecting``: since when each account has been ``connecting`` (one notification after 30 minutes).
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from collections import OrderedDict, deque
from datetime import datetime
from pathlib import Path

log = logging.getLogger("app.wa.state")


class FailureCounter:
    def __init__(self) -> None:
        self._counts: dict[str, int] = {}
        self._lock = threading.Lock()

    def record(self, account_id: str | None) -> int:
        if not account_id:
            return 0
        with self._lock:
            self._counts[account_id] = self._counts.get(account_id, 0) + 1
            return self._counts[account_id]

    def reset(self, account_id: str | None) -> None:
        if account_id:
            with self._lock:
                self._counts.pop(account_id, None)

    def get(self, account_id: str | None) -> int:
        with self._lock:
            return self._counts.get(account_id or "", 0)

    def clear(self) -> None:
        with self._lock:
            self._counts.clear()


class PendingStatuses:
    TTL_SECONDS = 600.0
    MAX_ITEMS = 5000

    def __init__(self) -> None:
        self._items: OrderedDict[str, tuple[float, list[tuple[str, datetime, str | None]]]] = OrderedDict()
        self._lock = threading.Lock()

    def add(self, wa_message_id: str, status: str, at: datetime, error: str | None = None) -> None:
        with self._lock:
            self._prune()
            created, items = self._items.get(wa_message_id, (time.monotonic(), []))
            items.append((status, at, error))
            self._items[wa_message_id] = (created, items)
            while len(self._items) > self.MAX_ITEMS:
                self._items.popitem(last=False)

    def pop(self, wa_message_id: str | None) -> list[tuple[str, datetime, str | None]]:
        if not wa_message_id:
            return []
        with self._lock:
            entry = self._items.pop(wa_message_id, None)
        return entry[1] if entry else []

    def _prune(self) -> None:
        cutoff = time.monotonic() - self.TTL_SECONDS
        while self._items:
            key, (created, _) = next(iter(self._items.items()))
            if created >= cutoff:
                break
            self._items.pop(key, None)

    def clear(self) -> None:
        with self._lock:
            self._items.clear()


class SeenRing:
    PERSIST_SECONDS = 1800.0  # what survives a restart (the signed timestamp window is 10 minutes)

    def __init__(self, size: int = 20_000) -> None:
        self.size = size
        self._order: deque[tuple[str, float]] = deque()
        self._set: set[str] = set()
        self._lock = threading.Lock()
        self.dirty = False

    def __contains__(self, key: object) -> bool:
        with self._lock:
            return key in self._set

    def add(self, key: str | None, at: float | None = None) -> None:
        if not key:
            return
        with self._lock:
            if key in self._set:
                return
            self._order.append((key, time.time() if at is None else at))
            self._set.add(key)
            self.dirty = True
            while len(self._order) > self.size:
                self._set.discard(self._order.popleft()[0])

    def clear(self) -> None:
        with self._lock:
            self._order.clear()
            self._set.clear()
            self.dirty = False

    def dump(self, path: Path) -> int:
        """Write the ids of the last ``PERSIST_SECONDS`` atomically; returns how many were written."""

        cutoff = time.time() - self.PERSIST_SECONDS
        with self._lock:
            items = [[k, round(t, 3)] for k, t in self._order if t >= cutoff]
            self.dirty = False
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps({"format": 1, "ids": items}), encoding="utf-8")
        os.replace(tmp, path)
        return len(items)

    def load(self, path: Path) -> int:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return 0
        except (OSError, ValueError):
            log.warning("could not read %s; webhook replay protection starts empty", path)
            return 0
        cutoff = time.time() - self.PERSIST_SECONDS
        loaded = 0
        for item in data.get("ids") or [] if isinstance(data, dict) else []:
            if isinstance(item, list) and len(item) == 2 and isinstance(item[0], str):
                try:
                    at = float(item[1])
                except (TypeError, ValueError):
                    continue
                if at >= cutoff:
                    self.add(item[0], at)
                    loaded += 1
        with self._lock:
            self.dirty = False
        return loaded


class ConnectingTracker:
    """Since when an account has been ``connecting`` and whether the operator was told."""

    def __init__(self) -> None:
        self._since: dict[str, datetime] = {}
        self._alerted: set[str] = set()
        self._lock = threading.Lock()

    def start(self, account_id: str, at: datetime) -> datetime:
        with self._lock:
            return self._since.setdefault(account_id, at)

    def stop(self, account_id: str) -> None:
        with self._lock:
            self._since.pop(account_id, None)
            self._alerted.discard(account_id)

    def forget_except(self, account_ids: set[str]) -> None:
        with self._lock:
            for key in [k for k in self._since if k not in account_ids]:
                self._since.pop(key, None)
                self._alerted.discard(key)

    def alerted(self, account_id: str) -> bool:
        with self._lock:
            return account_id in self._alerted

    def mark_alerted(self, account_id: str) -> None:
        with self._lock:
            self._alerted.add(account_id)

    def clear(self) -> None:
        with self._lock:
            self._since.clear()
            self._alerted.clear()


class InFlight:
    """JIDs with a send in progress (gateway call made, message row not stored yet).

    A receipt for an unknown id to such a JID belongs to that send: it is parked (``pending_statuses``)
    instead of settling an older ``unknown_delivery`` message.
    """

    def __init__(self) -> None:
        self._counts: dict[str, int] = {}
        self._lock = threading.Lock()

    def add(self, jid: str | None) -> None:
        if jid:
            with self._lock:
                self._counts[jid] = self._counts.get(jid, 0) + 1

    def discard(self, jid: str | None) -> None:
        if jid:
            with self._lock:
                left = self._counts.get(jid, 0) - 1
                if left > 0:
                    self._counts[jid] = left
                else:
                    self._counts.pop(jid, None)

    def __contains__(self, jid: object) -> bool:
        with self._lock:
            return jid in self._counts

    def clear(self) -> None:
        with self._lock:
            self._counts.clear()


failures = FailureCounter()
pending_statuses = PendingStatuses()
seen_events = SeenRing()
in_flight = InFlight()
connecting = ConnectingTracker()
