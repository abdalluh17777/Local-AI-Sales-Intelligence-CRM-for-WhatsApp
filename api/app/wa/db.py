"""Database and auth helpers for async code (webhook handlers, the dispatcher, routes that call the gateway).

``app.db.session.write_lock`` is a ``threading.Lock``. Blocking on it inside the event loop can deadlock (a
sync request holding it may need the loop to finish), so async code acquires it in a worker thread:

* ``async with async_write_session() as s:`` -- lock acquired off-loop, then the session is used on the loop
  (short SQLite work); commits on success. Use it when awaited hooks need the session.
* ``await run_write(fn, *args)`` -- ``fn(session, *args)`` runs in a worker thread inside ``write_session()``.
* ``await run_read(fn, *args)`` -- same with a read-only session.

Routes that call the gateway must not hold the request-wide write lock (a send may take 20 s of typing), so
they authenticate with ``WaUser`` / ``WaCtx`` / ``WaAdminCtx`` (read-only session lookup) instead of
``CurrentUser``.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Annotated, Any, TypeVar

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.core.deps import Ctx, ctx_for
from app.core.errors import auth_required, forbidden
from app.core.principal import token_principal
from app.core.security import COOKIE_NAME
from app.db.session import SessionLocal, read_session, write_lock, write_session
from app.models.identity import User

T = TypeVar("T")


async def acquire_write_lock() -> None:
    loop = asyncio.get_running_loop()
    fut = loop.run_in_executor(None, write_lock.acquire)
    try:
        await asyncio.shield(fut)
    except asyncio.CancelledError:
        # the worker thread will still get the lock: hand it back as soon as it does
        def _release(f: asyncio.Future[Any]) -> None:
            if not f.cancelled() and f.exception() is None and f.result():
                write_lock.release()

        fut.add_done_callback(_release)
        raise


@asynccontextmanager
async def async_write_session() -> AsyncIterator[Session]:
    await acquire_write_lock()
    try:
        session = SessionLocal()
        try:
            yield session
            session.commit()
        except BaseException:
            session.rollback()
            raise
        finally:
            session.close()
    finally:
        write_lock.release()


async def run_write(fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    def work() -> T:
        with write_session() as session:
            return fn(session, *args, **kwargs)

    return await asyncio.to_thread(work)


async def run_read(fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    def work() -> T:
        with read_session() as session:
            return fn(session, *args, **kwargs)

    return await asyncio.to_thread(work)


# --------------------------------------------------------------------------------------------------------
# Lock-free authentication for async routes
# --------------------------------------------------------------------------------------------------------
def get_wa_user(request: Request) -> User:
    principal = token_principal(request)
    if principal is not None:
        return principal  # type: ignore[return-value]
    manager = request.app.state.sessions
    with read_session() as db:
        resolved = manager.resolve(db, request.cookies.get(COOKIE_NAME))
    if resolved is None:
        raise auth_required()
    user = resolved[0]
    request.state.user_id = user.id
    return user


WaUser = Annotated[User, Depends(get_wa_user)]


def get_wa_ctx(request: Request, user: WaUser) -> Ctx:
    return ctx_for(request, user)


def get_wa_admin_ctx(request: Request, user: WaUser) -> Ctx:
    if user.role != "admin":
        raise forbidden("هذا الإجراء متاح للمشرف فقط")
    return ctx_for(request, user)


WaCtx = Annotated[Ctx, Depends(get_wa_ctx)]
WaAdminCtx = Annotated[Ctx, Depends(get_wa_admin_ctx)]
