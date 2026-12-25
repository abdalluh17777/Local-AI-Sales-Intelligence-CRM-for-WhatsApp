"""Passwords (argon2), signed session cookies backed by the ``sessions`` table, and the login throttle."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import secrets
import threading
import time
from collections import deque
from collections.abc import Callable
from datetime import timedelta
from pathlib import Path

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from itsdangerous import BadSignature, URLSafeTimedSerializer
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.time import now_utc
from app.models.identity import User, UserSession

log = logging.getLogger("app.security")

COOKIE_NAME = "salesai_session"
PASSWORD_MIN_LENGTH = 10

_hasher = PasswordHasher()


# --------------------------------------------------------------------------------------------------------
# Passwords
# --------------------------------------------------------------------------------------------------------
def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def needs_rehash(password_hash: str) -> bool:
    try:
        return _hasher.check_needs_rehash(password_hash)
    except InvalidHashError:
        return True


# A valid hash of a random password: verifying against it keeps login timing similar for unknown e-mails.
DUMMY_HASH = hash_password(secrets.token_urlsafe(16))


# --------------------------------------------------------------------------------------------------------
# Sessions
# --------------------------------------------------------------------------------------------------------
def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class SessionManager:
    """Creates and validates session cookies: ``cookie = sign(token)``, the DB stores ``sha256(token)``."""

    def __init__(self, secret: str, session_hours: int) -> None:
        self.serializer = URLSafeTimedSerializer(secret, salt="salesai-session")
        self.max_age = int(session_hours * 3600)

    def create(self, db: Session, user: User, ip: str | None, user_agent: str | None = None) -> str:
        token = secrets.token_urlsafe(32)
        db.add(
            UserSession(
                token_hash=token_hash(token),
                user_id=user.id,
                expires_at=now_utc() + timedelta(seconds=self.max_age),
                ip=ip,
                user_agent=(user_agent or "")[:300] or None,
            )
        )
        return self.serializer.dumps(token)

    def _token(self, cookie_value: str | None) -> str | None:
        if not cookie_value:
            return None
        try:
            token = self.serializer.loads(cookie_value, max_age=self.max_age)
        except BadSignature:  # includes SignatureExpired
            return None
        return token if isinstance(token, str) else None

    def resolve(self, db: Session, cookie_value: str | None) -> tuple[User, UserSession] | None:
        token = self._token(cookie_value)
        if token is None:
            return None
        row = db.execute(
            select(UserSession, User)
            .join(User, User.id == UserSession.user_id)
            .where(UserSession.token_hash == token_hash(token))
        ).first()
        if row is None:
            return None
        sess, user = row
        if sess.expires_at <= now_utc() or not user.is_active:
            return None
        return user, sess

    def revoke(self, db: Session, cookie_value: str | None) -> None:
        token = self._token(cookie_value)
        if token is not None:
            db.execute(delete(UserSession).where(UserSession.token_hash == token_hash(token)))

    @staticmethod
    def revoke_user(db: Session, user_id: str, keep_session_id: str | None = None) -> None:
        stmt = delete(UserSession).where(UserSession.user_id == user_id)
        if keep_session_id:
            stmt = stmt.where(UserSession.id != keep_session_id)
        db.execute(stmt)

    @staticmethod
    def purge_expired(db: Session) -> None:
        db.execute(delete(UserSession).where(UserSession.expires_at <= now_utc()))


# --------------------------------------------------------------------------------------------------------
# Login throttle: 10 failures per IP per 15 minutes and 20 failures per account (e-mail) per hour -> 429.
# Counters are kept in data\login-throttle.json, so a restart does not clear them.
# --------------------------------------------------------------------------------------------------------
class LoginThrottle:
    def __init__(
        self,
        max_failures: int = 10,
        window_seconds: int = 15 * 60,
        reset_marker: Path | None = None,
        *,
        account_max_failures: int = 20,
        account_window_seconds: int = 3600,
        state_path: Path | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self.max_failures = max_failures
        self.window = window_seconds
        self.account_max_failures = account_max_failures
        self.account_window = account_window_seconds
        self.reset_marker = reset_marker
        self.state_path = state_path
        self.clock = clock
        self._failures: dict[str, deque[float]] = {}
        self._accounts: dict[str, deque[float]] = {}
        self._lock = threading.Lock()
        self._marker_seen = self._marker_mtime()
        self._load()

    # -- persistence ---------------------------------------------------------------------------------------
    def _load(self) -> None:
        if self.state_path is None:
            return
        try:
            data = json.loads(self.state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        if not isinstance(data, dict) or float(data.get("saved_at") or 0) < self._marker_seen:
            return  # a reset was requested after this file was written
        for name, target in (("ip", self._failures), ("account", self._accounts)):
            for key, times in (data.get(name) or {}).items():
                if isinstance(key, str) and isinstance(times, list):
                    target[key] = deque(float(t) for t in times if isinstance(t, (int, float)))

    def _save(self) -> None:
        if self.state_path is None:
            return
        data = {
            "saved_at": self.clock(),
            "ip": {k: list(q) for k, q in self._failures.items() if q},
            "account": {k: list(q) for k, q in self._accounts.items() if q},
        }
        try:
            self.state_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.state_path.with_suffix(f".{os.getpid()}.tmp")
            tmp.write_text(json.dumps(data), encoding="utf-8")
            os.replace(tmp, self.state_path)
        except OSError:
            log.warning("could not save the login throttle to %s", self.state_path)

    # -- counters ------------------------------------------------------------------------------------------
    def _marker_mtime(self) -> float:
        try:
            return self.reset_marker.stat().st_mtime if self.reset_marker else 0.0
        except OSError:
            return 0.0

    def _apply_external_reset(self) -> None:
        # ``python -m app.cli reset-login-throttle`` touches a marker file; a newer marker clears counters.
        mtime = self._marker_mtime()
        if mtime > self._marker_seen:
            self._marker_seen = mtime
            self._failures.clear()
            self._accounts.clear()
            self._save()

    @staticmethod
    def _prune(table: dict[str, deque[float]], key: str, now: float, window: float) -> deque[float]:
        q = table.setdefault(key, deque())
        while q and now - q[0] > window:
            q.popleft()
        return q

    @staticmethod
    def account_key(email: str | None) -> str | None:
        email = (email or "").strip().casefold()
        return email or None

    def retry_after(self, key: str, account: str | None = None) -> int | None:
        """Seconds until ``key`` (the client IP) or ``account`` may try again, or None when not blocked."""

        with self._lock:
            self._apply_external_reset()
            now = self.clock()
            waits = []
            q = self._prune(self._failures, key, now, self.window)
            if len(q) >= self.max_failures:
                waits.append(self.window - (now - q[0]))
            account = self.account_key(account)
            if account:
                qa = self._prune(self._accounts, account, now, self.account_window)
                if len(qa) >= self.account_max_failures:
                    waits.append(self.account_window - (now - qa[0]))
            return max(1, int(max(waits))) if waits else None

    def fail(self, key: str, account: str | None = None) -> None:
        with self._lock:
            now = self.clock()
            self._prune(self._failures, key, now, self.window).append(now)
            account = self.account_key(account)
            if account:
                qa = self._prune(self._accounts, account, now, self.account_window)
                qa.append(now)
                if len(qa) == self.account_max_failures:
                    log.warning(
                        "login: %d failed attempts for one account within %d minutes; locked for now",
                        len(qa),
                        self.account_window // 60,
                    )
            self._save()

    def success(self, key: str, account: str | None = None) -> None:
        with self._lock:
            self._failures.pop(key, None)
            account = self.account_key(account)
            if account:
                self._accounts.pop(account, None)
            self._save()

    def reset(self) -> None:
        with self._lock:
            self._failures.clear()
            self._accounts.clear()
            self._save()
